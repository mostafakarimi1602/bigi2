/**
 * Centralized CORS Policy Middleware for Cloudflare Worker
 *
 * - Replaces unconditional wildcard (`Access-Control-Allow-Origin: *`).
 * - Reads allowed origins from `env.ALLOWED_ORIGINS` (comma-separated explicit origins).
 * - Explicitly ignores `*` in configuration so wildcard cannot be enabled by mistake.
 * - Native mobile clients (Android) omit the `Origin` header and remain unaffected.
 * - Browser cross-origin requests are allowed ONLY when `Origin` matches an explicit entry.
 * - Note: CORS is a browser cross-origin safeguard, NOT an authentication mechanism.
 */

const ALLOWED_METHODS = 'GET, POST, PUT, DELETE, OPTIONS';
const ALLOWED_HEADERS = 'Content-Type, Authorization, X-Requested-With, X-Admin-Key, Idempotency-Key';
const MAX_AGE_SECONDS = '86400';

/**
 * Parse explicit allowed origins from environment config.
 * Never returns `*`.
 */
export function getAllowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS : '';
  if (!raw.trim()) return new Set();

  const origins = new Set();
  for (const part of raw.split(',')) {
    const candidate = part.trim();
    if (!candidate || candidate === '*') continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries silently
    }
  }
  return origins;
}

/**
 * Resolve CORS decision and headers for the incoming request.
 */
export function resolveCors(request, env) {
  const originHeader = request.headers.get('Origin');
  if (!originHeader || !originHeader.trim()) {
    // Non-browser / native Android client (no Origin header)
    return {
      isBrowserCrossOrigin: false,
      allowed: true,
      headers: {}
    };
  }

  let normalizedOrigin = null;
  try {
    const parsed = new URL(originHeader.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      normalizedOrigin = parsed.origin;
    }
  } catch {
    normalizedOrigin = null;
  }

  const allowedOrigins = getAllowedOrigins(env);
  if (normalizedOrigin && allowedOrigins.has(normalizedOrigin)) {
    return {
      isBrowserCrossOrigin: true,
      allowed: true,
      headers: {
        'Access-Control-Allow-Origin': normalizedOrigin,
        'Access-Control-Allow-Methods': ALLOWED_METHODS,
        'Access-Control-Allow-Headers': ALLOWED_HEADERS,
        'Access-Control-Max-Age': MAX_AGE_SECONDS,
        'Vary': 'Origin'
      }
    };
  }

  return {
    isBrowserCrossOrigin: true,
    allowed: false,
    headers: {
      'Vary': 'Origin'
    }
  };
}

/**
 * Build preflight OPTIONS response enforcing the centralized origin policy.
 */
export function handleCorsPreflight(request, env) {
  const cors = resolveCors(request, env);
  if (!cors.allowed) {
    return new Response(JSON.stringify({
      success: false,
      code: 'CORS_ORIGIN_DENIED',
      error: 'مبدأ درخواست (Origin) مجاز نیست.'
    }), {
      status: 403,
      headers: {
        'Content-Type': 'application/json',
        ...cors.headers
      }
    });
  }

  return new Response(null, {
    status: 204,
    headers: cors.headers
  });
}

/**
 * Strip any legacy wildcard CORS header and apply the centralized policy to a response.
 */
export function applyCorsHeaders(response, request, env) {
  const cors = resolveCors(request, env);
  response.headers.delete('Access-Control-Allow-Origin');
  response.headers.delete('Access-Control-Allow-Methods');
  response.headers.delete('Access-Control-Allow-Headers');
  response.headers.delete('Access-Control-Max-Age');

  for (const [k, v] of Object.entries(cors.headers)) {
    if (k.toLowerCase() === 'vary') {
      const existingVary = response.headers.get('Vary');
      if (!existingVary) {
        response.headers.set('Vary', v);
      } else if (!existingVary.split(',').map((s) => s.trim().toLowerCase()).includes('origin')) {
        response.headers.set('Vary', `${existingVary}, Origin`);
      }
    } else {
      response.headers.set(k, v);
    }
  }
  return response;
}
