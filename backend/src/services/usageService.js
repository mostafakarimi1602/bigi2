const { db } = require('../config/db');

function getChatLimit() {
  return parseInt(process.env.FREE_DAILY_CHAT_LIMIT, 10) || 100;
}

function getImageAnalysisLimit() {
  return parseInt(process.env.FREE_DAILY_IMAGE_ANALYSIS_LIMIT, 10) || 8;
}

function getImageGenerationLimit() {
  return parseInt(process.env.FREE_DAILY_IMAGE_GENERATION_LIMIT, 10) || 8;
}

function getImageLimit() {
  return parseInt(process.env.FREE_DAILY_IMAGE_LIMIT, 10) || 8;
}

function normalizeType(type) {
  if (!type) return 'chat';
  const t = String(type).toLowerCase();
  if (t === 'image_generation' || t === 'generation' || t === 'generate') return 'image_generation';
  if (t === 'image_analysis' || t === 'analysis' || t === 'vision' || t === 'image') return 'image_analysis';
  return 'chat';
}

function getLimitForType(normalizedType) {
  if (normalizedType === 'image_generation') return getImageGenerationLimit();
  if (normalizedType === 'image_analysis') return getImageAnalysisLimit();
  return getChatLimit();
}

// In-flight concurrency tracking to prevent race conditions across simultaneous requests
const inFlightRequests = new Map();

function getInFlightCount(userId, type = 'chat') {
  const norm = normalizeType(type);
  return inFlightRequests.get(`${userId}_${norm}`) || 0;
}

function addInFlight(userId, type = 'chat') {
  const norm = normalizeType(type);
  const key = `${userId}_${norm}`;
  const current = inFlightRequests.get(key) || 0;
  inFlightRequests.set(key, current + 1);
}

function releaseInFlight(userId, type = 'chat') {
  const norm = normalizeType(type);
  const key = `${userId}_${norm}`;
  const current = inFlightRequests.get(key) || 0;
  if (current <= 1) {
    inFlightRequests.delete(key);
  } else {
    inFlightRequests.set(key, current - 1);
  }
}

function cancelUsageReservation(userId, type = 'chat') {
  releaseInFlight(userId, type);
}

/**
 * Checks if user is eligible to send a chat, image analysis, or image generation request.
 * Atomically checks rolling 24h & today's usage from DB and takes in-flight requests into account.
 */
async function checkLimit(userId, type = 'chat') {
  const uid = Number(userId);
  const norm = normalizeType(type);
  const limit = getLimitForType(norm);

  const rollingCount = await db.getRollingUsageCount(uid, norm, 24);
  const usage = await db.getOrResetDailyUsage(uid);

  let dailyCount = 0;
  if (norm === 'image_generation') {
    dailyCount = usage ? (usage.image_generation_count || 0) : 0;
  } else if (norm === 'image_analysis') {
    dailyCount = usage ? (usage.image_analysis_count || 0) : 0;
  } else {
    dailyCount = usage ? (usage.chat_count || 0) : 0;
  }

  const usedCount = Math.max(dailyCount, rollingCount);
  const inFlight = getInFlightCount(uid, norm);

  if ((usedCount + inFlight) >= limit) {
    return {
      allowed: false,
      currentCount: usedCount,
      remaining: Math.max(0, limit - usedCount),
      limit,
      type: norm
    };
  }

  // Atomically track in-flight to prevent race condition
  addInFlight(uid, norm);

  return {
    allowed: true,
    currentCount: usedCount,
    remaining: Math.max(0, limit - (usedCount + inFlight + 1)),
    limit,
    type: norm
  };
}

/**
 * Records successful usage in database only after AI call succeeds.
 * Records in usage_events, increments daily counters, releases in-flight lock,
 * and returns updated usage stats for the response.
 */
async function recordSuccessUsage(userId, type = 'chat') {
  const uid = Number(userId);
  const norm = normalizeType(type);
  try {
    const updated = await db.incrementDailyUsage(uid, norm);
    const chatLimit = getChatLimit();
    const imageAnalysisLimit = getImageAnalysisLimit();
    const imageGenerationLimit = getImageGenerationLimit();

    const rollingChat = await db.getRollingUsageCount(uid, 'chat', 24);
    const rollingAnalysis = await db.getRollingUsageCount(uid, 'image_analysis', 24);
    const rollingGeneration = await db.getRollingUsageCount(uid, 'image_generation', 24);

    const chatCount = Math.max(updated ? (updated.chat_count || 0) : 0, rollingChat);
    const analysisCount = Math.max(updated ? (updated.image_analysis_count || 0) : 0, rollingAnalysis);
    const generationCount = Math.max(updated ? (updated.image_generation_count || 0) : 0, rollingGeneration);

    const chatRemaining = Math.max(0, chatLimit - chatCount);
    const imageAnalysisRemaining = Math.max(0, imageAnalysisLimit - analysisCount);
    const imageGenerationRemaining = Math.max(0, imageGenerationLimit - generationCount);

    return {
      plan: 'FREE',
      chatRemaining,
      chatUsed: chatCount,
      chatLimit,
      imageAnalysisRemaining,
      imageAnalysisUsed: analysisCount,
      imageAnalysisLimit,
      imageGenerationRemaining,
      imageGenerationUsed: generationCount,
      imageGenerationLimit,
      // Backward compatibility fields
      imageRemaining: norm === 'image_generation' ? imageGenerationRemaining : imageAnalysisRemaining,
      imageUsed: norm === 'image_generation' ? generationCount : analysisCount,
      imageLimit: norm === 'image_generation' ? imageGenerationLimit : imageAnalysisLimit
    };
  } finally {
    releaseInFlight(uid, norm);
  }
}

