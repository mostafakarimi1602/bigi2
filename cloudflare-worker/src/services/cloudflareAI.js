/**
 * Cloudflare Workers AI Image Generation Service
 * Supports Flux and SDXL models with configurable model selection, fallback order,
 * per-attempt timeout, optional R2 storage (never writes bogus r2_key when unbound),
 * and configurable D1 image metadata retention.
 */

import { toSqliteUtc } from './subscription.js';
import { parsePositiveInt } from './groq.js';

export const IMAGE_MODELS = [
  '@cf/black-forest-labs/flux-1-schnell',
  '@cf/bytedance/stable-diffusion-xl-lightning',
  '@cf/stabilityai/stable-diffusion-xl-base-1.0'
];

export const SUPPORTED_IMAGE_MODELS = Object.freeze({
  '@cf/black-forest-labs/flux-1-schnell': '@cf/black-forest-labs/flux-1-schnell',
  'flux-1-schnell': '@cf/black-forest-labs/flux-1-schnell',
  'flux': '@cf/black-forest-labs/flux-1-schnell',
  '@cf/bytedance/stable-diffusion-xl-lightning': '@cf/bytedance/stable-diffusion-xl-lightning',
  'stable-diffusion-xl-lightning': '@cf/bytedance/stable-diffusion-xl-lightning',
  'sdxl-lightning': '@cf/bytedance/stable-diffusion-xl-lightning',
  '@cf/stabilityai/stable-diffusion-xl-base-1.0': '@cf/stabilityai/stable-diffusion-xl-base-1.0',
  'stable-diffusion-xl-base-1.0': '@cf/stabilityai/stable-diffusion-xl-base-1.0',
  'sdxl-base-1.0': '@cf/stabilityai/stable-diffusion-xl-base-1.0',
  'sdxl-base': '@cf/stabilityai/stable-diffusion-xl-base-1.0',
  'sdxl': '@cf/stabilityai/stable-diffusion-xl-base-1.0'
});

export function resolveSupportedImageModel(rawModel) {
  if (typeof rawModel !== 'string') return null;
  const normalized = rawModel.trim().toLowerCase();
  if (!normalized || normalized === 'auto') return null;
  return SUPPORTED_IMAGE_MODELS[normalized] || null;
}

/**
 * Resolve ordered candidate models:
 * 1. Explicit request.model ONLY if it maps to an explicitly supported model
 * 2. Configured CLOUDFLARE_IMAGE_MODEL (single model or comma-separated list, unless AUTO)
 * 3. Remaining default fallback models (flux -> lightning -> sdxl-base)
 * Capped by MAX_IMAGE_MODEL_ATTEMPTS.
 */
export function resolveImageModelCandidates({ requestedModel = null, env = null } = {}) {
  const candidates = [];
  const pushUnique = (modelId) => {
    if (modelId && !candidates.includes(modelId)) {
      candidates.push(modelId);
    }
  };

  const mappedRequestModel = resolveSupportedImageModel(requestedModel);
  if (mappedRequestModel) {
    pushUnique(mappedRequestModel);
  } else if (typeof env?.CLOUDFLARE_IMAGE_MODEL === 'string') {
    const rawConfigured = env.CLOUDFLARE_IMAGE_MODEL.trim();
    if (rawConfigured && rawConfigured.toUpperCase() !== 'AUTO') {
      for (const token of rawConfigured.split(',')) {
        const mappedEnvModel = resolveSupportedImageModel(token);
        if (mappedEnvModel) {
          pushUnique(mappedEnvModel);
        }
      }
    }
  }

  for (const fallback of IMAGE_MODELS) {
    pushUnique(fallback);
  }

  const maxAttempts = parsePositiveInt(env?.MAX_IMAGE_MODEL_ATTEMPTS, IMAGE_MODELS.length);
  return candidates.slice(0, Math.min(maxAttempts, candidates.length));
}

/**
 * Checks whether user message is a genuine image generation intent (legacy helper kept for compatibility)
 */
export function isImageGenerationIntent(text) {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase().trim();

  const explicitKeywords = [
    'عکس بساز', 'تصویر بساز', 'عکس بکش', 'تصویر بکش', 'یک عکس از', 'یک تصویر از',
    'نقاشی کن', 'عکس تولید کن', 'تصویر تولید کن', 'عکس بساز از', 'تصویر بساز از',
    'عکس از', 'تصویر از', 'طراحی کن', 'generate image', 'draw', 'create image', 'picture of'
  ];

  return explicitKeywords.some(keyword => lower.includes(keyword));
}

