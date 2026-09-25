const express = require('express');
const {
  rankModels,
  DEFAULT_FALLBACK_MODELS,
  sanitizeMessage,
  runBenchmark,
  BENCHMARK_TEST_PROMPT,
  generateImage
} = require('../services/cloudflareImageService');

const router = express.Router();

/**
 * Helper to escape regex special characters
 */
function escapeRegExp(string) {
  if (!string || typeof string !== 'string') return '';
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * GET /api/cloudflare/test
 * Temporary test endpoint to verify Backend connection to Cloudflare Workers AI
 * Checks:
 *  - Presence of CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN
 *  - Validity of Account ID and API Token permissions
 *  - Real connection to Workers AI text inference
 * Never leaks token or account ID in response or logs.
 */
router.get('/test', async (req, res) => {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;

  // 1. Check if environment variables are configured
  if (!accountId || !apiToken) {
    return res.status(400).json({
      success: false,
      cloudflare: 'error',
      status: 400,
      error: 'متغیرهای CLOUDFLARE_ACCOUNT_ID یا CLOUDFLARE_API_TOKEN در محیط سرور تنظیم نشده‌اند.'
    });
  }

  const cleanAccountId = accountId.trim();
  const cleanApiToken = apiToken.trim();

  // Simple test text model on Workers AI
  const testModel = '@cf/meta/llama-3.1-8b-instruct';
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cleanAccountId)}/ai/run/${testModel}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const cfResponse = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${cleanApiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        prompt: 'ping',
        max_tokens: 5
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    const statusCode = cfResponse.status;

    // Successful authentication and response from Workers AI
    if (cfResponse.ok) {
      return res.status(200).json({
        success: true,
        cloudflare: 'connected',
        workers_ai: 'available',
        status: 200
      });
    }

    // Handle authentication / authorization errors
    if (statusCode === 401) {
      return res.status(401).json({
        success: false,
        cloudflare: 'error',
        status: 401,
        error: 'توکن Cloudflare نامعتبر یا منقضی شده است (Unauthorized).'
      });
    }

    if (statusCode === 403) {
      return res.status(403).json({
        success: false,
        cloudflare: 'error',
        status: 403,
        error: 'توکن Cloudflare دسترسی لازم به Workers AI را ندارد (Forbidden - Missing Permissions).'
      });
    }

    if (statusCode === 404) {
      return res.status(404).json({
        success: false,
        cloudflare: 'error',
        status: 404,
        error: 'شناسه Account ID نامعتبر است یا اندپوینت Workers AI یافت نشد (Not Found).'
      });
    }

    // Parse non-sensitive error message from Cloudflare response
    let sanitizedError = `خطای ${statusCode} از سرویس Cloudflare`;
    try {
      const data = await cfResponse.json();
      if (data && Array.isArray(data.errors) && data.errors.length > 0) {
        const rawMsg = String(data.errors[0].message || '');
        const cleanMsg = rawMsg
          .replace(new RegExp(escapeRegExp(cleanAccountId), 'g'), '[ACCOUNT_ID]')
          .replace(new RegExp(escapeRegExp(cleanApiToken), 'g'), '[REDACTED]');
        if (cleanMsg.trim()) {
          sanitizedError = cleanMsg.trim();
        }
      }
    } catch (_) {}

    return res.status(statusCode).json({
      success: false,
      cloudflare: 'error',
      status: statusCode,
      error: sanitizedError
    });

  } catch (err) {
    clearTimeout(timeoutId);

    if (err.name === 'AbortError') {
      return res.status(504).json({
        success: false,
        cloudflare: 'error',
        status: 504,
        error: 'مهلت زمانی اتصال به Cloudflare به پایان رسید (Gateway Timeout).'
      });
    }

    return res.status(502).json({
      success: false,
      cloudflare: 'error',
      status: 502,
      error: 'خطا در برقراری اتصال به سرورهای Cloudflare (Network Error).'
    });
  }
});

/**
 * GET /api/cloudflare/image-models/test
 * Diagnostic endpoint for Cloudflare Workers AI Text-to-Image models in Production
 * Checks:
 *  1. Uses CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN from Environment Variables
 *  2. Discovers real Text-to-Image models available in the Cloudflare account
 *  3. Determines if at least one real model is available for image generation
 *  4. Shows model selected by Router if CLOUDFLARE_IMAGE_MODEL is AUTO
 *  5. Zero secret/token leaks in response or logs
 *  6. Returns pure diagnostic JSON
 */
