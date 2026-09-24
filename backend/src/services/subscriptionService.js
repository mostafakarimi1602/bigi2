const { db } = require('../config/db');

const PLANS = {
  FREE: 'FREE',
  BUY_MONTH: 'BUY_MONTH',
  BUY_YEARS: 'BUY_YEARS'
};

/**
 * Retrieves the current subscription state for a user.
 * Automatically marks expired subscriptions as EXPIRED and falls back to FREE.
 *
 * @param {number|string} userId
 * @returns {Promise<{ plan: string, expireDate: string|null, isActive: boolean, wasExpired?: boolean }>}
 */
async function getUserSubscription(userId) {
  const uid = Number(userId);
  if (!uid) {
    return { plan: PLANS.FREE, expireDate: null, isActive: false };
  }

  const sub = await db.getUserSubscription(uid);

  if (!sub) {
    return { plan: PLANS.FREE, expireDate: null, isActive: false };
  }

  // Validate plan_id
  const validPlans = [PLANS.FREE, PLANS.BUY_MONTH, PLANS.BUY_YEARS];
  const plan = validPlans.includes(sub.plan_id) ? sub.plan_id : PLANS.FREE;

  if (plan === PLANS.FREE) {
    return { plan: PLANS.FREE, expireDate: null, isActive: false };
  }

  // Check expiration date
  if (sub.expire_date) {
    const expireTime = new Date(sub.expire_date).getTime();
    const now = Date.now();

    if (expireTime <= now) {
      // Subscription expired: automatically downgrade to FREE and update DB status
      try {
        await db.updateSubscriptionStatus(sub.id, 'EXPIRED');
      } catch (err) {
        console.warn(`Could not update subscription ${sub.id} to EXPIRED:`, err.message);
      }
      return { plan: PLANS.FREE, expireDate: null, isActive: false, wasExpired: true };
    }

    return {
      plan,
      expireDate: new Date(sub.expire_date).toISOString(),
      isActive: true,
      subscriptionId: sub.id
    };
  }

  // Lifetime / no expiration specified
  return {
    plan,
    expireDate: null,
    isActive: true,
    subscriptionId: sub.id
  };
}

/**
 * Checks if the user currently has an active, non-expired paid subscription.
 *
 * @param {number|string} userId
 * @returns {Promise<boolean>}
 */
async function isPaidSubscription(userId) {
  const sub = await getUserSubscription(userId);
  return sub.isActive && (sub.plan === PLANS.BUY_MONTH || sub.plan === PLANS.BUY_YEARS);
}

/**
 * Activates or creates a subscription for testing, in-app billing verification, or admin setup.
 *
 * @param {number|string} userId
 * @param {Object} options
 * @param {string} options.plan_id - BUY_MONTH | BUY_YEARS | FREE
 * @param {string} [options.purchase_token]
 * @param {number} [options.durationDays] - e.g. 30 for monthly, 365 for yearly
 * @param {Date|string} [options.expire_date]
 */
async function activateSubscription(userId, { plan_id, purchase_token = null, durationDays = null, expire_date = null }) {
  const uid = Number(userId);
  let finalExpireDate = expire_date;

  if (!finalExpireDate && durationDays) {
    finalExpireDate = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();
  } else if (!finalExpireDate && plan_id === PLANS.BUY_MONTH) {
    finalExpireDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  } else if (!finalExpireDate && plan_id === PLANS.BUY_YEARS) {
    finalExpireDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  }

  return db.createSubscription({
    user_id: uid,
    plan_id,
    status: 'ACTIVE',
    purchase_token,
    start_date: new Date().toISOString(),
    expire_date: finalExpireDate
  });
}

async function isUserUnlimited(userId) {
  return isPaidSubscription(userId);
}

module.exports = {
  PLANS,
  getUserSubscription,
  isPaidSubscription,
  isUserUnlimited,
  activateSubscription
};
