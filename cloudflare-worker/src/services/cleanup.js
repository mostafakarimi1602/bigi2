/**
 * Cleanup Service for Cloudflare Worker & D1 / R2
 *
 * Implements strict bounded UTC data retention rules:
 * 1. Conversations: Purged at exact 7 days after last activity (`last_activity_at <= nowUtc - 7 days`),
 *    deleting dependent messages first in bounded D1-safe batches (<= 500 records/run).
 * 2. Images: Independent of conversations, temporary image records expire at exact 24 hours (`expires_at <= nowUtc`).
 *    R2 binary objects are deleted safely if bound, then D1 metadata rows are deleted in D1-safe chunks.
 * 3. Accounts, Subscriptions, Payments, Settings: Permanent (never deleted).
 * 4. Sessions: Active sessions are NEVER deleted. Only sessions revoked or expired for longer than
 *    `SESSION_RETENTION_DAYS` (default 7 days grace window for audit/diagnostics) are purged in bounded batches.
 * 5. Purchase Idempotency Keys: `IN_PROGRESS` rows and records within `IDEMPOTENCY_RETENTION_DAYS`
 *    (default 7 days past `expires_at`) are preserved. Only expired terminal (`COMPLETED`/`FAILED`)
 *    rows past that grace window are purged in bounded batches without touching `payments` or `subscriptions`.
 * 6. Usage Events: Purged at 48 hours (`created_at <= nowUtc - 48 hours`) in bounded batches to protect active 24h windows.
 * 7. Rate Limits & Stale Reservations: Bounded batch cleanup without affecting active windows or committed idempotency tokens.
 */

import { toSqliteUtc, parseSqliteUtcMs } from './subscription.js';
import { parsePositiveInt } from './groq.js';

export const RATE_LIMIT_RETENTION_MS = 5 * 60 * 1000;
export const DEFAULT_SESSION_RETENTION_DAYS = 7;
export const DEFAULT_IDEMPOTENCY_RETENTION_DAYS = 7;
export const CLEANUP_BATCH_LIMIT = 500;
const D1_SAFE_CHUNK_SIZE = 40;

