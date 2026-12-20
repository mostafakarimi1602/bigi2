/**
 * Conversations and Chats Routes for Cloudflare Worker
 *
 * Implements configurable N-day inactivity expiration (CONVERSATION_EXPIRATION_DAYS, default 7):
 * - Conversations inactive for >= N days are rejected immediately even before cron cleanup
 * - Only creating a conversation or completing an AI request extends last_activity_at; reads never extend retention
 * - Deletion of conversation cascades to its messages in D1
 * - Safe resolution for Android synthetic conversation IDs while strictly preserving ownership & expiry checks
 */

import { authenticateToken } from '../middleware/auth.js';
import { toSqliteUtc, parseSqliteUtcMs, toIsoUtc } from '../services/subscription.js';
import { parsePositiveInt } from '../services/groq.js';

export const CONVERSATION_EXPIRED_MESSAGE = 'گفتگوی مورد نظر یافت نشد یا به دلیل عدم فعالیت بیش از ۷ روز حذف شده است.';

export function getConversationExpirationDays(env) {
  return parsePositiveInt(env?.CONVERSATION_EXPIRATION_DAYS, 7);
}

export function getConversationCutoffUtc(nowInput = new Date(), expirationDays = 7) {
  const nowUtc = toSqliteUtc(nowInput);
  const nowMs = parseSqliteUtcMs(nowUtc);
  return toSqliteUtc(new Date(nowMs - expirationDays * 24 * 60 * 60 * 1000));
}

export function parseConversationId(rawId) {
  if (rawId === undefined || rawId === null || rawId === '') return null;
  const parsed = Number.parseInt(String(rawId), 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== String(rawId).trim()) {
    return null;
  }
  return parsed;
}

/**
 * Fetch an active (non-deleted, non-expired) conversation owned by `userId`.
 * Expires strictly at exact `last_activity_at + CONVERSATION_EXPIRATION_DAYS` in UTC.
 */
export async function getActiveConversation(db, convId, userId, options = {}) {
  if (!db || !convId || !userId) return null;
  const expirationDays = options?.expirationDays ?? getConversationExpirationDays(options?.env);
  const cutoffUtc = getConversationCutoffUtc(options?.now || new Date(), expirationDays);
  return db.prepare(
    `SELECT id, user_id, title, last_activity_at, created_at, updated_at
     FROM conversations
     WHERE id = ?
       AND user_id = ?
       AND deleted_at IS NULL
       AND last_activity_at > ?`
  ).bind(convId, userId, cutoffUtc).first();
}

/**
 * Safely resolve optional `conversation_id` / `chat_id` on write/AI endpoints:
 * - If no parameter is provided -> `{ ok: true, existingConv: null, wasSynthetic: false }`
 * - If invalid non-positive/non-numeric value -> `{ ok: false, status: 400, error: ... }`
 * - If row exists in D1:
 *   - Owned by another user -> `{ ok: false, status: 404, error: CONVERSATION_EXPIRED_MESSAGE }`
 *   - Deleted or expired -> `{ ok: false, status: 404, error: CONVERSATION_EXPIRED_MESSAGE }`
 *   - Active & owned -> `{ ok: true, existingConv: row, wasSynthetic: false }`
 * - If row does NOT exist in D1 (e.g. Android synthetic local ID) -> `{ ok: true, existingConv: null, wasSynthetic: true }`
 */
export async function resolveConversationForPost(db, {
  conversation_id,
  chat_id,
  userId,
  env = null,
  now = new Date()
}) {
  const hasConvParam =
    (conversation_id !== undefined && conversation_id !== null && String(conversation_id).trim() !== '') ||
    (chat_id !== undefined && chat_id !== null && String(chat_id).trim() !== '');

  if (!hasConvParam) {
    return { ok: true, existingConv: null, wasSynthetic: false };
  }

  const parsedConvId = parseConversationId(conversation_id ?? chat_id);
  if (!parsedConvId) {
    return { ok: false, status: 400, error: 'شناسه گفتگوی نامعتبر است.' };
  }

  const row = await db.prepare(
    `SELECT id, user_id, title, last_activity_at, created_at, updated_at, deleted_at
     FROM conversations
     WHERE id = ?`
  ).bind(parsedConvId).first();

  if (!row) {
    // Non-existent client-synthesized ID (e.g. Android timestamp modulo) -> resolve/create cleanly after AI succeeds
    return { ok: true, existingConv: null, wasSynthetic: true };
  }

  // Ownership check: never allow a client-supplied/synthetic ID to access another user's conversation
  if (row.user_id !== userId) {
    return { ok: false, status: 404, error: CONVERSATION_EXPIRED_MESSAGE };
  }

  // Expiration & deletion check: never silently recreate deleted or genuinely expired conversations
  const expirationDays = getConversationExpirationDays(env);
  const cutoffUtc = getConversationCutoffUtc(now, expirationDays);
  if (row.deleted_at !== null || !row.last_activity_at || row.last_activity_at <= cutoffUtc) {
    return { ok: false, status: 404, error: CONVERSATION_EXPIRED_MESSAGE };
  }

  return {
    ok: true,
    existingConv: {
      id: row.id,
      user_id: row.user_id,
      title: row.title,
      last_activity_at: row.last_activity_at,
      created_at: row.created_at,
      updated_at: row.updated_at
    },
    wasSynthetic: false
  };
}

