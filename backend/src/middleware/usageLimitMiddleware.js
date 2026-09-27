const subscriptionService = require('../services/subscriptionService');
const usageService = require('../services/usageService');

const QUOTA_EXHAUSTED_MESSAGE = 'سهمیه شما تمام شده است لطفا به Pro ارتقا دهید.';

/**
 * Middleware: Checks daily chat message limit for FREE users.
 * Enforces server-side limit (100 messages / day).
 * Handles concurrency safely with in-flight reservation.
 */
async function checkChatLimit(req, res, next) {
  try {
    const userId = req.user && req.user.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        error: 'کاربر احراز هویت نشده است.'
      });
    }

    // If chat request contains an image, route to image analysis limit check
    if (req.body && req.body.image_base64) {
      return checkImageAnalysisLimit(req, res, next);
    }

    // Check if user has active paid subscription
    const isPaid = await subscriptionService.isPaidSubscription(userId);
    if (isPaid) {
      req.isUnlimited = true;
      return next();
    }

    // Check today's usage from DB & reserve in-flight slot
    const check = await usageService.checkLimit(userId, 'chat');

    if (!check.allowed) {
      return res.status(429).json({
        success: false,
        error: QUOTA_EXHAUSTED_MESSAGE,
        message: QUOTA_EXHAUSTED_MESSAGE,
        code: 'CHAT_LIMIT_REACHED',
        chat_remaining: 0,
        chatRemaining: 0,
        chatLimit: check.limit
      });
    }

    req.usageChecked = true;
    req.usageType = 'chat';
    next();
  } catch (error) {
    console.error('Error in checkChatLimit middleware:', error);
    next(error);
  }
}

/**
 * Middleware: Checks daily image analysis limit for FREE users (8 images / day).
 */
async function checkImageAnalysisLimit(req, res, next) {
  try {
    const userId = req.user && req.user.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        error: 'کاربر احراز هویت نشده است.'
      });
    }

    const isPaid = await subscriptionService.isPaidSubscription(userId);
    if (isPaid) {
      req.isUnlimited = true;
      return next();
    }

    const check = await usageService.checkLimit(userId, 'image_analysis');

    if (!check.allowed) {
      return res.status(429).json({
        success: false,
        error: QUOTA_EXHAUSTED_MESSAGE,
        message: QUOTA_EXHAUSTED_MESSAGE,
        code: 'IMAGE_ANALYSIS_LIMIT_REACHED',
        image_analysis_remaining: 0,
        imageAnalysisRemaining: 0,
        imageRemaining: 0,
        image_remaining: 0,
        imageAnalysisLimit: check.limit
      });
    }

    req.usageChecked = true;
    req.usageType = 'image_analysis';
    next();
  } catch (error) {
    console.error('Error in checkImageAnalysisLimit middleware:', error);
    next(error);
  }
}

/**
 * Middleware: Checks daily image generation limit for FREE users (8 images / day).
 */
async function checkImageGenerationLimit(req, res, next) {
  try {
    const userId = req.user && req.user.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        error: 'کاربر احراز هویت نشده است.'
      });
    }

    const isPaid = await subscriptionService.isPaidSubscription(userId);
    if (isPaid) {
      req.isUnlimited = true;
      return next();
    }

    const check = await usageService.checkLimit(userId, 'image_generation');

    if (!check.allowed) {
      return res.status(429).json({
        success: false,
        error: QUOTA_EXHAUSTED_MESSAGE,
        message: QUOTA_EXHAUSTED_MESSAGE,
        code: 'IMAGE_GENERATION_LIMIT_REACHED',
        image_generation_remaining: 0,
        imageGenerationRemaining: 0,
        imageRemaining: 0,
        image_remaining: 0,
        imageGenerationLimit: check.limit
      });
    }

    req.usageChecked = true;
    req.usageType = 'image_generation';
    next();
  } catch (error) {
    console.error('Error in checkImageGenerationLimit middleware:', error);
    next(error);
  }
}

const checkImageLimit = checkImageAnalysisLimit;

/**
 * Helper to record usage in DB ONLY after successful AI execution.
 * Returns updated usage object or unlimited indicator.
 */
async function recordChatUsage(userId, isUnlimited = false) {
  if (isUnlimited) {
    return {
      plan: 'PAID',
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
    };
  }
  try {
    return await usageService.recordSuccessUsage(userId, 'chat');
  } catch (err) {
    console.warn(`Could not record chat usage for user ${userId}:`, err.message);
    usageService.releaseInFlight(userId, 'chat');
    return null;
  }
}

async function recordImageAnalysisUsage(userId, isUnlimited = false) {
  if (isUnlimited) {
    return {
      plan: 'PAID',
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
    };
  }
  try {
    return await usageService.recordSuccessUsage(userId, 'image_analysis');
  } catch (err) {
    console.warn(`Could not record image analysis usage for user ${userId}:`, err.message);
    usageService.releaseInFlight(userId, 'image_analysis');
    return null;
  }
}

async function recordImageGenerationUsage(userId, isUnlimited = false) {
  if (isUnlimited) {
    return {
      plan: 'PAID',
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
    };
  }
  try {
    return await usageService.recordSuccessUsage(userId, 'image_generation');
  } catch (err) {
    console.warn(`Could not record image generation usage for user ${userId}:`, err.message);
    usageService.releaseInFlight(userId, 'image_generation');
    return null;
  }
}

const recordImageUsage = recordImageAnalysisUsage;

function cancelUsageReservation(userId, type = 'chat') {
  usageService.releaseInFlight(userId, type);
}

module.exports = {
  QUOTA_EXHAUSTED_MESSAGE,
  checkChatLimit,
  checkImageLimit,
  checkImageAnalysisLimit,
  checkImageGenerationLimit,
  recordChatUsage,
  recordImageUsage,
  recordImageAnalysisUsage,
  recordImageGenerationUsage,
  cancelUsageReservation
};

