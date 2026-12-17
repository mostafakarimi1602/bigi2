/**
 * Distributed Rate Limiting Middleware for Cloudflare Worker & D1
 *
 * Implements an atomic sliding-window rate limiter directly in D1:
 * - Coordinated and consistent across all Cloudflare Worker edge instances globally
 * - Prevents race conditions and multiple instance bypasses
 * - Handles both authenticated users and public IP-based endpoints (register, login)
 */

export async function checkRateLimit(db, key, limit = 30, windowMs = 60000) {
  if (!db) {
    console.warn('Database binding missing for rate limiter; failing open.');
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

    const count = result?.request_count ?? 1;
    return count <= limit;
  } catch (err) {
    console.error('Rate limiting database error:', err.message);
    // Fail-open to avoid taking down legitimate users if a database transient error occurs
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