/**
 * Calculates current usage and remaining allowance for user from DB.
 */
async function getRemaining(userId) {
  const uid = Number(userId);
  const chatLimit = getChatLimit();
  const imageAnalysisLimit = getImageAnalysisLimit();
  const imageGenerationLimit = getImageGenerationLimit();

  const usage = await db.getOrResetDailyUsage(uid);
  const rollingChat = await db.getRollingUsageCount(uid, 'chat', 24);
  const rollingAnalysis = await db.getRollingUsageCount(uid, 'image_analysis', 24);
  const rollingGeneration = await db.getRollingUsageCount(uid, 'image_generation', 24);

  const dailyChat = usage ? (usage.chat_count || 0) : 0;
  const dailyAnalysis = usage ? (usage.image_analysis_count || 0) : 0;
  const dailyGeneration = usage ? (usage.image_generation_count || 0) : 0;

  const chatUsed = Math.max(dailyChat, rollingChat);
  const analysisUsed = Math.max(dailyAnalysis, rollingAnalysis);
  const generationUsed = Math.max(dailyGeneration, rollingGeneration);

  const oldestChatEvent = await db.getOldestUsageEventInWindow(uid, 'chat', 24);
  const oldestAnalysisEvent = await db.getOldestUsageEventInWindow(uid, 'image_analysis', 24);
  const oldestGenerationEvent = await db.getOldestUsageEventInWindow(uid, 'image_generation', 24);

  const nextChatAvailableAt = oldestChatEvent
    ? new Date(new Date(oldestChatEvent).getTime() + 24 * 60 * 60 * 1000).toISOString()
    : null;
  const nextAnalysisAvailableAt = oldestAnalysisEvent
    ? new Date(new Date(oldestAnalysisEvent).getTime() + 24 * 60 * 60 * 1000).toISOString()
    : null;
  const nextGenerationAvailableAt = oldestGenerationEvent
    ? new Date(new Date(oldestGenerationEvent).getTime() + 24 * 60 * 60 * 1000).toISOString()
    : null;

  const chatRemaining = Math.max(0, chatLimit - chatUsed);
  const imageAnalysisRemaining = Math.max(0, imageAnalysisLimit - analysisUsed);
  const imageGenerationRemaining = Math.max(0, imageGenerationLimit - generationUsed);

  return {
    chatRemaining,
    chatUsed,
    chatLimit,
    imageAnalysisRemaining,
    imageAnalysisUsed: analysisUsed,
    imageAnalysisLimit,
    imageGenerationRemaining,
    imageGenerationUsed: generationUsed,
    imageGenerationLimit,
    // Legacy compatibility fields
    imageRemaining: imageAnalysisRemaining,
    imageUsed: analysisUsed,
    imageLimit: imageAnalysisLimit,
    chatCount: chatUsed,
    imageCount: analysisUsed,
    nextChatAvailableAt,
    nextImageAvailableAt: nextAnalysisAvailableAt,
    nextAnalysisAvailableAt,
    nextGenerationAvailableAt
  };
}

// Backward-compatible wrappers
async function checkAndReserveChat(userId) {
  return checkLimit(userId, 'chat');
}

async function checkAndReserveImage(userId) {
  return checkLimit(userId, 'image_analysis');
}

async function checkAndReserveImageAnalysis(userId) {
  return checkLimit(userId, 'image_analysis');
}

async function checkAndReserveImageGeneration(userId) {
  return checkLimit(userId, 'image_generation');
}

async function incrementChat(userId) {
  return recordSuccessUsage(userId, 'chat');
}

async function incrementImage(userId) {
  return recordSuccessUsage(userId, 'image_analysis');
}

async function incrementImageAnalysis(userId) {
  return recordSuccessUsage(userId, 'image_analysis');
}

async function incrementImageGeneration(userId) {
  return recordSuccessUsage(userId, 'image_generation');
}

async function getOrCreateAndResetUsage(userId) {
  const uid = Number(userId);
  const remaining = await getRemaining(uid);
  return {
    user_id: uid,
    chat_count: remaining.chatCount,
    image_analysis_count: remaining.imageAnalysisUsed,
    image_generation_count: remaining.imageGenerationUsed,
    chat_remaining: remaining.chatRemaining,
    image_remaining: remaining.imageRemaining,
    image_analysis_remaining: remaining.imageAnalysisRemaining,
    image_generation_remaining: remaining.imageGenerationRemaining
  };
}

module.exports = {
  getChatLimit,
  getImageAnalysisLimit,
  getImageGenerationLimit,
  getImageLimit,
  checkLimit,
  releaseInFlight,
  cancelUsageReservation,
  recordSuccessUsage,
  getRemaining,
  checkAndReserveChat,
  checkAndReserveImage,
  checkAndReserveImageAnalysis,
  checkAndReserveImageGeneration,
  incrementChat,
  incrementImage,
  incrementImageAnalysis,
  incrementImageGeneration,
  getOrCreateAndResetUsage
};