export async function handleConversationsRoutes(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  const convListMatch = (path === '/api/conversations' || path === '/api/chats');
  const convDetailMatch = path.match(/^\/api\/(?:conversations|chats)\/(\d+)$/);
  const convMessagesMatch = path.match(/^\/api\/(?:conversations|chats)\/(\d+)\/messages$/);
  const convDeletePostMatch = path.match(/^\/api\/(?:conversations|chats)\/(\d+)\/delete$/);

  // 1. GET /api/conversations or /api/chats (Read-only: never extends last_activity_at)
  if (convListMatch && method === 'GET') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const userId = auth.user.id;
    const cutoffUtc = getConversationCutoffUtc(new Date(), getConversationExpirationDays(env));

    const convs = await env.DB.prepare(
      `SELECT id, title, last_activity_at, created_at, updated_at
       FROM conversations
       WHERE user_id = ? AND deleted_at IS NULL AND last_activity_at > ?
       ORDER BY last_activity_at DESC`
    ).bind(userId, cutoffUtc).all();

    const mapped = (convs.results || []).map(c => ({
      id: c.id,
      chat_id: c.id,
      conversation_id: c.id,
      title: c.title,
      last_activity_at: toIsoUtc(c.last_activity_at) || c.last_activity_at,
      created_at: toIsoUtc(c.created_at) || c.created_at,
      updated_at: toIsoUtc(c.updated_at) || c.updated_at
    }));

    return jsonResponse({
      success: true,
      conversations: mapped,
      chats: mapped
    });
  }

  // 2. POST /api/conversations or /api/chats
  if (convListMatch && method === 'POST') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    let body = {};
    try { body = await request.json(); } catch (e) {}

    const title = (body.title && typeof body.title === 'string' && body.title.trim()) || 'گفتگوی جدید';
    const userId = auth.user.id;
    const nowUtc = toSqliteUtc(new Date());

    const insertRes = await env.DB.prepare(
      `INSERT INTO conversations (user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(userId, title, nowUtc, nowUtc, nowUtc, nowUtc).run();

    const convId = insertRes.meta?.last_row_id;
    const nowIso = toIsoUtc(nowUtc);
    const convData = {
      id: convId,
      chat_id: convId,
      conversation_id: convId,
      title,
      last_activity_at: nowIso,
      created_at: nowIso,
      updated_at: nowIso
    };

    return jsonResponse({
      success: true,
      conversation: convData,
      chat: convData
    }, 201);
  }

  // 3. GET /api/conversations/:id or /api/chats/:id (or /:id/messages)
  // Read-only: opening/listing messages MUST NEVER extend last_activity_at!
  if ((convDetailMatch || convMessagesMatch) && method === 'GET') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const convId = parseConversationId((convDetailMatch || convMessagesMatch)[1]);
    const userId = auth.user.id;

    const conv = convId ? await getActiveConversation(env.DB, convId, userId, { env }) : null;
    if (!conv) {
      return jsonResponse({
        success: false,
        error: CONVERSATION_EXPIRED_MESSAGE
      }, 404);
    }

    const msgs = await env.DB.prepare(
      `SELECT id, conversation_id, sender, content, image_url, created_at
       FROM messages
       WHERE conversation_id = ? AND user_id = ? AND deleted_at IS NULL
       ORDER BY created_at ASC`
    ).bind(convId, userId).all();

    const mappedMessages = (msgs.results || []).map(m => ({
      id: m.id,
      conversation_id: m.conversation_id,
      chat_id: m.conversation_id,
      sender: m.sender,
      role: m.sender,
      content: m.content,
      image_url: m.image_url,
      created_at: toIsoUtc(m.created_at) || m.created_at
    }));

    return jsonResponse({
      success: true,
      conversation: {
        id: conv.id,
        chat_id: conv.id,
        conversation_id: conv.id,
        title: conv.title,
        last_activity_at: toIsoUtc(conv.last_activity_at) || conv.last_activity_at
      },
      messages: mappedMessages
    });
  }

  // 4. DELETE /api/conversations/:id or /api/chats/:id or POST /api/conversations/:id/delete
  if ((convDetailMatch && method === 'DELETE') || (convDeletePostMatch && (method === 'POST' || method === 'DELETE'))) {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const convId = parseConversationId((convDetailMatch || convDeletePostMatch)[1]);
    const userId = auth.user.id;

    const conv = convId
      ? await env.DB.prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`).bind(convId, userId).first()
      : null;

    if (!conv) {
      return jsonResponse({
        success: false,
        deleted: false,
        error: 'گفتگو یافت نشد یا متعلق به کاربر دیگری است.'
      }, 404);
    }

    await env.DB.prepare('DELETE FROM messages WHERE conversation_id = ?').bind(convId).run();
    await env.DB.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').bind(convId, userId).run();

    return jsonResponse({
      success: true,
      deleted: true,
      message: 'گفتگو با موفقیت حذف گردید.'
    }, 200);
  }

  return null;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json'
    }
  });
}
