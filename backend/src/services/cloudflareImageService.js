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
  '@cf/stabilityai/stable-diffusion-xl-base-1.0'
];

// Permanent ranking priority (highest to lowest)
// 1. flux-1-schnell
// 2. stable-diffusion-xl-lightning
// 3. stable-diffusion-xl-base-1.0
const MODEL_PRIORITY_SCORES = {
  '@cf/black-forest-labs/flux-1-schnell': 100,
  '@cf/bytedance/stable-diffusion-xl-lightning': 90,
  '@cf/stabilityai/stable-diffusion-xl-base-1.0': 80
};

// In-memory cache for discovered models and error cooldowns
let cachedDiscoveredModels = null;
let lastDiscoveryTimestamp = 0;
const DISCOVERY_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MODEL_FAILURE_COOLDOWN_MS = 60 * 1000; // 60 seconds
const modelFailureTimestamps = new Map(); // modelId -> timestamp

// Benchmark Constants & 24-Hour Cache
const BENCHMARK_TEST_PROMPT = 'A futuristic cyberpunk city at night, cinematic lighting, ultra realistic, detailed architecture, 8k quality';
const BENCHMARK_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
let cachedBenchmarkResult = null;
let lastBenchmarkTimestamp = 0;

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
            const taskName = (m.task?.name || '').toLowerCase();
            const taskId = (m.task?.id || '').toLowerCase();
            const name = (m.name || '').toLowerCase();
            const id = (m.id || '').toLowerCase();
            return taskName.includes('text-to-image') ||
                   taskId.includes('text-to-image') ||
                   name.includes('flux') ||
                   name.includes('diffusion') ||
                   id.includes('flux') ||
                   id.includes('diffusion');
          })
          .map(m => {
            // Prefer name if it starts with @cf/, else id if it starts with @cf/
            if (typeof m.name === 'string' && m.name.startsWith('@cf/')) return m.name;
            if (typeof m.id === 'string' && m.id.startsWith('@cf/')) return m.id;
            return null;
          })
          .filter(Boolean)
          .filter(modelId => {
            // Must strictly start with @cf/ and must not be models known to have 'No route for that URI'
            return modelId.startsWith('@cf/') &&
                   !modelId.includes('stable-diffusion-v1-5') &&
                   !modelId.includes('runwayml');
          });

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
 * Calculates model performance and quality score
 * Formula: score = success_score + speed_score + quality_score
 */
function calculateModelScore({ success, response_time_ms = 0, image_size_kb = 0 }) {
  if (!success) return 0;

  // 1. Success baseline score
  const success_score = 100;

  // 2. Speed score (up to 50 pts, faster response = higher score)
  let speed_score = 50 - Math.round(response_time_ms / 200);
  if (speed_score > 50) speed_score = 50;
  if (speed_score < 5) speed_score = 5;

  // 3. Quality score (up to 30 pts based on image file size)
  let quality_score = 10;
  if (image_size_kb >= 200 && image_size_kb <= 3500) {
    quality_score = 30; // Optimal detail and resolution
  } else if (image_size_kb > 50) {
    quality_score = 20;
  }

  return success_score + speed_score + quality_score;
}

/**
 * Sorts candidate models by prioritizing healthy models over recently failed ones
 */
function applyFailureCooldown(modelsList) {
  const now = Date.now();
  return [...modelsList].sort((a, b) => {
    const aFailed = modelFailureTimestamps.get(a);
    const bFailed = modelFailureTimestamps.get(b);
    const aInCooldown = aFailed && (now - aFailed < MODEL_FAILURE_COOLDOWN_MS);
    const bInCooldown = bFailed && (now - bFailed < MODEL_FAILURE_COOLDOWN_MS);
    if (aInCooldown && !bInCooldown) return 1;
    if (!aInCooldown && bInCooldown) return -1;
    return 0;
  });
}

/**
 * Runs a real image generation benchmark across Cloudflare Workers AI models.
 * Results are cached for 24 hours. Normal image requests use this cache.
 */
