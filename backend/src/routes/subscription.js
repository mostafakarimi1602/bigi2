const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const subscriptionService = require('../services/subscriptionService');
const usageService = require('../services/usageService');
const myketService = require('../services/myketService');
const campaignService = require('../services/campaignService');

const router = express.Router();

/**
 * GET /api/subscription/status
 * Returns the user's subscription plan, expiration, and remaining daily allowances.
 * Authenticated via JWT Bearer Token
 */
router.get('/status', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const sub = await subscriptionService.getUserSubscription(userId);

    if (sub.isActive && (sub.plan === subscriptionService.PLANS.BUY_MONTH || sub.plan === subscriptionService.PLANS.BUY_YEARS)) {
      return res.json({
        plan: sub.plan,
        expireDate: sub.expireDate,
        chatRemaining: 999999,
        chatUsed: 0,
        chatLimit: 999999,
        imageAnalysisRemaining: 999999,
        imageAnalysisUsed: 0,
        imageAnalysisLimit: 999999,
        imageGenerationRemaining: 999999,
        imageGenerationUsed: 0,
        imageGenerationLimit: 999999,
        imageRemaining: 999999,
        imageUsed: 0,
        imageLimit: 999999
      });
    }

    const remaining = await usageService.getRemaining(userId);

    return res.json({
      plan: 'FREE',
      expireDate: null,
      chatRemaining: remaining.chatRemaining,
      chatUsed: remaining.chatUsed,
      chatLimit: remaining.chatLimit,
      imageAnalysisRemaining: remaining.imageAnalysisRemaining,
      imageAnalysisUsed: remaining.imageAnalysisUsed,
      imageAnalysisLimit: remaining.imageAnalysisLimit,
      imageGenerationRemaining: remaining.imageGenerationRemaining,
      imageGenerationUsed: remaining.imageGenerationUsed,
      imageGenerationLimit: remaining.imageGenerationLimit,
      imageRemaining: remaining.imageRemaining,
      imageUsed: remaining.imageUsed,
      imageLimit: remaining.imageLimit
    });
  } catch (error) {
    console.error('Error fetching subscription status:', error);
    res.status(500).json({
      success: false,
      error: 'خطا در دریافت وضعیت اشتراک کاربر.'
    });
  }
});

/**
 * GET /api/subscription/campaign
 * Returns the active campaign details (e.g. Friday Discount offer, countdown end time, banner).
 */
router.get('/campaign', (req, res) => {
  try {
    const campaign = campaignService.getCampaignDetails();
    return res.json({
      success: true,
      campaign
    });
  } catch (error) {
    console.error('Error fetching campaign details:', error);
    res.status(500).json({
      success: false,
      error: 'خطا در دریافت اطلاعات کمپین.'
    });
  }
});

/**
 * POST /api/subscription/verify
 * Verifies purchase token directly with Myket server-to-server API.
 * Authenticated via JWT Bearer Token.
 *
 * Payload:
 * {
 *   "productId": "BUY_MONTH" | "BUY_YEARS",
 *   "purchaseToken": "..."
 * }
 */
router.post('/verify', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId, purchaseToken } = req.body;

    // 1. Validate Product ID
    if (!productId || typeof productId !== 'string' || !myketService.ALLOWED_PRODUCTS.includes(productId.trim())) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PRODUCT_ID',
        error: 'شناسه محصول نامعتبر است. فقط بسته‌های BUY_MONTH و BUY_YEARS مجاز می‌باشند.'
      });
    }

    // 2. Validate Token presence
    if (!purchaseToken || typeof purchaseToken !== 'string' || purchaseToken.trim().length < 5) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_TOKEN',
        error: 'توکن خرید ارسال نشده یا فرمت آن نامعتبر است.'
      });
    }

    const cleanProductId = productId.trim();
    const cleanToken = purchaseToken.trim();

    // 3. Verify with official Myket Developer API
    const verification = await myketService.verifyPurchaseWithMyket(cleanProductId, cleanToken);

    if (!verification.valid) {
      const statusCode = verification.code === 'TOKEN_ALREADY_USED' ? 409
        : verification.code === 'MYKET_CREDENTIALS_MISSING' ? 503
        : 400;

      return res.status(statusCode).json({
        success: false,
        code: verification.code || 'VERIFICATION_FAILED',
        error: verification.error || 'تأیید خرید توسط مایکت انجام نشد.'
      });
    }

    // 4. Calculate strict expiration date on backend
    // BUY_MONTH = 30 days, BUY_YEARS = 365 days
    const durationDays = cleanProductId === subscriptionService.PLANS.BUY_YEARS ? 365 : 30;
    const expireDate = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();

    // 5. Activate subscription in database
    const subscription = await subscriptionService.activateSubscription(userId, {
      plan_id: cleanProductId,
      purchase_token: cleanToken,
      durationDays,
      expire_date: expireDate
    });

    return res.json({
      success: true,
      message: 'اشتراک شما با موفقیت در مایکت تأیید و فعال شد.',
      subscription: {
        id: subscription.id,
        plan: cleanProductId,
        status: 'ACTIVE',
        expireDate: subscription.expire_date
      }
    });
  } catch (error) {
    console.error('Subscription verification endpoint error:', error);
    return res.status(500).json({
      success: false,
      code: 'SERVER_ERROR',
      error: 'خطای داخلی سرور در تایید اشتراک.'
    });
  }
});

/**
 * POST /api/subscription/redeem
 * Redeems a gift code for user account
 * Authenticated via JWT Bearer Token
 *
 * Payload:
 * {
 *   "code": "BIGI2026"
 * }
 */
router.post('/redeem', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const { code } = req.body;

    if (!code || typeof code !== 'string' || code.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'لطفاً کد هدیه را وارد کنید.'
      });
    }

    const { db } = require('../config/db');
    const result = await db.redeemGiftCode(code.trim(), userId);

    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.error || 'کد هدیه نامعتبر است.'
      });
    }

    return res.json({
      success: true,
      message: 'کد هدیه با موفقیت فعال شد و اشتراک شما ارتقا یافت!',
      plan: result.plan,
      durationDays: result.durationDays,
      expireDate: result.expireDate
    });
  } catch (error) {
    console.error('Gift code redemption error:', error);
    return res.status(500).json({
      success: false,
      error: 'خطای سرور در اعمال کد هدیه.'
    });
  }
});

module.exports = router;