/**
 * Helper to convert ArrayBuffer/Uint8Array to Base64 in Workers
 */
export function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function runWithTimeout(promise, timeoutMs, model) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error(`تولید تصویر توسط مدل ${model} به اتمام زمان مجاز رسید (Timeout).`);
      err.statusCode = 504;
      err.isTimeout = true;
      reject(err);
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

/**
 * Generates an image using Cloudflare Workers AI with configurable model selection,
 * fallback order, timeout, optional R2 persistence, and D1 metadata tracking.
 */
export async function generateImageWithWorkersAI({
  prompt,
  requestedModel = null,
  userId,
  conversationId,
  db,
  r2,
  ai,
  env = null,
  now = null,
  skipDbInsert = false
}) {
  if (!ai) {
    const error = new Error('سیستم Workers AI در دسترس نیست.');
    error.statusCode = 503;
    throw error;
  }

  const candidateModels = resolveImageModelCandidates({ requestedModel, env });
  const timeoutMs = parsePositiveInt(env?.CLOUDFLARE_TIMEOUT_MS, 45000);
  const imageExpirationHours = parsePositiveInt(env?.IMAGE_EXPIRATION_HOURS, 24);

  let imageBuffer = null;
  let successfulModel = null;
  let lastError = null;

  for (const model of candidateModels) {
    try {
      const result = await runWithTimeout(ai.run(model, { prompt }), timeoutMs, model);

      if (result) {
        if (result instanceof ArrayBuffer) {
          imageBuffer = result;
        } else if (result instanceof ReadableStream) {
          imageBuffer = await new Response(result).arrayBuffer();
        } else if (result.image && typeof result.image === 'string') {
          imageBuffer = Uint8Array.from(atob(result.image), c => c.charCodeAt(0)).buffer;
        } else if (result.response) {
          imageBuffer = await new Response(result.response).arrayBuffer();
        }

        if (imageBuffer && imageBuffer.byteLength > 100) {
          successfulModel = model;
          break;
        }
      }
    } catch (err) {
      console.warn(`Model ${model} failed: ${err.message}`);
      lastError = err;
    }
  }

  if (!imageBuffer) {
    const error = new Error(
      `خطا در تولید تصویر توسط مدل‌های هوش مصنوعی: ${lastError ? lastError.message : 'پاسخ نامعتبر'}`
    );
    error.statusCode = lastError?.isTimeout
      ? 504
      : lastError?.message?.includes('needs to be run remotely')
        ? 503
        : 502;
    throw error;
  }

  const base64Data = bufferToBase64(imageBuffer);
  const mimeType = 'image/jpeg';
  const sizeBytes = imageBuffer.byteLength;

  // Store in R2 bucket ONLY if bound; never fabricate or write misleading r2_key when no bucket exists
  let storedR2Key = null;
  if (r2 && typeof r2.put === 'function') {
    const imageId = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const candidateKey = `images/${userId}/${imageId}.jpg`;
    try {
      await r2.put(candidateKey, imageBuffer, {
        httpMetadata: { contentType: mimeType },
        customMetadata: {
          userId: String(userId),
          conversationId: String(conversationId || ''),
          model: successfulModel || ''
        }
      });
      storedR2Key = candidateKey;
    } catch (r2Err) {
      console.warn('Failed to store image in R2:', r2Err.message);
      storedR2Key = null;
    }
  }

  const nowDate = now instanceof Date ? now : (now ? new Date(now) : new Date());
  const createdAtUtc = toSqliteUtc(nowDate);
  const expiresAtUtc = toSqliteUtc(new Date(nowDate.getTime() + imageExpirationHours * 60 * 60 * 1000));

  // Store metadata in D1 ONLY when R2 object was actually persisted
  if (!skipDbInsert && db && storedR2Key) {
    try {
      await db.prepare(
        `INSERT INTO images (user_id, conversation_id, r2_key, mime_type, size_bytes, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(userId, conversationId || null, storedR2Key, mimeType, sizeBytes, createdAtUtc, expiresAtUtc).run();
    } catch (dbErr) {
      console.warn('Failed to insert image metadata in D1:', dbErr.message);
    }
  }

  return {
    image_base64: base64Data,
    mime_type: mimeType,
    r2_key: storedR2Key,
    size_bytes: sizeBytes,
    model: successfulModel,
    created_at: createdAtUtc,
    expires_at: expiresAtUtc
  };
}