async function runBenchmark({ accountId, apiToken, forceRefresh = false, prompt = BENCHMARK_TEST_PROMPT } = {}) {
  const creds = (accountId && apiToken) ? { accountId, apiToken } : getCredentials();
  const accId = creds.accountId.trim();
  const token = creds.apiToken.trim();

  const now = Date.now();
  if (!forceRefresh && cachedBenchmarkResult && (now - lastBenchmarkTimestamp < BENCHMARK_CACHE_TTL_MS)) {
    return { ...cachedBenchmarkResult, from_cache: true };
  }

  // 1. Discover models from Cloudflare AI Search
  let discovered = [];
  try {
    discovered = await discoverImageModels(accId, token);
  } catch (err) {
    console.warn('[CloudflareImageService] Discovery warning during benchmark:', sanitizeMessage(err.message));
  }

  const candidateList = [...new Set([
    ...(Array.isArray(discovered) && discovered.length > 0 ? discovered : []),
    ...DEFAULT_FALLBACK_MODELS
  ])];

  const benchmarkResults = [];

  // 2. Test each model with real image generation
  for (const modelId of candidateList) {
    const startTime = Date.now();
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accId)}/ai/run/${modelId}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    try {
      const cfRes = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ prompt }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);
      const responseTimeMs = Date.now() - startTime;

      if (cfRes.status === 401) {
        const authErr = new Error('توکن Cloudflare نامعتبر یا منقضی شده است (Unauthorized).');
        authErr.statusCode = 401;
        throw authErr;
      }
      if (cfRes.status === 403) {
        const permErr = new Error('توکن Cloudflare دسترسی لازم به Workers AI را ندارد (Forbidden).');
        permErr.statusCode = 403;
        throw permErr;
      }

      if (cfRes.ok) {
        const parsed = await parseCloudflareResponse(cfRes, modelId);
        const imageBytes = Buffer.byteLength(parsed.image_base64 || '', 'base64');
        const imageSizeKb = Math.round((imageBytes / 1024) * 10) / 10;
        const score = calculateModelScore({
          success: true,
          response_time_ms: responseTimeMs,
          image_size_kb: imageSizeKb
        });

        benchmarkResults.push({
          model: modelId,
          model_id: modelId,
          success: true,
          response_time_ms: responseTimeMs,
          output_format: parsed.mime_type || 'image/png',
          image_size_kb: imageSizeKb,
          score
        });
      } else {
        let errorDetail = `Status ${cfRes.status}`;
        try {
          const errData = await cfRes.json();
          if (errData && errData.errors && errData.errors[0]?.message) {
            errorDetail = errData.errors[0].message;
          }
        } catch (_) {}

        benchmarkResults.push({
          model: modelId,
          model_id: modelId,
          success: false,
          response_time_ms: responseTimeMs,
          output_format: null,
          image_size_kb: 0,
          error: sanitizeMessage(errorDetail),
          error_message: sanitizeMessage(errorDetail),
          score: 0
        });
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.statusCode === 401 || err.statusCode === 403) {
        throw err;
      }

      const responseTimeMs = Date.now() - startTime;
      const isTimeout = err.name === 'AbortError' || err.code === 'ETIMEDOUT';
      const cleanErrMsg = isTimeout ? 'درخواست به اتمام زمان مجاز رسید (Timeout)' : sanitizeMessage(err.message);

      benchmarkResults.push({
        model: modelId,
        model_id: modelId,
        success: false,
        response_time_ms: responseTimeMs,
        output_format: null,
        image_size_kb: 0,
        error: cleanErrMsg,
        error_message: cleanErrMsg,
        score: 0
      });
    }
  }

  // 3. Ranking calculation: Sort successful models by score, remove/deprioritize failed models
  const successfulModels = benchmarkResults.filter(r => r.success);
  successfulModels.sort((a, b) => b.score - a.score);

  const failedModels = benchmarkResults.filter(r => !r.success);
  const rankedResults = [...successfulModels, ...failedModels];

  const activeRankedModelIds = successfulModels.map(r => r.model);
  const bestModel = activeRankedModelIds[0] || DEFAULT_FALLBACK_MODELS[0];

  const benchmarkPayload = {
    prompt,
    timestamp: Date.now(),
    cached_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + BENCHMARK_CACHE_TTL_MS).toISOString(),
    cache_ttl_hours: 24,
    from_cache: false,
    total_tested: benchmarkResults.length,
    successful_count: successfulModels.length,
    failed_count: failedModels.length,
    best_model: bestModel,
    auto_selected_model: bestModel,
    active_models: activeRankedModelIds,
    ranking: activeRankedModelIds.length > 0 ? activeRankedModelIds : DEFAULT_FALLBACK_MODELS,
    models: successfulModels
  };

  cachedBenchmarkResult = benchmarkPayload;
  lastBenchmarkTimestamp = Date.now();

  return benchmarkPayload;
}

function getBenchmarkCache() {
  return cachedBenchmarkResult;
}

function setBenchmarkCache(cacheData) {
  cachedBenchmarkResult = cacheData;
  lastBenchmarkTimestamp = Date.now();
}

function clearBenchmarkCache() {
  cachedBenchmarkResult = null;
  lastBenchmarkTimestamp = 0;
  modelFailureTimestamps.clear();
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
    // 1. Check Benchmark result from 24h cache
    let benchmarkRanked = [];
    const now = Date.now();
    if (cachedBenchmarkResult && (now - lastBenchmarkTimestamp < BENCHMARK_CACHE_TTL_MS)) {
      benchmarkRanked = (cachedBenchmarkResult.ranking || []).filter(Boolean);
    }

    if (benchmarkRanked.length > 0) {
      // 2. Select best active model & subsequent ranked models from real benchmark (overrides permanent ranking)
      candidateModels = [...benchmarkRanked];
    } else {
      // Permanent ranking priority when no benchmark cache yet:
      // 1. flux-1-schnell
      // 2. stable-diffusion-xl-lightning
      // 3. stable-diffusion-xl-base-1.0
      candidateModels = [...DEFAULT_FALLBACK_MODELS];
    }

    // 4. Ensure permanent fallback chain is guaranteed: flux -> lightning -> sdxl base
    for (const fb of DEFAULT_FALLBACK_MODELS) {
      if (!candidateModels.includes(fb)) {
        candidateModels.push(fb);
      }
    }
  }

  // 3. Apply failure cooldown so if top model fails, next in ranking is tried
  candidateModels = applyFailureCooldown(candidateModels);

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
  DEFAULT_FALLBACK_MODELS,
  BENCHMARK_TEST_PROMPT,
  BENCHMARK_CACHE_TTL_MS,
  calculateModelScore,
  runBenchmark,
  getBenchmarkCache,
  setBenchmarkCache,
  clearBenchmarkCache,
  applyFailureCooldown
};
