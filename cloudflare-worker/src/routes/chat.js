/**
 * Primary Chat Route for Cloudflare Worker
 * Includes: Distributed Rate Limiting, Input & Image Payload Validation,
 * LLM Intent Classification, Persian-to-English Image Prompt Engineering,
 * Android Synthetic Conversation ID Compatibility, and Atomic Quota Reservation & Rollback.
 */

import { authenticateToken } from '../middleware/auth.js';
import { checkRateLimit } from '../middleware/rateLimit.js';
import { assertQuotaAvailable, commitUsageEvent, cancelUsageReservation } from '../services/quota.js';
import { callGroqChat, analyzeImageWithGroq, parsePositiveInt } from '../services/groq.js';
import { detectUserIntent } from '../services/intentDetection.js';
import { generateImagePrompt } from '../services/imagePrompt.js';
import { generateImageWithWorkersAI } from '../services/cloudflareAI.js';
import { toSqliteUtc } from '../services/subscription.js';
import { parseConversationId, resolveConversationForPost } from './conversations.js';

const DEFAULT_MAX_CHAT_MESSAGE_LENGTH = 4000;
const DEFAULT_MAX_IMAGE_BASE64_BYTES = 12 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

function validateAttachedImage(imageBase64, mimeType, maxBytes) {
  const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '').trim();
  if (cleanBase64.length === 0) {
    return { ok: false, status: 400, error: 'داده‌های تصویر ارسالی خالی می‌باشد.' };
  }

  const normalizedMime = (mimeType || 'image/jpeg').toLowerCase();
  if (!ALLOWED_MIME_TYPES.includes(normalizedMime)) {
    return { ok: false, status: 400, error: 'فرمت تصویر پشتیبانی نمی‌شود. فقط فرمت‌های JPEG، PNG و WEBP مجاز هستند.' };
  }

  const approxBytes = Math.ceil((cleanBase64.length * 3) / 4);
  if (approxBytes > maxBytes) {
    const maxMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    return { ok: false, status: 413, error: `حجم تصویر ارسالی بیش از ${maxMb} مگابایت است.` };
  }

  return { ok: true, cleanBase64, mimeType: normalizedMime };
}

