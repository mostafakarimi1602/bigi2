/**
 * Images Routes for Cloudflare Worker
 * Includes: Distributed Rate Limiting, Payload Validation, Android Synthetic Conversation ID Support,
 * Persian-to-English Prompt Engineering, Request Model Allowlist, Atomic Quotas, and Safe Optional R2 Serving.
 */

import { authenticateToken } from '../middleware/auth.js';
import { checkRateLimit } from '../middleware/rateLimit.js';
import { assertQuotaAvailable, commitUsageEvent, cancelUsageReservation } from '../services/quota.js';
import { analyzeImageWithGroq, parsePositiveInt } from '../services/groq.js';
import { generateImagePrompt } from '../services/imagePrompt.js';
import { generateImageWithWorkersAI } from '../services/cloudflareAI.js';
import { toSqliteUtc, parseSqliteUtcMs } from '../services/subscription.js';
import { resolveConversationForPost } from './conversations.js';

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const DEFAULT_MAX_IMAGE_BASE64_BYTES = 12 * 1024 * 1024;
const DEFAULT_MAX_CHAT_MESSAGE_LENGTH = 4000;

function extractIdempotencyKey(request, body) {
  return (
    request.headers.get('Idempotency-Key') ||
    request.headers.get('idempotency-key') ||
    (typeof body?.idempotencyKey === 'string' ? body.idempotencyKey : '') ||
    (typeof body?.idempotency_key === 'string' ? body.idempotency_key : '')
  ).trim() || null;
}