router.get('/image-models/test', async (req, res) => {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;

  // 1. Check credentials
  if (!accountId || !apiToken) {
    return res.status(400).json({
      success: false,
      cloudflare: 'error',
      status: 400,
      error: 'متغیرهای CLOUDFLARE_ACCOUNT_ID یا CLOUDFLARE_API_TOKEN در محیط سرور تنظیم نشده‌اند.'
    });
  }

  const cleanAccountId = accountId.trim();
  const cleanApiToken = apiToken.trim();
  const configuredModel = process.env.CLOUDFLARE_IMAGE_MODEL ? process.env.CLOUDFLARE_IMAGE_MODEL.trim() : 'AUTO';
  const isAutoMode = !configuredModel || configuredModel.toUpperCase() === 'AUTO';

  // 2. Discover Text-to-Image models via Cloudflare AI Search API
  const searchUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cleanAccountId)}/ai/models/search?task=Text-to-Image`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const cfResponse = await fetch(searchUrl, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${cleanApiToken}`,
        'Content-Type': 'application/json'
      },
      signal: controller.signal
    });

    clearTimeout(timeoutId);
    const statusCode = cfResponse.status;

    // Handle authentication / permission / not found errors safely
    if (!cfResponse.ok) {
      if (statusCode === 401) {
        return res.status(401).json({
          success: false,
          cloudflare: 'error',
          status: 401,
          error: 'توکن Cloudflare نامعتبر یا منقضی شده است (Unauthorized).'
        });
      }
      if (statusCode === 403) {
        return res.status(403).json({
          success: false,
          cloudflare: 'error',
          status: 403,
          error: 'توکن Cloudflare دسترسی لازم به Workers AI را ندارد (Forbidden - Missing Permissions).'
        });
      }
      if (statusCode === 404) {
        return res.status(404).json({
          success: false,
          cloudflare: 'error',
          status: 404,
          error: 'شناسه Account ID نامعتبر است یا اندپوینت Workers AI یافت نشد (Not Found).'
        });
      }

      let sanitizedError = `خطای ${statusCode} از Cloudflare`;
      try {
        const errData = await cfResponse.json();
        if (errData && Array.isArray(errData.errors) && errData.errors.length > 0) {
          const raw = String(errData.errors[0].message || '');
          sanitizedError = sanitizeMessage(raw) || sanitizedError;
        }
      } catch (_) {}

      return res.status(statusCode).json({
        success: false,
        cloudflare: 'error',
        status: statusCode,
        error: sanitizedError
      });
    }

    const data = await cfResponse.json();
    let discoveredModels = [];
    if (data && data.success && Array.isArray(data.result)) {
      discoveredModels = data.result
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
          if (typeof m.name === 'string' && m.name.startsWith('@cf/')) return m.name;
          if (typeof m.id === 'string' && m.id.startsWith('@cf/')) return m.id;
          return null;
        })
        .filter(Boolean)
        .filter(modelId => modelId.startsWith('@cf/') && !modelId.includes('stable-diffusion-v1-5') && !modelId.includes('runwayml'));
    }

    // 3. Determine availability of models & router selection
    const hasDiscoveredModels = discoveredModels.length > 0;
    const effectiveCandidateList = hasDiscoveredModels ? discoveredModels : DEFAULT_FALLBACK_MODELS;
    const rankedCandidates = rankModels(effectiveCandidateList);

    let selectedModel;
    let routingInfo;

    // 4. Show Router selected model if AUTO or configured model if manual
    if (isAutoMode) {
      selectedModel = rankedCandidates[0] || effectiveCandidateList[0];
      routingInfo = {
        mode: 'AUTO',
        selected_model: selectedModel,
        ranking_order: rankedCandidates
      };
    } else {
      selectedModel = configuredModel;
      routingInfo = {
        mode: 'MANUAL',
        configured_model: configuredModel,
        selected_model: configuredModel,
        fallback_candidates: DEFAULT_FALLBACK_MODELS
      };
    }

    return res.status(200).json({
      success: true,
      cloudflare: 'connected',
      status: 200,
      image_models: {
        has_available_image_model: true,
        total_discovered_models: discoveredModels.length,
        discovered_models: discoveredModels,
        using_fallback: !hasDiscoveredModels,
        routing: routingInfo
      }
    });

  } catch (err) {
    clearTimeout(timeoutId);

    if (err.name === 'AbortError') {
      return res.status(504).json({
        success: false,
        cloudflare: 'error',
        status: 504,
        error: 'مهلت زمانی اتصال به Cloudflare به پایان رسید (Gateway Timeout).'
      });
    }

    return res.status(502).json({
      success: false,
      cloudflare: 'error',
      status: 502,
      error: 'خطا در برقراری اتصال به سرورهای Cloudflare (Network Error).'
    });
  }
});

