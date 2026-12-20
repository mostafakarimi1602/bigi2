/**
 * Distributed Rate Limiting Middleware for Cloudflare Worker & D1
 *
 * Implements an atomic fixed-window rate limiter directly in D1:
 * - Coordinated and consistent across Cloudflare Worker edge instances
 * - Supports explicit fail-closed policy (`{ failClosed: true }`) for sensitive auth routes
 *   so storage outages return HTTP 503 instead of pretending the check passed
 * - Keeps an explicit documented fail-open policy for non-auth authenticated routes
 */

function createRateLimitUnavailableError() {
  const err = new Error('سرویس محدودسازی درخواست‌ها موقتاً در دسترس نیست. لطفاً کمی بعد تلاش کنید.');
  err.statusCode = 503;
  err.code = 'RATE_LIMIT_UNAVAILABLE';
  return err;
}

/**
 * Check and increment a rate-limit bucket.
 *
 * @param {object} db - D1 binding
 * @param {string} key - Privacy-preserving rate limit key
 * @param {number} limit - Max requests per window
 * @param {number} windowMs - Window size in milliseconds
 * @param {object} [options]
 * @param {boolean} [options.failClosed=false] - When true, throws 503 RATE_LIMIT_UNAVAILABLE on missing DB or storage failure
 * @returns {Promise<boolean>} true if allowed, false if rate-limit exceeded
 */
export async function checkRateLimit(db, key, limit = 30, windowMs = 60000, options = {}) {
  const failClosed = Boolean(options?.failClosed);

  if (!db) {
    if (failClosed) {
      console.error('Database binding missing for fail-closed rate limiter.');
      throw createRateLimitUnavailableError();
    }
    console.warn('Database binding missing for non-auth rate limiter; failing open per explicit policy.');
    return true;
  }

  const now = Date.now();
  const windowStart = now - (now % windowMs);

  try {
    const result = await db.prepare(
      `INSERT INTO rate_limits (rate_key, request_count, window_start_ms)
       VALUES (?, 1, ?)
       ON CONFLICT(rate_key) DO UPDATE SET
         request_count = CASE WHEN window_start_ms = excluded.window_start_ms THEN request_count + 1 ELSE 1 END,
         window_start_ms = excluded.window_start_ms
       RETURNING request_count`
    ).bind(key, windowStart).first();

    if (!result || typeof result.request_count !== 'number' || !Number.isFinite(result.request_count)) {
      if (failClosed) {
        console.error('Rate limiter returned invalid counter for key:', key);
        throw createRateLimitUnavailableError();
      }
      return true;
    }

    return result.request_count <= limit;
  } catch (err) {
    if (err?.code === 'RATE_LIMIT_UNAVAILABLE') {
      throw err;
    }
    console.error('Rate limiting database error:', err?.message || err);
    if (failClosed) {
      throw createRateLimitUnavailableError();
    }
    // Explicit policy for non-auth routes only: avoid cascading outage on transient D1 errors
    return true;
  }
}

/**
 * Helper to get client IP from Cloudflare request headers.
 * Relies strictly on Cloudflare's authenticated CF-Connecting-IP to prevent
 * attackers from bypassing rate limits using spoofed X-Forwarded-For headers.
 */
export function getClientIp(request) {
  return request.headers.get('CF-Connecting-IP') || '127.0.0.1';
}