export async function handleImagesRoutes(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  const maxImageBytes = parsePositiveInt(env?.MAX_IMAGE_BASE64_BYTES, DEFAULT_MAX_IMAGE_BASE64_BYTES);
  const maxMessageLength = parsePositiveInt(env?.MAX_CHAT_MESSAGE_LENGTH, DEFAULT_MAX_CHAT_MESSAGE_LENGTH);

  // 1. POST /api/images/analyze or POST /api/chat/analyze-image
  if ((path === '/api/images/analyze' || path === '/api/chat/analyze-image') && method === 'POST') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const userId = auth.user.id;

    const rateOk = await checkRateLimit(env.DB, `vision_${userId}`, 15, 60000);
    if (!rateOk) {
      return jsonResponse({
        success: false,
        error: 'تعداد درخواست‌های تحلیل تصویر بیش از حد مجاز است. لطفاً کمی صبر کنید.'
      }, 429);
    }

    let body = {};
    try { body = await request.json(); } catch (e) {
      return jsonResponse({ success: false, error: 'فرمت داده‌ها نامعتبر است.' }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ success: false, error: 'فرمت داده‌ها نامعتبر است.' }, 400);
    }

    const { image_base64, mime_type, prompt, conversation_id, chat_id } = body;

    if (!image_base64 || typeof image_base64 !== 'string') {
      return jsonResponse({ success: false, error: 'تصویر جهت تحلیل ارسال نشده است.' }, 400);
    }

    const cleanBase64 = image_base64.replace(/^data:image\/[a-z]+;base64,/, '').trim();
    if (cleanBase64.length === 0) {
      return jsonResponse({ success: false, error: 'داده‌های تصویر ارسالی خالی می‌باشد.' }, 400);
    }

    const normalizedMime = (mime_type || 'image/jpeg').toLowerCase();
    if (!ALLOWED_MIME_TYPES.includes(normalizedMime)) {
      return jsonResponse({ success: false, error: 'فرمت تصویر پشتیبانی نمی‌شود. فقط فرمت‌های JPEG، PNG و WEBP مجاز هستند.' }, 400);
    }

    const approxBytes = Math.ceil((cleanBase64.length * 3) / 4);
    if (approxBytes > maxImageBytes) {
      const maxMb = Math.max(1, Math.round(maxImageBytes / (1024 * 1024)));
      return jsonResponse({ success: false, error: `حجم تصویر ارسالی بیش از ${maxMb} مگابایت است.` }, 413);
    }

    if (typeof prompt === 'string' && prompt.trim().length > maxMessageLength) {
      return jsonResponse({
        success: false,
        error: `طول پرامپت ارسالی بیش از حد مجاز است. حداکثر ${maxMessageLength} کاراکتر مجاز می‌باشد.`
      }, 400);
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

    const idempotencyKey = extractIdempotencyKey(request, body);
    let reservation;
    try {
      reservation = await assertQuotaAvailable(env.DB, userId, 'image_analysis', env, { idempotencyKey });
    } catch (err) {
      return jsonResponse({
        success: false,
        error: err.message,
        quotaExhausted: err.statusCode === 429,
        code: err.code || (err.statusCode === 429 ? 'QUOTA_EXHAUSTED' : 'DUPLICATE_REQUEST'),
        action: 'image_analysis'
      }, err.statusCode || 429);
    }

    const userPrompt = (typeof prompt === 'string' && prompt.trim().length > 0)
      ? prompt.trim()
      : 'این تصویر را به دقت تحلیل کن و جزئیات آن را توضیح بده.';

    // Call Groq Vision BEFORE creating/extending conversation or inserting messages
    let aiResult;
    try {
      aiResult = await analyzeImageWithGroq({
        imageBase64: cleanBase64,
        mimeType: normalizedMime,
        prompt: userPrompt
      }, env);
    } catch (err) {
      await cancelUsageReservation(env.DB, userId, reservation.reservationId);
      const rawCode = err.statusCode || 500;
      const safeStatus = (rawCode === 401 || rawCode === 403) ? 502 : rawCode;
      return jsonResponse({
        success: false,
        error: err.message || 'خطا در تحلیل تصویر توسط هوش مصنوعی.'
      }, safeStatus);
    }

    // AI succeeded: update/create canonical conversation & insert messages
    const commitNowUtc = toSqliteUtc(new Date());
    let convId = existingConv ? existingConv.id : null;
    if (convId) {
      await env.DB.prepare(
        `UPDATE conversations
         SET last_activity_at = ?, last_accessed_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      ).bind(commitNowUtc, commitNowUtc, commitNowUtc, convId, userId).run();
    } else {
      const title = userPrompt.slice(0, 36) || 'تحلیل تصویر';
      const cRes = await env.DB.prepare(
        `INSERT INTO conversations (user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(userId, title, commitNowUtc, commitNowUtc, commitNowUtc, commitNowUtc).run();
      convId = cRes.meta?.last_row_id;
    }

    await env.DB.prepare(
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, image_url, created_at)
       VALUES (?, ?, ?, 'user', ?, 'embedded:base64', ?)`
    ).bind(convId, convId, userId, userPrompt, commitNowUtc).run();

    await env.DB.prepare(
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?)`
    ).bind(convId, convId, userId, aiResult.text, commitNowUtc).run();

    const updatedQuota = await commitUsageEvent(
      env.DB,
      userId,
      reservation.reservationId,
      'image_analysis',
      reservation.isUnlimited,
      env,
      { now: commitNowUtc }
    );

    return jsonResponse({
      success: true,
      action: 'analyze',
      analysis: aiResult.text,
      reply: aiResult.text,
      model: aiResult.model,
      id: convId,
      conversation_id: convId,
      conversationId: convId,
      chat_id: convId,
      chatId: convId,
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

  // 2. POST /api/images/generate
  if (path === '/api/images/generate' && method === 'POST') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const userId = auth.user.id;

    const rateOk = await checkRateLimit(env.DB, `gen_${userId}`, 10, 60000);
    if (!rateOk) {
      return jsonResponse({
        success: false,
        error: 'تعداد درخواست‌های تولید تصویر بیش از حد مجاز است. لطفاً کمی صبر کنید.'
      }, 429);
    }

    let body = {};
    try { body = await request.json(); } catch (e) {
      return jsonResponse({ success: false, error: 'فرمت داده‌ها نامعتبر است.' }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ success: false, error: 'فرمت داده‌ها نامعتبر است.' }, 400);
    }

    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) {
      return jsonResponse({ success: false, error: 'توصیف تصویر (prompt) نمی‌تواند خالی باشد.' }, 400);
    }

    if (prompt.length > maxMessageLength) {
      return jsonResponse({
        success: false,
        error: `طول توضیحات تصویر بیش از حد مجاز است. حداکثر ${maxMessageLength} کاراکتر مجاز می‌باشد.`
      }, 400);
    }

    // Validate & resolve conversation_id/chat_id BEFORE quota reservation or AI execution
    const requestNowUtc = toSqliteUtc(new Date());
    const convResolution = await resolveConversationForPost(env.DB, {
      conversation_id: body.conversation_id,
      chat_id: body.chat_id,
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

    const idempotencyKey = extractIdempotencyKey(request, body);
    let reservation;
    try {
      reservation = await assertQuotaAvailable(env.DB, userId, 'image_generation', env, { idempotencyKey });
    } catch (err) {
      return jsonResponse({
        success: false,
        error: err.message,
        quotaExhausted: err.statusCode === 429,
        code: err.code || (err.statusCode === 429 ? 'QUOTA_EXHAUSTED' : 'DUPLICATE_REQUEST'),
        action: 'image_generation'
      }, err.statusCode || 429);
    }

    // Convert natural/Persian prompt to optimized English prompt with dictionary fallback
    const promptResult = await generateImagePrompt(prompt, { isExplicit: true }, env);
    if (!promptResult.isImageRequest) {
      await cancelUsageReservation(env.DB, userId, reservation.reservationId);
      return jsonResponse({
        success: false,
        error: promptResult.error || 'درخواست ارسالی مربوط به تولید تصویر نمی‌باشد.'
      }, 400);
    }

    const englishPrompt = promptResult.englishPrompt;

    // Call Workers AI BEFORE creating/extending conversation or inserting messages
    let genResult;
    try {
      genResult = await generateImageWithWorkersAI({
        prompt: englishPrompt,
        requestedModel: typeof body.model === 'string' ? body.model : null,
        userId,
        conversationId: existingConv ? existingConv.id : null,
        db: env.DB,
        r2: env.IMAGES_BUCKET,
        ai: env.AI,
        env,
        skipDbInsert: !existingConv
      });
    } catch (err) {
      await cancelUsageReservation(env.DB, userId, reservation.reservationId);
      const rawCode = err.statusCode || 502;
      const safeStatus = (rawCode === 401 || rawCode === 403) ? 502 : rawCode;
      return jsonResponse({
        success: false,
        error: err.message || 'خطا در تولید تصویر توسط هوش مصنوعی.'
      }, safeStatus);
    }

    // AI succeeded: update/create canonical conversation, persist deferred image metadata only if R2 stored, insert messages
    const commitNowUtc = toSqliteUtc(new Date());
    let convId = existingConv ? existingConv.id : null;
    if (convId) {
      await env.DB.prepare(
        `UPDATE conversations
         SET last_activity_at = ?, last_accessed_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      ).bind(commitNowUtc, commitNowUtc, commitNowUtc, convId, userId).run();
    } else {
      const title = prompt.slice(0, 36) || 'تولید تصویر';
      const cRes = await env.DB.prepare(
        `INSERT INTO conversations (user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(userId, title, commitNowUtc, commitNowUtc, commitNowUtc, commitNowUtc).run();
      convId = cRes.meta?.last_row_id;

      if (genResult?.r2_key) {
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
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, created_at)
       VALUES (?, ?, ?, 'user', ?, ?)`
    ).bind(convId, convId, userId, prompt, commitNowUtc).run();

    await env.DB.prepare(
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, image_url, created_at)
       VALUES (?, ?, ?, 'assistant', 'تصویر با موفقیت تولید شد.', ?, ?)`
    ).bind(convId, convId, userId, genResult.r2_key || null, commitNowUtc).run();

    const updatedQuota = await commitUsageEvent(
      env.DB,
      userId,
      reservation.reservationId,
      'image_generation',
      reservation.isUnlimited,
      env,
      { now: commitNowUtc }
    );

    return jsonResponse({
      success: true,
      action: 'generate',
      prompt,
      revised_prompt: englishPrompt,
      model: genResult.model,
      image_base64: genResult.image_base64,
      mime_type: genResult.mime_type,
      id: convId,
      conversation_id: convId,
      conversationId: convId,
      chat_id: convId,
      chatId: convId,
      chatRemaining: updatedQuota.chatRemaining,
      chat_remaining: updatedQuota.chatRemaining,
      imageAnalysisRemaining: updatedQuota.imageAnalysisRemaining,
      image_analysis_remaining: updatedQuota.imageAnalysisRemaining,
      imageGenerationRemaining: updatedQuota.imageGenerationRemaining,
      image_generation_remaining: updatedQuota.imageGenerationRemaining,
      imageRemaining: updatedQuota.imageRemaining,
      image_remaining: updatedQuota.imageRemaining
    });
  }

  // 3. GET /api/images/:key (Explicit safe disabled error when R2 is unbound; 24h UTC expiry + isolation when R2 is bound)
  const imageServeMatch = path.match(/^\/api\/images\/(.+)$/);
  if (imageServeMatch && method === 'GET') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    if (!env.IMAGES_BUCKET) {
      return jsonResponse({
        success: false,
        code: 'R2_STORAGE_DISABLED',
        error: 'سرویس ذخیره‌سازی ابری تصاویر (R2) روی این سرور فعال نیست.'
      }, 503);
    }

    const key = decodeURIComponent(imageServeMatch[1]);
    const userId = auth.user.id;

    const imgRecord = await env.DB.prepare(
      `SELECT r2_key, user_id, mime_type, expires_at FROM images WHERE r2_key = ?`
    ).bind(key).first();

    if (!imgRecord) {
      return jsonResponse({ success: false, error: 'تصویر یافت نشد.' }, 404);
    }

    if (imgRecord.user_id !== userId) {
      return jsonResponse({ success: false, error: 'شما دسترسی به این تصویر ندارید.' }, 403);
    }

    const expiresAtMs = imgRecord.expires_at ? parseSqliteUtcMs(imgRecord.expires_at) : null;
    if (expiresAtMs !== null && expiresAtMs <= Date.now()) {
      return new Response('تصویر مورد نظر به دلیل انقضای مهلت ۲۴ ساعته حذف شده است.', {
        status: 410,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }

    const object = await env.IMAGES_BUCKET.get(key);
    if (!object) {
      return jsonResponse({ success: false, error: 'فایل تصویر در باکت یافت نشد.' }, 404);
    }

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('Cache-Control', 'private, max-age=86400');

    return new Response(object.body, { headers });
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