export async function handleChatRoutes(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  // 1. DELETE /api/chat/:id (Delegates to conversation delete)
  const chatDeleteMatch = path.match(/^\/api\/chat\/(\d+)$/);
  if (chatDeleteMatch && method === 'DELETE') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const convId = parseConversationId(chatDeleteMatch[1]);
    const userId = auth.user.id;

    const conv = convId
      ? await env.DB.prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?').bind(convId, userId).first()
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

  // 2. POST /api/chat
  if (path === '/api/chat' && method === 'POST') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const userId = auth.user.id;

    // Distributed Rate Limit Check (Multi-instance atomic D1)
    const chatRateOk = await checkRateLimit(env.DB, `chat_${userId}`, 120, 60000);
    if (!chatRateOk) {
      return jsonResponse({
        success: false,
        error: 'تعداد درخواست‌های شما بیش از حد مجاز است. لطفاً کمی صبر کنید.'
      }, 429);
    }

    let body = {};
    try { body = await request.json(); } catch (e) {
      return jsonResponse({ success: false, error: 'فرمت داده‌ها نامعتبر است.' }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ success: false, error: 'فرمت داده‌ها نامعتبر است.' }, 400);
    }

    const {
      message,
      messages: customMessages,
      conversation_id,
      chat_id,
      image_base64,
      mime_type,
      history,
      model: requestedModel
    } = body;

    const maxMessageLength = parsePositiveInt(env?.MAX_CHAT_MESSAGE_LENGTH, DEFAULT_MAX_CHAT_MESSAGE_LENGTH);
    const maxImageBytes = parsePositiveInt(env?.MAX_IMAGE_BASE64_BYTES, DEFAULT_MAX_IMAGE_BASE64_BYTES);

    let userPrompt = '';
    if (typeof message === 'string') {
      userPrompt = message.trim();
    } else if (Array.isArray(customMessages) && customMessages.length > 0) {
      const lastUser = customMessages.slice().reverse().find(m => m && m.role === 'user');
      userPrompt = lastUser && typeof lastUser.content === 'string' ? lastUser.content.trim() : '';
    }

    const hasImagePayload = image_base64 !== undefined && image_base64 !== null && image_base64 !== '';
    if (!userPrompt && !hasImagePayload) {
      return jsonResponse({ success: false, error: 'متن پیام نمی‌تواند خالی باشد.' }, 400);
    }

    if (userPrompt.length > maxMessageLength) {
      return jsonResponse({
        success: false,
        error: `طول پیام ارسالی بیش از حد مجاز است. حداکثر ${maxMessageLength} کاراکتر مجاز می‌باشد.`
      }, 400);
    }

    if (Array.isArray(customMessages)) {
      for (const m of customMessages) {
        if (m && typeof m.content === 'string' && m.content.trim().length > maxMessageLength) {
          return jsonResponse({
            success: false,
            error: `طول پیام ارسالی بیش از حد مجاز است. حداکثر ${maxMessageLength} کاراکتر مجاز می‌باشد.`
          }, 400);
        }
      }
    }

    let validatedImage = null;
    if (hasImagePayload) {
      if (typeof image_base64 !== 'string') {
        return jsonResponse({ success: false, error: 'فرمت تصویر ارسالی نامعتبر است.' }, 400);
      }
      validatedImage = validateAttachedImage(image_base64, mime_type, maxImageBytes);
      if (!validatedImage.ok) {
        return jsonResponse({ success: false, error: validatedImage.error }, validatedImage.status);
      }

      const visionRateOk = await checkRateLimit(env.DB, `vision_${userId}`, 15, 60000);
      if (!visionRateOk) {
        return jsonResponse({
          success: false,
          error: 'تعداد درخواست‌های تحلیل تصویر بیش از حد مجاز است. لطفاً کمی صبر کنید.'
        }, 429);
      }
    }

    // Validate & resolve conversation_id/chat_id BEFORE quota reservation or AI execution
    const requestNowUtc = toSqliteUtc(new Date());
    const convResolution = await resolveConversationForPost(env.DB, {
      conversation_id,
      chat_id,
      userId,
      env,
      now: requestNowUtc
    });
    if (!convResolution.ok) {
      return jsonResponse({
        success: false,
        error: convResolution.error
      }, convResolution.status);
    }
    const existingConv = convResolution.existingConv;

    // Determine User Intent BEFORE reserving quota (so informational questions never consume image quota or double-reserve)
    const isImageAnalysis = Boolean(validatedImage);
    let intentResult = { intent: isImageAnalysis ? 'analyze_image' : 'chat', visualPrompt: null, clarificationQuestion: null };
    if (!isImageAnalysis) {
      intentResult = await detectUserIntent(userPrompt, false, env);
    }

    const isImageGen = !isImageAnalysis && intentResult.intent === 'generate_image';
    if (isImageGen) {
      const genRateOk = await checkRateLimit(env.DB, `gen_${userId}`, 10, 60000);
      if (!genRateOk) {
        return jsonResponse({
          success: false,
          error: 'تعداد درخواست‌های تولید تصویر بیش از حد مجاز است. لطفاً کمی صبر کنید.'
        }, 429);
      }
    }

    const actionType = isImageAnalysis ? 'image_analysis' : isImageGen ? 'image_generation' : 'chat';

    const idempotencyKey = (
      request.headers.get('Idempotency-Key') ||
      request.headers.get('idempotency-key') ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '') ||
      (typeof body.idempotency_key === 'string' ? body.idempotency_key : '')
    ).trim() || null;

    // Single Atomic Quota Reservation for the resolved actionType
    let reservation;
    try {
      reservation = await assertQuotaAvailable(env.DB, userId, actionType, env, { idempotencyKey });
    } catch (err) {
      return jsonResponse({
        success: false,
        error: err.message,
        quotaExhausted: err.statusCode === 429,
        code: err.code || (err.statusCode === 429 ? 'QUOTA_EXHAUSTED' : 'DUPLICATE_REQUEST'),
        action: actionType
      }, err.statusCode || 429);
    }

    // Execute corresponding AI Service BEFORE mutating conversations/messages/last_activity_at
    let replyText = '';
    let generatedImageBase64 = null;
    let genResult = null;
    let modelUsed = '';
    let revisedPrompt = null;

    try {
      if (isImageAnalysis) {
        const visionResult = await analyzeImageWithGroq({
          imageBase64: validatedImage.cleanBase64,
          mimeType: validatedImage.mimeType,
          prompt: userPrompt
        }, env);
        replyText = visionResult.text;
        modelUsed = visionResult.model;
      } else if (isImageGen) {
        const promptSource = intentResult.visualPrompt || userPrompt;
        const promptResult = await generateImagePrompt(promptSource, { isExplicit: true }, env);
        if (!promptResult.isImageRequest) {
          await cancelUsageReservation(env.DB, userId, reservation.reservationId);
          return jsonResponse({
            success: false,
            error: promptResult.error || 'درخواست ارسالی مربوط به تولید تصویر نمی‌باشد.'
          }, 400);
        }

        revisedPrompt = promptResult.englishPrompt;

        genResult = await generateImageWithWorkersAI({
          prompt: revisedPrompt,
          requestedModel: typeof requestedModel === 'string' ? requestedModel : null,
          userId,
          conversationId: existingConv ? existingConv.id : null,
          db: env.DB,
          r2: env.IMAGES_BUCKET,
          ai: env.AI,
          env,
          skipDbInsert: !existingConv
        });
        replyText = 'تصویر شما با موفقیت تولید شد.';
        generatedImageBase64 = genResult.image_base64;
        modelUsed = genResult.model;
      } else if (intentResult.intent === 'analyze_image') {
        replyText = intentResult.clarificationQuestion || 'لطفاً تصویری که مد نظر دارید را از طریق دکمه گالری پیوست نمایید تا آن را با دقت تحلیل و توصیف کنم.';
        modelUsed = 'intent-guide';
      } else if (intentResult.intent === 'edit_image') {
        replyText = intentResult.clarificationQuestion || 'لطفاً تصویری که قصد ویرایش آن را دارید انتخاب یا ارسال فرمایید تا تغییرات مورد نظرتان بررسی شود.';
        modelUsed = 'intent-guide';
      } else if (intentResult.intent === 'ambiguous') {
        replyText = intentResult.clarificationQuestion || 'آیا تمایل دارید تصویری برای این موضوع بسازم یا به گفت‌وگوی متنی ادامه دهیم؟';
        modelUsed = 'intent-guide';
      } else {
        const messages = [];

        if (Array.isArray(customMessages) && customMessages.length > 0) {
          for (const m of customMessages) {
            if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
              messages.push({ role: m.role, content: m.content });
            }
          }
        } else {
          if (Array.isArray(history) && history.length > 0) {
            for (const h of history.slice(-10)) {
              if (h && typeof h.content === 'string') {
                messages.push({
                  role: h.sender === 'user' ? 'user' : 'assistant',
                  content: h.content
                });
              }
            }
          } else if (existingConv) {
            const recentMsgs = await env.DB.prepare(
              `SELECT sender, content FROM messages
               WHERE conversation_id = ? AND deleted_at IS NULL
               ORDER BY created_at DESC LIMIT 8`
            ).bind(existingConv.id).all();

            for (const m of (recentMsgs.results || []).reverse()) {
              messages.push({
                role: m.sender === 'user' ? 'user' : 'assistant',
                content: m.content
              });
            }
          }

          if (!messages.some(m => m.role === 'user' && m.content === userPrompt)) {
            messages.push({ role: 'user', content: userPrompt });
          }
        }

        const groqResult = await callGroqChat(messages, env);
        replyText = groqResult.text;
        modelUsed = groqResult.model;
      }
    } catch (aiErr) {
      await cancelUsageReservation(env.DB, userId, reservation.reservationId);
      const rawCode = aiErr.statusCode || 500;
      const safeStatus = (rawCode === 401 || rawCode === 403) ? 502 : rawCode;
      return jsonResponse({
        success: false,
        error: aiErr.message || 'خطا در ارتباط با سرویس هوش مصنوعی.'
      }, safeStatus);
    }

    // AI succeeded: persist conversation creation / retention extension and messages
    const commitNowUtc = toSqliteUtc(new Date());
    let convId = existingConv ? existingConv.id : null;

    if (convId) {
      await env.DB.prepare(
        `UPDATE conversations
         SET last_activity_at = ?, last_accessed_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      ).bind(commitNowUtc, commitNowUtc, commitNowUtc, convId, userId).run();
    } else {
      const title = userPrompt.slice(0, 36) || (isImageAnalysis ? 'تحلیل تصویر' : 'گفتگوی جدید');
      const insertConv = await env.DB.prepare(
        `INSERT INTO conversations (user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(userId, title, commitNowUtc, commitNowUtc, commitNowUtc, commitNowUtc).run();
      convId = insertConv.meta?.last_row_id;

      // Persist deferred R2 image metadata ONLY if an actual R2 object was stored
      if (isImageGen && genResult?.r2_key) {
        try {
          const imageExpHours = parsePositiveInt(env?.IMAGE_EXPIRATION_HOURS, 24);
          await env.DB.prepare(
            `INSERT INTO images (user_id, conversation_id, r2_key, mime_type, size_bytes, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            userId,
            convId,
            genResult.r2_key,
            genResult.mime_type,
            genResult.size_bytes || 0,
            genResult.created_at || commitNowUtc,
            genResult.expires_at || toSqliteUtc(new Date(Date.now() + imageExpHours * 60 * 60 * 1000))
          ).run();
        } catch (imgDbErr) {
          console.warn('Failed to persist deferred image metadata:', imgDbErr.message);
        }
      }
    }

    await env.DB.prepare(
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, image_url, created_at)
       VALUES (?, ?, ?, 'user', ?, ?, ?)`
    ).bind(
      convId,
      convId,
      userId,
      userPrompt || (isImageAnalysis ? 'تحلیل تصویر' : ''),
      isImageAnalysis ? 'embedded:base64' : null,
      commitNowUtc
    ).run();

    await env.DB.prepare(
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, image_url, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?)`
    ).bind(convId, convId, userId, replyText, genResult?.r2_key || null, commitNowUtc).run();

    const updatedQuota = await commitUsageEvent(
      env.DB,
      userId,
      reservation.reservationId,
      actionType,
      reservation.isUnlimited,
      env,
      { now: commitNowUtc }
    );

    return jsonResponse({
      success: true,
      action: actionType === 'image_generation' ? 'generate' : actionType === 'image_analysis' ? 'analyze' : 'chat',
      reply: replyText,
      message: {
        role: 'assistant',
        sender: 'assistant',
        content: replyText
      },
      model: modelUsed,
      revised_prompt: revisedPrompt,
      id: convId,
      conversation_id: convId,
      conversationId: convId,
      chat_id: convId,
      chatId: convId,
      image_base64: generatedImageBase64,
      imageBase64: generatedImageBase64,
      mime_type: generatedImageBase64 ? (genResult?.mime_type || 'image/jpeg') : null,
      chatRemaining: updatedQuota.chatRemaining,
      chat_remaining: updatedQuota.chatRemaining,
      imageAnalysisRemaining: updatedQuota.imageAnalysisRemaining,
      image_analysis_remaining: updatedQuota.imageAnalysisRemaining,
      imageGenerationRemaining: updatedQuota.imageGenerationRemaining,
      image_generation_remaining: updatedQuota.imageGenerationRemaining,
      imageRemaining: updatedQuota.imageRemaining,
      image_remaining: updatedQuota.imageRemaining,
      created_at: new Date().toISOString()
    });
  }

  return null;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    }
  });
}
