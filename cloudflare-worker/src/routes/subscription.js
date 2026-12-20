/**
 * Subscription and Campaign Routes for Cloudflare Worker
 * Handles status queries, Myket verification, and promotional campaign info
 */

import { authenticateToken } from '../middleware/auth.js';
import { getRemainingQuota } from '../services/quota.js';
import { verifyMyketPurchase, ALLOWED_PRODUCTS } from '../services/myket.js';
import { getCampaignDetails } from '../services/campaign.js';

export async function handleSubscriptionRoutes(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  // 1. GET /api/subscription/status
  if (path === '/api/subscription/status' && method === 'GET') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const userId = auth.user.id;
    const quota = await getRemainingQuota(env.DB, userId, env);

    return jsonResponse({
      plan: quota.plan,
      isPro: quota.isUnlimited,
      isPremium: quota.isUnlimited,
      isUnlimited: quota.isUnlimited,
      expireDate: quota.expireDate,
      activeSubscription: quota.activeSubscription,
      chainHead: quota.chainHead,
      remainingSubscriptions: quota.remainingSubscriptions,
      chatRemaining: quota.chatRemaining,
      chat_remaining: quota.chatRemaining,
      chatUsed: quota.chatUsed,
      chatLimit: quota.chatLimit,
      imageAnalysisRemaining: quota.imageAnalysisRemaining,
      image_analysis_remaining: quota.imageAnalysisRemaining,
      imageAnalysisUsed: quota.imageAnalysisUsed,
      imageAnalysisLimit: quota.imageAnalysisLimit,
      imageGenerationRemaining: quota.imageGenerationRemaining,
      image_generation_remaining: quota.imageGenerationRemaining,
      imageGenerationUsed: quota.imageGenerationUsed,
      imageGenerationLimit: quota.imageGenerationLimit,
      imageRemaining: quota.imageRemaining,
      image_remaining: quota.imageRemaining,
      imageUsed: quota.imageUsed,
      imageLimit: quota.imageLimit
    });
  }

  // 2. POST /api/subscription/verify
  if (path === '/api/subscription/verify' && method === 'POST') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({
        success: false,
        code: 'INVALID_BODY',
        error: 'فرمت داده‌های ارسالی نامعتبر است.'
      }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({
        success: false,
        code: 'INVALID_BODY',
        error: 'فرمت داده‌های ارسالی نامعتبر است.'
      }, 400);
    }

    const productId = (body.productId || body.sku || body.plan || '').toString().trim();
    const purchaseToken = (body.purchaseToken || body.purchase_token || '').toString().trim();
    const headerIdempKey = request.headers.get('Idempotency-Key') || request.headers.get('idempotency-key');
    const bodyIdempKey = typeof body.idempotencyKey === 'string'
      ? body.idempotencyKey
      : typeof body.idempotency_key === 'string'
        ? body.idempotency_key
        : null;
    const idempotencyKey = (headerIdempKey || bodyIdempKey || '').trim() || null;

    if (!productId || !ALLOWED_PRODUCTS.includes(productId)) {
      return jsonResponse({
        success: false,
        code: 'INVALID_PRODUCT_ID',
        error: 'شناسه محصول نامعتبر است. فقط بسته‌های BUY_MONTH و BUY_YEARS مجاز می‌باشند.'
      }, 400);
    }

    if (!purchaseToken || purchaseToken.length < 5) {
      return jsonResponse({
        success: false,
        code: 'INVALID_TOKEN',
        error: 'توکن خرید ارسال نشده یا فرمت آن نامعتبر است.'
      }, 400);
    }

    try {
      const result = await verifyMyketPurchase(
        productId,
        purchaseToken,
        env,
        env.DB,
        auth.user.id,
        { idempotencyKey }
      );

      // Recompute authoritative entitlement & remaining quota after persistence
      const quota = await getRemainingQuota(env.DB, auth.user.id, env);

      return jsonResponse({
        success: true,
        verified: true,
        restored: result.restored,
        isPro: quota.isUnlimited,
        isPremium: quota.isUnlimited,
        isUnlimited: quota.isUnlimited,
        plan: quota.isUnlimited ? quota.plan : 'FREE',
        purchasedProductId: result.productId,
        expireDate: quota.isUnlimited ? quota.expireDate : null,
        activeSubscription: quota.activeSubscription,
        subscription: result.segment,
        chainHead: result.chainHead || quota.chainHead,
        remainingSubscriptions: quota.remainingSubscriptions,
        chatRemaining: quota.chatRemaining,
        imageAnalysisRemaining: quota.imageAnalysisRemaining,
        imageGenerationRemaining: quota.imageGenerationRemaining,
        imageRemaining: quota.imageRemaining,
        message: result.restored
          ? 'وضعیت اشتراک معتبر قبلی بازیابی شد.'
          : quota.isUnlimited
            ? 'اشتراک ویژه با موفقیت فعال گردید.'
            : 'خرید تایید شد و به انتهای زنجیره اشتراک شما اضافه گردید.'
      }, 200);
    } catch (err) {
      const status = err.statusCode || 400;
      return jsonResponse({
        success: false,
        code: err.code || 'VERIFICATION_FAILED',
        error: err.message || 'تأیید خرید توسط مایکت انجام نشد.'
      }, status);
    }
  }

  // 3. GET /api/campaign or GET /api/subscription/campaign
  if ((path === '/api/campaign' || path === '/api/subscription/campaign') && method === 'GET') {
    return jsonResponse(getCampaignDetails(env));
  }

  return null;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json'
    }
  });
}
