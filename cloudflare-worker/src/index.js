/**
 * BIGI GPT Cloudflare Worker Entry Point
 * Audited for Phase 3: Zero Public Test Backdoors, Admin Key Gating, Production Security
 */

import { handleAuthRoutes } from './routes/auth.js';
import { handleChatRoutes } from './routes/chat.js';
import { handleImagesRoutes } from './routes/images.js';
import { handleConversationsRoutes } from './routes/conversations.js';
import { handleSubscriptionRoutes } from './routes/subscription.js';
import { runScheduledCleanup } from './services/cleanup.js';
import { isValidSecret, timingSafeEqual } from './services/auth.js';

export default {
  /**
   * Main HTTP Request Router
   */
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const method = request.method;

    // CORS preflight handling
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Admin-Key, Idempotency-Key',
    };

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    try {
      // 1. Health check endpoint (1:1 compatible with Android HealthResponse)
      if (url.pathname === '/api/health' || url.pathname === '/health' || url.pathname === '/') {
        let dbOk = false;
        if (env?.DB) {
          try {
            const dbCheck = await env.DB.prepare('SELECT 1 as alive').first();
            dbOk = dbCheck?.alive === 1;
          } catch (e) {
            dbOk = false;
          }
        }

        const environment = typeof env?.ENVIRONMENT === 'string' && env.ENVIRONMENT.trim()
          ? env.ENVIRONMENT.trim()
          : 'staging';
        const groqConfigured = isValidSecret(env?.GROQ_API_KEY);
        const aiConfigured = Boolean(env?.AI);
        const r2Configured = Boolean(env?.IMAGES_BUCKET);

        return new Response(JSON.stringify({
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
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      // 2. Auth Routes (/api/auth/*)
      const authRes = await handleAuthRoutes(request, env, url);
      if (authRes) return addCors(authRes, corsHeaders);

      // 3. Chat Routes (/api/chat*)
      const chatRes = await handleChatRoutes(request, env, url);
      if (chatRes) return addCors(chatRes, corsHeaders);

      // 4. Images Routes (/api/images/*)
      const imagesRes = await handleImagesRoutes(request, env, url);
      if (imagesRes) return addCors(imagesRes, corsHeaders);

      // 5. Conversations Routes (/api/conversations/*, /api/chats/*)
      const convsRes = await handleConversationsRoutes(request, env, url);
      if (convsRes) return addCors(convsRes, corsHeaders);

      // 6. Subscription & Campaign Routes (/api/subscription/*, /api/campaign)
      const subRes = await handleSubscriptionRoutes(request, env, url);
      if (subRes) return addCors(subRes, corsHeaders);

      // 7. Protected Admin manual trigger for Cron cleanup (Secured via X-Admin-Key)
      if (url.pathname === '/api/admin/run-cleanup' && method === 'POST') {
        if (!isValidSecret(env?.ADMIN_SECRET)) {
          return new Response(JSON.stringify({
            success: false,
            error: 'پیکربندی کلید مدیریت سرور ناقص یا نامعتبر است.'
          }), {
            status: 503,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        const adminKeyHeader = request.headers.get('X-Admin-Key');
        const expectedKey = env.ADMIN_SECRET.trim();

        if (!adminKeyHeader || !timingSafeEqual(adminKeyHeader, expectedKey)) {
          return new Response(JSON.stringify({ success: false, error: 'دسترسی غیرمجاز.' }), {
            status: 403,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        const cleanupReport = await runScheduledCleanup(env);
        return new Response(JSON.stringify({
          success: true,
          report: cleanupReport
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      // Fallback 404 for unmapped routes
      return new Response(JSON.stringify({
        success: false,
        error: `مسیر درخواستی ${url.pathname} در سرور BIGI GPT یافت نشد.`
      }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });

    } catch (error) {
      console.error('Unhandled worker error:', error);
      return new Response(JSON.stringify({
        success: false,
        error: 'یک خطای داخلی در سرور رخ داده است.',
        details: env.ENVIRONMENT !== 'production' ? error.message : undefined
      }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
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

function addCors(response, corsHeaders) {
  for (const [k, v] of Object.entries(corsHeaders)) {
    if (!response.headers.has(k)) {
      response.headers.set(k, v);
    }
  }
  return response;
}
