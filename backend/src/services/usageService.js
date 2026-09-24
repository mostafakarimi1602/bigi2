const { db } = require('../config/db');

function getChatLimit() {
  return parseInt(process.env.FREE_DAILY_CHAT_LIMIT, 10) || 100;
}

function getImageLimit() {
  return parseInt(process.env.FREE_DAILY_IMAGE_LIMIT, 10) || 6;
}

// In-flight concurrency tracking to prevent race conditions across simultaneous requests
const inFlightRequests = new Map();

function getInFlightCount(userId, type = 'chat') {
  return inFlightRequests.get(`${userId}_${type}`) || 0;
}

function addInFlight(userId, type = 'chat') {
  const key = `${userId}_${type}`;
  const current = inFlightRequests.get(key) || 0;
  inFlightRequests.set(key, current + 1);
}

function releaseInFlight(userId, type = 'chat') {
  const key = `${userId}_${type}`;
  const current = inFlightRequests.get(key) || 0;
  if (current <= 1) {
    inFlightRequests.delete(key);
  } else {
    inFlightRequests.set(key, current - 1);
  }
}

/**
 * Checks if user is eligible to send a chat or image request.
 * Atomically checks rolling 24h & today's usage from DB and takes in-flight requests into account.
 */
async function checkLimit(userId, type = 'chat') {
  const uid = Number(userId);
  const limit = type === 'image' ? getImageLimit() : getChatLimit();

  const rollingCount = await db.getRollingUsageCount(uid, type, 24);
  const usage = await db.getOrResetDailyUsage(uid);
  const dailyCount = type === 'image' ? (usage ? usage.image_analysis_count || 0 : 0) : (usage ? usage.chat_count || 0 : 0);
  const usedCount = Math.max(dailyCount, rollingCount);
  const inFlight = getInFlightCount(uid, type);

  if ((usedCount + inFlight) >= limit) {
    return {
      allowed: false,
      currentCount: usedCount,
      remaining: Math.max(0, limit - usedCount),
      limit
    };
  }

  // Atomically track in-flight to prevent race condition
  addInFlight(uid, type);

  return {
    allowed: true,
    currentCount: usedCount,
    remaining: Math.max(0, limit - (usedCount + inFlight + 1)),
    limit
  };
}

/**
 * Records successful usage in database only after AI call succeeds.
 * Records in usage_events, increments daily counters, releases in-flight lock,
 * and returns updated usage stats for the response.
 */
async function recordSuccessUsage(userId, type = 'chat') {
  const uid = Number(userId);
  try {
    const updated = await db.incrementDailyUsage(uid, type);
    const chatLimit = getChatLimit();
    const imageLimit = getImageLimit();

    const rollingChat = await db.getRollingUsageCount(uid, 'chat', 24);
    const rollingImage = await db.getRollingUsageCount(uid, 'image', 24);

    const chatCount = Math.max(updated ? (updated.chat_count || 0) : 0, rollingChat);
    const imageCount = Math.max(updated ? (updated.image_analysis_count || 0) : 0, rollingImage);

    return {
      plan: 'FREE',
      chatRemaining: Math.max(0, chatLimit - chatCount),
      chatUsed: chatCount,
      chatLimit,
      imageRemaining: Math.max(0, imageLimit - imageCount),
      imageUsed: imageCount,
      imageLimit
    };
  } finally {
    releaseInFlight(uid, type);
  }
}

/**
 * Calculates current usage and remaining allowance for user from DB.
 */
async function getRemaining(userId) {
  const uid = Number(userId);
  const chatLimit = getChatLimit();
  const imageLimit = getImageLimit();
  const usage = await db.getOrResetDailyUsage(uid);
  const rollingChat = await db.getRollingUsageCount(uid, 'chat', 24);
  const rollingImage = await db.getRollingUsageCount(uid, 'image', 24);

  const dailyChat = usage ? (usage.chat_count || 0) : 0;
  const dailyImage = usage ? (usage.image_analysis_count || 0) : 0;

  const chatUsed = Math.max(dailyChat, rollingChat);
  const imageUsed = Math.max(dailyImage, rollingImage);

  const oldestChatEvent = await db.getOldestUsageEventInWindow(uid, 'chat', 24);
  const oldestImageEvent = await db.getOldestUsageEventInWindow(uid, 'image', 24);

  const nextChatAvailableAt = oldestChatEvent
    ? new Date(new Date(oldestChatEvent).getTime() + 24 * 60 * 60 * 1000).toISOString()
    : null;
  const nextImageAvailableAt = oldestImageEvent
    ? new Date(new Date(oldestImageEvent).getTime() + 24 * 60 * 60 * 1000).toISOString()
    : null;

  return {
    chatRemaining: Math.max(0, chatLimit - chatUsed),
    chatUsed,
    chatLimit,
    imageRemaining: Math.max(0, imageLimit - imageUsed),
    imageUsed,
    imageLimit,
    chatCount: chatUsed,
    imageCount: imageUsed,
    nextChatAvailableAt,
    nextImageAvailableAt
  };
}

// Backward-compatible wrappers for existing middleware
async function checkAndReserveChat(userId) {
  return checkLimit(userId, 'chat');
}

async function checkAndReserveImage(userId) {
  return checkLimit(userId, 'image');
}

async function incrementChat(userId) {
  return recordSuccessUsage(userId, 'chat');
}

async function incrementImage(userId) {
  return recordSuccessUsage(userId, 'image');
}

async function getOrCreateAndResetUsage(userId) {
  const uid = Number(userId);
  const remaining = await getRemaining(uid);
  return {
    user_id: uid,
    chat_count: remaining.chatCount,
    image_analysis_count: remaining.imageCount,
    chat_remaining: remaining.chatRemaining,
    image_remaining: remaining.imageRemaining
  };
}

module.exports = {
  getChatLimit,
  getImageLimit,
  checkLimit,
  releaseInFlight,
  recordSuccessUsage,
  getRemaining,
  checkAndReserveChat,
  checkAndReserveImage,
  incrementChat,
  incrementImage,
  getOrCreateAndResetUsage
};
