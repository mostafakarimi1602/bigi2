/**
 * BIGI GPT Cloudflare Worker Entry Point
 * Audited for Phase 3 & hardened in Phase 6B-1:
 * - Zero public test backdoors, Admin Key gating
 * - Centralized configurable CORS policy (no unconditional wildcard)
 * - Request correlation ID (`X-Request-Id`)
 * - Safe public HTTP 500 responses (no raw error messages in staging or production)
 */

import { handleAuthRoutes } from './routes/auth.js';
import { handleChatRoutes } from './routes/chat.js';
import { handleImagesRoutes } from './routes/images.js';
import { handleConversationsRoutes } from './routes/conversations.js';
import { handleSubscriptionRoutes } from './routes/subscription.js';
import { runScheduledCleanup } from './services/cleanup.js';
import { isValidSecret, timingSafeEqual } from './services/auth.js';
import { applyCorsHeaders, handleCorsPreflight } from './middleware/cors.js';

function resolveRequestId(request) {
  const raw = request.headers.get('CF-Ray') || request.headers.get('X-Request-Id') || '';
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64);
  if (cleaned) return cleaned;
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}`;
}

function finalizeResponse(response, request, env, requestId) {
  response.headers.set('X-Request-Id', requestId);
  return applyCorsHeaders(response, request, env);
}

export default {
  /**
   * Main HTTP Request Router
   */
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const method = request.method;
    const requestId = resolveRequestId(request);

    // Centralized CORS preflight handling
    if (method === 'OPTIONS') {
      const preflight = handleCorsPreflight(request, env);
      preflight.headers.set('X-Request-Id', requestId);
      return preflight;
    }

    try {
      // 1. Health check endpoint (1:1 compatible with Android HealthResponse)
      if (url.pathname === '/api/health' || url.pathname === '/health' || url.pathname === '/') {
        let dbOk = false;
        if (env?.DB) {
          try {
            const dbCheck = await env.DB.prepare('SELECT 1 as alive').first();
            dbOk = dbCheck?.alive === 1;
          } catch {
            dbOk = false;
          }
        }

        const environment = typeof env?.ENVIRONMENT === 'string' && env.ENVIRONMENT.trim()
          ? env.ENVIRONMENT.trim()
          : 'staging';
        const groqConfigured = isValidSecret(env?.GROQ_API_KEY);
        const aiConfigured = Boolean(env?.AI);
        const r2Configured = Boolean(env?.IMAGES_BUCKET);

        return finalizeResponse(new Response(JSON.stringify({
          status: 'ok',
          app: 'BIGI GPT Cloudflare Worker Backend',
          version: '1.0.0',
          environment,
          database: {
            connected: dbOk,
            type: 'Cloudflare D1'
          },
          storage: {
            connected: r2Configured,
            type: r2Configured ? 'Cloudflare R2' : 'disabled'
          },
          ai: {
            configured: aiConfigured,
            groqConfigured
          },
          groqConfigured,
          aiConfigured,
          r2Configured,
          dbConfigured: dbOk,
          timestamp: new Date().toISOString()
        }, null, 2), {
          headers: { 'Content-Type': 'application/json' }
        }), request, env, requestId);
      }

      // 2. Auth Routes (/api/auth/*)
      const authRes = await handleAuthRoutes(request, env, url);
      if (authRes) return finalizeResponse(authRes, request, env, requestId);

      // 3. Chat Routes (/api/chat*)
      const chatRes = await handleChatRoutes(request, env, url);
      if (chatRes) return finalizeResponse(chatRes, request, env, requestId);

      // 4. Images Routes (/api/images/*)
      const imagesRes = await handleImagesRoutes(request, env, url);
      if (imagesRes) return finalizeResponse(imagesRes, request, env, requestId);

      // 5. Conversations Routes (/api/conversations/*, /api/chats/*)
      const convsRes = await handleConversationsRoutes(request, env, url);
      if (convsRes) return finalizeResponse(convsRes, request, env, requestId);

      // 6. Subscription & Campaign Routes (/api/subscription/*, /api/campaign)
      const subRes = await handleSubscriptionRoutes(request, env, url);
      if (subRes) return finalizeResponse(subRes, request, env, requestId);

      // 7. Protected Admin manual trigger for Cron cleanup (Secured via X-Admin-Key)
      if (url.pathname === '/api/admin/run-cleanup' && method === 'POST') {
        if (!isValidSecret(env?.ADMIN_SECRET)) {
          return finalizeResponse(new Response(JSON.stringify({
            success: false,
            error: 'پیکربندی کلید مدیریت سرور ناقص یا نامعتبر است.'
          }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          }), request, env, requestId);
        }

        const adminKeyHeader = request.headers.get('X-Admin-Key');
        const expectedKey = env.ADMIN_SECRET.trim();

        if (!adminKeyHeader || !timingSafeEqual(adminKeyHeader, expectedKey)) {
          return finalizeResponse(new Response(JSON.stringify({ success: false, error: 'دسترسی غیرمجاز.' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' }
          }), request, env, requestId);
        }

        const cleanupReport = await runScheduledCleanup(env);
        return finalizeResponse(new Response(JSON.stringify({
          success: true,
          report: cleanupReport
        }), {
          headers: { 'Content-Type': 'application/json' }
        }), request, env, requestId);
      }

      // Fallback 404 for unmapped routes
      return finalizeResponse(new Response(JSON.stringify({
        success: false,
        error: `مسیر درخواستی ${url.pathname} در سرور BIGI GPT یافت نشد.`
      }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      }), request, env, requestId);

    } catch (error) {
      // Detailed diagnostic logging stays strictly server-side
      console.error('Unhandled worker error:', JSON.stringify({
        requestId,
        method,
        path: url.pathname,
        errorName: error?.name || 'Error',
        message: error?.message || String(error),
        stack: error?.stack || null
      }));

      const rawStatus = typeof error?.statusCode === 'number' && error.statusCode >= 400 && error.statusCode <= 599
        ? error.statusCode
        : 500;
      const isTemporaryUnavailable = rawStatus === 503;

      return finalizeResponse(new Response(JSON.stringify({
        success: false,
        code: isTemporaryUnavailable ? (error?.code || 'SERVICE_UNAVAILABLE') : 'INTERNAL_SERVER_ERROR',
        error: isTemporaryUnavailable
          ? 'سرویس موقتاً با خطا مواجه شد. لطفاً لحظاتی دیگر تلاش کنید.'
          : 'یک خطای داخلی در سرور رخ داده است.',
        requestId
      }), {
        status: isTemporaryUnavailable ? 503 : 500,
        headers: { 'Content-Type': 'application/json' }
      }), request, env, requestId);
    }
  },

  /**
   * Cloudflare Cron Trigger (Runs hourly)
   */
  async scheduled(event, env, ctx) {
    console.log(`[Scheduled Cron] Starting hourly cleanup at ${new Date().toISOString()}`);
    ctx.waitUntil(
      runScheduledCleanup(env)
        .then(res => console.log('[Scheduled Cron] Cleanup completed:', JSON.stringify(res)))
        .catch(err => console.error('[Scheduled Cron] Cleanup failed:', err))
    );
  }
};
