/**
 * Cloudflare Workers AI Text-to-Image Service & Smart Router
 * Features:
 * - Dynamic Model Discovery via Cloudflare AI Search API
 * - Intelligent Ranking (Quality, Speed, Availability)
 * - Automatic Fallback with Circuit-Breaker Cooldown
 * - Multi-format Output Normalization (Binary, JSON base64, Byte arrays)
 * - Zero-leak Security (Credentials stripped from errors & logs)
 */

const DEFAULT_FALLBACK_MODELS = [
  '@cf/black-forest-labs/flux-1-schnell',
  '@cf/bytedance/stable-diffusion-xl-lightning',
  '@cf/stabilityai/stable-diffusion-xl-base-1.0',
  '@cf/runwayml/stable-diffusion-v1-5'
];

// Ranking preferences for known models (higher number = higher priority)
const MODEL_PRIORITY_SCORES = {
  '@cf/black-forest-labs/flux-1-schnell': 100,
  '@cf/black-forest-labs/flux-2-dev': 95,
  '@cf/black-forest-labs/flux-2-klein-4b': 92,
  '@cf/black-forest-labs/flux-2-klein-9b': 90,
  '@cf/bytedance/stable-diffusion-xl-lightning': 85,
  '@cf/stabilityai/stable-diffusion-xl-base-1.0': 80,
  '@cf/runwayml/stable-diffusion-v1-5': 70
};

// In-memory cache for discovered models and error cooldowns
let cachedDiscoveredModels = null;
let lastDiscoveryTimestamp = 0;
const DISCOVERY_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MODEL_FAILURE_COOLDOWN_MS = 60 * 1000; // 60 seconds
const modelFailureTimestamps = new Map(); // modelId -> timestamp

/**
 * Strips secret tokens and IDs from messages before returning or logging
 */
function sanitizeMessage(msg) {
  if (!msg || typeof msg !== 'string') return '';
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accId = process.env.CLOUDFLARE_ACCOUNT_ID;
  let clean = msg;
  if (token && token.trim()) {
    clean = clean.split(token.trim()).join('[REDACTED]');
  }
  if (accId && accId.trim()) {
    clean = clean.split(accId.trim()).join('[REDACTED]');
  }
  return clean;
}

/**
 * Validates presence of credentials
 */
function getCredentials() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ? process.env.CLOUDFLARE_ACCOUNT_ID.trim() : '';
  const apiToken = process.env.CLOUDFLARE_API_TOKEN ? process.env.CLOUDFLARE_API_TOKEN.trim() : '';

  if (!accountId || !apiToken) {
    const error = new Error('تنظیمات سرویس تصویر (CLOUDFLARE_ACCOUNT_ID یا CLOUDFLARE_API_TOKEN) در متغیرهای سرور یافت نشد.');
    error.statusCode = 500;
    throw error;
  }
  return { accountId, apiToken };
}

/**
 * Searches Cloudflare Workers AI for Text-to-Image models
 */
