const express = require('express');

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

module.exports = router;
