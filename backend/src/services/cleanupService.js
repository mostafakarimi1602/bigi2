const { db } = require('../config/db');

/**
 * Automated Cleanup Service
 * - Purges conversations and their messages if inactive for > 48 hours (2 days).
 * - Purges expired images (> 24 hours).
 */
async function runCleanup() {
  try {
    const deletedConvs = await db.cleanupExpiredConversations(48);
    await db.cleanupExpiredImages(24);
    if (deletedConvs > 0) {
      console.log(`🧹 [Cleanup] Auto-deleted ${deletedConvs} inactive conversations (> 48 hours).`);
    }
  } catch (err) {
    console.error('⚠️ [Cleanup] Error during automated background cleanup:', err.message);
  }
}

function startCleanupCron(intervalMs = 30 * 60 * 1000) {
  // Run immediately on boot
  runCleanup();
  // Run on interval
  const timer = setInterval(runCleanup, intervalMs);
  if (timer.unref) {
    timer.unref(); // Do not prevent process exit in test environments
  }
  return timer;
}

module.exports = {
  runCleanup,
  startCleanupCron
};