function chunkArray(items, chunkSize = D1_SAFE_CHUNK_SIZE) {
  const chunks = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export async function runScheduledCleanup(env, options = {}) {
  const inputDate = options?.now instanceof Date
    ? options.now
    : (options?.now !== undefined && options?.now !== null ? new Date(options.now) : new Date());
  const nowUtc = toSqliteUtc(inputDate);
  const nowMs = parseSqliteUtcMs(nowUtc);

  const requestedLimit = Number.parseInt(String(options?.batchLimit || CLEANUP_BATCH_LIMIT), 10);
  const batchLimit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(requestedLimit, CLEANUP_BATCH_LIMIT)
    : CLEANUP_BATCH_LIMIT;

  const conversationExpirationDays = parsePositiveInt(env?.CONVERSATION_EXPIRATION_DAYS, 7);
  const sessionRetentionDays = parsePositiveInt(env?.SESSION_RETENTION_DAYS, DEFAULT_SESSION_RETENTION_DAYS);
  const idempotencyRetentionDays = parsePositiveInt(env?.IDEMPOTENCY_RETENTION_DAYS, DEFAULT_IDEMPOTENCY_RETENTION_DAYS);

  const cutoff7dUtc = toSqliteUtc(new Date(nowMs - conversationExpirationDays * 24 * 60 * 60 * 1000));
  const cutoff48hUtc = toSqliteUtc(new Date(nowMs - 48 * 60 * 60 * 1000));
  const cutoffSessionsUtc = toSqliteUtc(new Date(nowMs - sessionRetentionDays * 24 * 60 * 60 * 1000));
  const cutoffIdempotencyUtc = toSqliteUtc(new Date(nowMs - idempotencyRetentionDays * 24 * 60 * 60 * 1000));

  const results = {
    conversationsDeleted: 0,
    messagesDeleted: 0,
    imagesDeleted: 0,
    r2ObjectsDeleted: 0,
    expiredReservationsUpdated: 0,
    usageEventsPurged: 0,
    rateLimitsDeleted: 0,
    sessionsDeleted: 0,
    idempotencyKeysDeleted: 0,
    pendingRegistrationsDeleted: 0,
    batchLimit,
    hasMore: false,
    timestamp: new Date(nowMs).toISOString(),
    errors: []
  };

  if (!env || !env.DB) {
    throw new Error('Database binding (DB) is missing');
  }

  // 1. Bounded purge of conversations expired at >= 7 days of inactivity (`last_activity_at <= cutoff7dUtc`)
  try {
    const expiredConvs = await env.DB.prepare(
      `SELECT id FROM conversations
       WHERE last_activity_at <= ?
       ORDER BY last_activity_at ASC, id ASC
       LIMIT ?`
    ).bind(cutoff7dUtc, batchLimit).all();

    const convIds = (expiredConvs.results || []).map((r) => r.id).filter((id) => id !== null && id !== undefined);
    if (convIds.length === batchLimit) {
      results.hasMore = true;
    }

    for (const chunk of chunkArray(convIds, D1_SAFE_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');

      const msgDel = await env.DB.prepare(
        `DELETE FROM messages WHERE conversation_id IN (${placeholders}) OR chat_id IN (${placeholders})`
      ).bind(...chunk, ...chunk).run();
      results.messagesDeleted += msgDel.meta?.changes ?? 0;

      const convDel = await env.DB.prepare(
        `DELETE FROM conversations WHERE id IN (${placeholders})`
      ).bind(...chunk).run();
      results.conversationsDeleted += convDel.meta?.changes ?? 0;
    }

    // Bounded orphan message cleanup (e.g., leftovers from interrupted deletes)
    const orphanRes = await env.DB.prepare(
      `DELETE FROM messages
       WHERE id IN (
         SELECT id FROM messages
         WHERE conversation_id IS NOT NULL
           AND conversation_id NOT IN (SELECT id FROM conversations)
         LIMIT ?
       )`
    ).bind(batchLimit).run();
    results.messagesDeleted += orphanRes.meta?.changes ?? 0;
  } catch (err) {
    results.errors.push(`Conversation cleanup failed: ${err.message}`);
  }

  // 2. Bounded expiration of stale PENDING quota_reservations + old cancelled/expired cleanup
  try {
    const resvExpire = await env.DB.prepare(
      `UPDATE quota_reservations
       SET status = 'EXPIRED'
       WHERE id IN (
         SELECT id FROM quota_reservations
         WHERE status = 'PENDING' AND expires_at <= ?
         ORDER BY expires_at ASC, id ASC
         LIMIT ?
       )`
    ).bind(nowUtc, batchLimit).run();
    results.expiredReservationsUpdated = resvExpire.meta?.changes ?? 0;

    // Clean up old terminal failure/expired reservations (>48h) while preserving recent idempotency records
    await env.DB.prepare(
      `DELETE FROM quota_reservations
       WHERE id IN (
         SELECT id FROM quota_reservations
         WHERE status IN ('EXPIRED', 'CANCELLED') AND expires_at <= ?
         ORDER BY expires_at ASC, id ASC
         LIMIT ?
       )`
    ).bind(cutoff48hUtc, batchLimit).run();
  } catch (err) {
    results.errors.push(`Reservation cleanup failed: ${err.message}`);
  }

  // 3. Bounded purge of expired temporary image records (`expires_at <= nowUtc`)
  try {
    const expiredImages = await env.DB.prepare(
      `SELECT id, r2_key FROM images
       WHERE expires_at <= ?
       ORDER BY expires_at ASC, id ASC
       LIMIT ?`
    ).bind(nowUtc, batchLimit).all();

    const images = expiredImages.results || [];
    if (images.length === batchLimit) {
      results.hasMore = true;
    }

    if (images.length > 0) {
      // Delete objects from R2 bucket if configured (missing R2 object or R2 error never blocks D1 row cleanup)
      if (env.IMAGES_BUCKET) {
        for (const img of images) {
          if (img.r2_key) {
            try {
              await env.IMAGES_BUCKET.delete(img.r2_key);
              results.r2ObjectsDeleted++;
            } catch (r2Err) {
              results.errors.push(`R2 delete failed for ${img.r2_key}: ${r2Err.message}`);
            }
          }
        }
      }

      // Delete metadata records from D1 in D1-safe chunks (<= 50 bound variables per statement)
      const idsToDelete = images.map((img) => img.id);
      for (const idChunk of chunkArray(idsToDelete, D1_SAFE_CHUNK_SIZE)) {
        const placeholders = idChunk.map(() => '?').join(',');
        const imgResult = await env.DB.prepare(
          `DELETE FROM images WHERE id IN (${placeholders})`
        ).bind(...idChunk).run();
        results.imagesDeleted += imgResult.meta?.changes ?? 0;
      }
    }
  } catch (err) {
    results.errors.push(`Image cleanup failed: ${err.message}`);
  }

  // 4. Bounded purge of rolling usage events older than 48 hours (`created_at <= nowUtc - 48h`)
  try {
    const usageResult = await env.DB.prepare(
      `DELETE FROM usage_events
       WHERE id IN (
         SELECT id FROM usage_events
         WHERE created_at <= ?
         ORDER BY created_at ASC, id ASC
         LIMIT ?
       )`
    ).bind(cutoff48hUtc, batchLimit).run();

    results.usageEventsPurged = usageResult.meta?.changes ?? 0;
    if (results.usageEventsPurged === batchLimit) {
      results.hasMore = true;
    }
  } catch (err) {
    results.errors.push(`Usage events cleanup failed: ${err.message}`);
  }

  // 5. Bounded cleanup of expired rate-limit windows (leaves active windows untouched)
  try {
    const retentionMs = Number.parseInt(String(env?.RATE_LIMIT_RETENTION_MS || ''), 10);
    const effectiveRetentionMs = Number.isFinite(retentionMs) && retentionMs > 0
      ? retentionMs
      : RATE_LIMIT_RETENTION_MS;
    const cutoffMs = nowMs - effectiveRetentionMs;

    const rateLimitResult = await env.DB.prepare(
      `DELETE FROM rate_limits
       WHERE rate_key IN (
         SELECT rate_key FROM rate_limits
         WHERE window_start_ms < ?
         ORDER BY window_start_ms ASC
         LIMIT ?
       )`
    ).bind(cutoffMs, batchLimit).run();

    results.rateLimitsDeleted = rateLimitResult.meta?.changes ?? 0;
    if (results.rateLimitsDeleted === batchLimit) {
      results.hasMore = true;
    }
  } catch (err) {
    results.errors.push(`Rate limits cleanup failed: ${err.message}`);
  }

  // 6. Bounded cleanup of revoked/expired sessions older than the retention grace window
  // Active sessions (`revoked_at IS NULL AND expires_at > nowUtc`) are NEVER touched.
  try {
    const sessionResult = await env.DB.prepare(
      `DELETE FROM sessions
       WHERE id IN (
         SELECT id FROM sessions
         WHERE (revoked_at IS NOT NULL AND revoked_at <= ?)
            OR expires_at <= ?
         ORDER BY COALESCE(revoked_at, expires_at) ASC, id ASC
         LIMIT ?
       )`
    ).bind(cutoffSessionsUtc, cutoffSessionsUtc, batchLimit).run();

    results.sessionsDeleted = sessionResult.meta?.changes ?? 0;
    if (results.sessionsDeleted === batchLimit) {
      results.hasMore = true;
    }
  } catch (err) {
    results.errors.push(`Sessions cleanup failed: ${err.message}`);
  }

  // 7. Bounded cleanup of expired terminal purchase_idempotency_keys past retention grace window
  // Never deletes IN_PROGRESS keys, recent COMPLETED/FAILED keys, payments, or subscriptions.
  try {
    const idempResult = await env.DB.prepare(
      `DELETE FROM purchase_idempotency_keys
       WHERE id IN (
         SELECT id FROM purchase_idempotency_keys
         WHERE status IN ('COMPLETED', 'FAILED')
           AND expires_at IS NOT NULL
           AND expires_at <= ?
         ORDER BY expires_at ASC, id ASC
         LIMIT ?
       )`
    ).bind(cutoffIdempotencyUtc, batchLimit).run();

    results.idempotencyKeysDeleted = idempResult.meta?.changes ?? 0;
    if (results.idempotencyKeysDeleted === batchLimit) {
      results.hasMore = true;
    }
  } catch (err) {
    results.errors.push(`Purchase idempotency cleanup failed: ${err.message}`);
  }

  // 8. Bounded cleanup of expired abandoned PENDING registrations (never touches ACTIVE accounts
  // or any account with sessions, payments, or subscriptions).
  try {
    const pendingResult = await env.DB.prepare(
      `DELETE FROM users
       WHERE id IN (
         SELECT id FROM users
         WHERE registration_state = 'PENDING'
           AND deleted_at IS NULL
           AND registration_expires_at IS NOT NULL
           AND registration_expires_at <= ?
           AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.user_id = users.id)
           AND NOT EXISTS (SELECT 1 FROM payments WHERE payments.original_user_id = users.id)
           AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE subscriptions.original_user_id = users.id)
         ORDER BY registration_expires_at ASC, id ASC
         LIMIT ?
       )`
    ).bind(nowUtc, batchLimit).run();

    results.pendingRegistrationsDeleted = pendingResult.meta?.changes ?? 0;
    if (results.pendingRegistrationsDeleted === batchLimit) {
      results.hasMore = true;
    }
  } catch (err) {
    results.errors.push(`Pending registration cleanup failed: ${err.message}`);
  }

  return results;
}