async function discoverImageModels(accountId, apiToken) {
  const now = Date.now();
  if (cachedDiscoveredModels && (now - lastDiscoveryTimestamp < DISCOVERY_CACHE_TTL_MS)) {
    return cachedDiscoveredModels;
  }

  const searchUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?task=Text-to-Image`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(searchUrl, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.result)) {
        const models = data.result
          .filter(m => {
            const taskName = m.task?.name || '';
            const taskId = m.task?.id || '';
            return taskName.toLowerCase().includes('text-to-image') ||
                   taskId.toLowerCase().includes('text-to-image') ||
                   (m.id && (m.id.includes('flux') || m.id.includes('diffusion')));
          })
          .map(m => m.id)
          .filter(Boolean);

        if (models.length > 0) {
          cachedDiscoveredModels = models;
          lastDiscoveryTimestamp = now;
          return cachedDiscoveredModels;
        }
      }
    }
  } catch (err) {
    // Non-fatal, fallback will be used
    console.warn('[CloudflareImageService] Model discovery warning:', sanitizeMessage(err.message));
  } finally {
    clearTimeout(timeoutId);
  }

  return DEFAULT_FALLBACK_MODELS;
}

/**
 * Ranks available models taking into account quality, speed, and recent failure cooldown
 */
function rankModels(modelsList) {
  const now = Date.now();
  const scored = modelsList.map(modelId => {
    let score = MODEL_PRIORITY_SCORES[modelId] || 50;
    const lastFailed = modelFailureTimestamps.get(modelId);
    if (lastFailed && (now - lastFailed < MODEL_FAILURE_COOLDOWN_MS)) {
      score -= 200; // Penalize recently failed models
    }
    return { modelId, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.map(s => s.modelId);
}

/**
 * Detects image MIME type from binary buffer magic bytes
 */
function detectMimeType(buffer) {
  if (!buffer || buffer.length < 4) return 'image/png';
  // PNG: 89 50 4E 47
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
    return 'image/jpeg';
  }
  // WEBP: RIFF ... WEBP
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46) {
    return 'image/webp';
  }
  return 'image/png';
}

/**
 * Normalizes different response formats from Cloudflare into a clean base64 string + mime_type
 */
async function parseCloudflareResponse(response, modelId) {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();

  // Case 1: Direct binary image response
  if (contentType.includes('image/') || contentType.includes('application/octet-stream')) {
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const mime = detectMimeType(buffer);
    return {
      image_base64: buffer.toString('base64'),
      mime_type: mime,
      model_used: modelId
    };
  }

  // Case 2: JSON Response with base64 image or byte array
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (parseErr) {
    // If it's raw binary treated as text
    const buffer = Buffer.from(text, 'binary');
    return {
      image_base64: buffer.toString('base64'),
      mime_type: detectMimeType(buffer),
      model_used: modelId
    };
  }

  // Handle various Workers AI JSON shapes
  let rawBase64 = null;
  if (json.result && typeof json.result === 'object') {
    if (typeof json.result.image === 'string') {
      rawBase64 = json.result.image;
    } else if (Array.isArray(json.result)) {
      const buf = Buffer.from(json.result);
      return {
        image_base64: buf.toString('base64'),
        mime_type: detectMimeType(buf),
        model_used: modelId
      };
    }
  } else if (typeof json.result === 'string') {
    rawBase64 = json.result;
  } else if (typeof json.image === 'string') {
    rawBase64 = json.image;
  }

  if (rawBase64) {
    const cleanBase64 = rawBase64.replace(/^data:image\/[a-z]+;base64,/, '').trim();
    const testBuf = Buffer.from(cleanBase64.slice(0, 32), 'base64');
    const mime = detectMimeType(testBuf);
    return {
      image_base64: cleanBase64,
      mime_type: mime,
      model_used: modelId
    };
  }

  throw new Error(`قالب پاسخ مدل ${modelId} معتبر نمی‌باشد.`);
}

/**
 * Generates an image using Cloudflare Workers AI with intelligent routing & fallback
 * @param {string} prompt - Optimized English text-to-image prompt
 * @param {Object} options - Optional generation parameters (e.g. width, height, steps)
 * @returns {Promise<{ success: boolean, image_base64: string, mime_type: string, model_used: string }>}
 */
async function generateImage(prompt, options = {}) {
  const { accountId, apiToken } = getCredentials();

  if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
    const err = new Error('پرامپت برای تولید تصویر ارسال نشده است.');
    err.statusCode = 400;
    throw err;
  }

  const configuredModel = process.env.CLOUDFLARE_IMAGE_MODEL ? process.env.CLOUDFLARE_IMAGE_MODEL.trim() : '';
  const isAutoMode = !configuredModel || configuredModel.toUpperCase() === 'AUTO';

  let candidateModels = [];
  if (!isAutoMode) {
    candidateModels.push(configuredModel);
    // Add fallback models in case the configured model fails
    for (const fb of DEFAULT_FALLBACK_MODELS) {
      if (fb !== configuredModel) candidateModels.push(fb);
    }
  } else {
    const discovered = await discoverImageModels(accountId, apiToken);
    candidateModels = rankModels(discovered);
    // Ensure default fallbacks are present
    for (const fb of DEFAULT_FALLBACK_MODELS) {
      if (!candidateModels.includes(fb)) {
        candidateModels.push(fb);
      }
    }
  }

  const maxAttempts = parseInt(process.env.MAX_IMAGE_MODEL_ATTEMPTS, 10) || 3;
  const attemptsToMake = Math.min(maxAttempts, candidateModels.length);

  let lastError = null;

  for (let i = 0; i < attemptsToMake; i++) {
    const currentModel = candidateModels[i];
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${currentModel}`;

    const controller = new AbortController();
    const timeoutMs = parseInt(process.env.CLOUDFLARE_TIMEOUT_MS, 10) || 45000;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const payload = { prompt: prompt.trim() };
      if (options.num_steps && Number.isInteger(options.num_steps)) {
        payload.num_steps = options.num_steps;
      }
      if (options.width && options.height) {
        payload.width = options.width;
        payload.height = options.height;
      }

      const cfRes = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (cfRes.ok) {
        const result = await parseCloudflareResponse(cfRes, currentModel);
        // Clear any previous failure penalty
        modelFailureTimestamps.delete(currentModel);
        return {
          success: true,
          ...result
        };
      }

      // Record failure for circuit-breaker
      modelFailureTimestamps.set(currentModel, Date.now());

      const status = cfRes.status;
      let errorDetail = `Status ${status}`;
      try {
        const errJson = await cfRes.json();
        if (errJson.errors && errJson.errors[0]?.message) {
          errorDetail = errJson.errors[0].message;
        }
      } catch (e) {
        // Ignore json parse error on non-ok response
      }

      console.warn(`[CloudflareImageService] Attempt ${i + 1}/${attemptsToMake} failed for model ${currentModel}: ${sanitizeMessage(errorDetail)}`);

      lastError = new Error(`مدل ${currentModel} با خطای (${status}) مواجه شد.`);
      lastError.statusCode = status >= 500 ? 502 : status;
    } catch (reqErr) {
      clearTimeout(timeoutId);
      modelFailureTimestamps.set(currentModel, Date.now());

      const isTimeout = reqErr.name === 'AbortError' || reqErr.code === 'ETIMEDOUT';
      const cleanErrMsg = isTimeout ? 'درخواست به اتمام زمان مجاز رسید (Timeout)' : sanitizeMessage(reqErr.message);
      console.warn(`[CloudflareImageService] Model ${currentModel} network error: ${cleanErrMsg}`);

      lastError = new Error(cleanErrMsg);
      lastError.statusCode = isTimeout ? 504 : 503;
    }
  }

  // All attempts exhausted
  console.error('[CloudflareImageService] All model generation attempts exhausted.');
  const finalError = new Error('سرویس تولید تصویر در حال حاضر در دسترس نیست. لطفاً دقایقی دیگر مجدداً امتحان نمایید.');
  finalError.statusCode = lastError?.statusCode || 503;
  throw finalError;
}

module.exports = {
  generateImage,
  discoverImageModels,
  rankModels,
  sanitizeMessage,
  DEFAULT_FALLBACK_MODELS
};