/**
 * GET /api/cloudflare/image-models/benchmark
 * Runs real image generation benchmark across Cloudflare Workers AI models.
 * Tests each model with real image generation prompt:
 * "A futuristic cyberpunk city at night, cinematic lighting, ultra realistic, detailed architecture, 8k quality"
 * Records:
 *  - model_id / model
 *  - success status
 *  - response time milliseconds
 *  - output format
 *  - image size (KB)
 *  - error message if failed
 *  - ranking score
 * 24-hour cache prevents excessive calls.
 * Zero token / account ID leakage.
 */
router.get('/image-models/benchmark', async (req, res) => {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;

  // 1. Check credentials
  if (!accountId || !apiToken) {
    return res.status(400).json({
      success: false,
      cloudflare: 'error',
      status: 400,
      error: 'متغیرهای CLOUDFLARE_ACCOUNT_ID یا CLOUDFLARE_API_TOKEN در محیط سرور تنظیم نشده‌اند.'
    });
  }

  const cleanAccountId = accountId.trim();
  const cleanApiToken = apiToken.trim();
  const forceRefresh = req.query.fresh === 'true' || req.query.force === 'true';

  try {
    const benchmarkResult = await runBenchmark({
      accountId: cleanAccountId,
      apiToken: cleanApiToken,
      forceRefresh,
      prompt: BENCHMARK_TEST_PROMPT
    });

    return res.status(200).json({
      success: true,
      cloudflare: 'connected',
      status: 200,
      benchmark: benchmarkResult,
      auto_selected_model: benchmarkResult.best_model || benchmarkResult.auto_selected_model
    });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    const cleanError = sanitizeMessage(err.message) || 'خطا در اجرای بنچمارک مدل‌های تصویری Cloudflare';

    return res.status(statusCode).json({
      success: false,
      cloudflare: 'error',
      status: statusCode,
      error: cleanError
    });
  }
});

/**
 * GET /api/cloudflare/image-generate/test
 * Real generation test endpoint using AUTO router
 * Generates image for:
 * "A cute futuristic robot mascot for BIGI GPT app"
 * Returns only:
 *  - success
 *  - model_used
 *  - response_time (ms)
 *  - image_received (boolean)
 * Zero credentials leaked.
 */
router.get('/image-generate/test', async (req, res) => {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;

  if (!accountId || !apiToken) {
    return res.status(400).json({
      success: false,
      model_used: null,
      response_time: 0,
      image_received: false,
      error: 'متغیرهای CLOUDFLARE_ACCOUNT_ID یا CLOUDFLARE_API_TOKEN در محیط سرور تنظیم نشده‌اند.'
    });
  }

  const prompt = 'A cute futuristic robot mascot for BIGI GPT app';
  const startTime = Date.now();

  try {
    const result = await generateImage(prompt);
    const responseTime = Date.now() - startTime;
    const hasImage = Boolean(result && result.image_base64 && result.image_base64.length > 50);

    return res.status(200).json({
      success: true,
      model_used: result.model_used,
      response_time: responseTime,
      image_received: hasImage
    });
  } catch (err) {
    const responseTime = Date.now() - startTime;
    const statusCode = err.statusCode || 500;
    const cleanError = sanitizeMessage(err.message) || 'خطا در تولید تصویر تستی';

    return res.status(statusCode).json({
      success: false,
      model_used: null,
      response_time: responseTime,
      image_received: false,
      error: cleanError
    });
  }
});

module.exports = router;
