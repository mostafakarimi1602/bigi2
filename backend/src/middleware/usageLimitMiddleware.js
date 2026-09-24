const subscriptionService = require('../services/subscriptionService');
const usageService = require('../services/usageService');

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

    // If chat request contains an image, route to image limit check
    if (req.body && req.body.image_base64) {
      return checkImageLimit(req, res, next);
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
        error: 'CHAT_LIMIT_REACHED',
        message: 'اعتبار پیام متنی شما تمام شده است.',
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
 * Middleware: Checks daily image analysis limit for FREE users.
 * Enforces server-side limit (6 images / day).
 */
async function checkImageLimit(req, res, next) {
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

    const check = await usageService.checkLimit(userId, 'image');

    if (!check.allowed) {
      return res.status(429).json({
        success: false,
        error: 'IMAGE_LIMIT_REACHED',
        message: 'اعتبار تحلیل تصویر شما تمام شده است.',
        image_remaining: 0,
        imageRemaining: 0,
        imageLimit: check.limit
      });
    }

    req.usageChecked = true;
    req.usageType = 'image';
    next();
  } catch (error) {
    console.error('Error in checkImageLimit middleware:', error);
    next(error);
  }
}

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

async function recordImageUsage(userId, isUnlimited = false) {
  if (isUnlimited) {
    return {
      plan: 'PAID',
      chatRemaining: 999999,
      chatUsed: 0,
      chatLimit: 999999,
      imageRemaining: 999999,
      imageUsed: 0,
      imageLimit: 999999
    };
  }
  try {
    return await usageService.recordSuccessUsage(userId, 'image');
  } catch (err) {
    console.warn(`Could not record image usage for user ${userId}:`, err.message);
    usageService.releaseInFlight(userId, 'image');
    return null;
  }
}

function cancelUsageReservation(userId, type = 'chat') {
  usageService.releaseInFlight(userId, type);
}

module.exports = {
  checkChatLimit,
  checkImageLimit,
  recordChatUsage,
  recordImageUsage,
  cancelUsageReservation
};
