/**
 * Quota and Subscription Service for Cloudflare Worker & D1
 * Audited for Phase 3.1: Explicit Reservation Lifecycle (token, status, created_at, expires_at),
 * Concurrency Protection, and Automatic Expiry Release.
 *
 * Exact quota exhaustion message:
 * "سهمیه شما تمام شده است لطفا به Pro ارتقا دهید."
 */

import { getAuthoritativeProEntitlement, toSqliteUtc, parseSqliteUtcMs } from './subscription.js';

export const QUOTA_EXHAUSTED_MESSAGE = 'سهمیه شما تمام شده است لطفا به Pro ارتقا دهید.';

export const LIMITS = {
  FREE: {
    CHAT: 100,
    IMAGE_ANALYSIS: 8,
    IMAGE_GENERATION: 8
  },
  PRO: {
    CHAT: 999999,
    IMAGE_ANALYSIS: 999999,
    IMAGE_GENERATION: 999999
  }
};

function resolveNowContext(options = {}) {
  const inputDate = options?.now instanceof Date
    ? options.now
    : (options?.now !== undefined && options?.now !== null ? new Date(options.now) : new Date());
  const nowUtc = toSqliteUtc(inputDate);
  const nowMs = parseSqliteUtcMs(nowUtc);
  return {
    nowDate: new Date(nowMs),
    nowMs,
    nowUtc,
    usageDateUtc: nowUtc.slice(0, 10)
  };
}

async function buildIdempotentReservationToken(userId, actionType, idempotencyKey) {
  const raw = `${userId}:${actionType}:${idempotencyKey}`;
  const bytes = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `idem_${hex}`;
}

function parsePositiveIntLimit(rawValue, fallback) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return fallback;
  const parsed = Number.parseInt(String(rawValue), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getFreeLimits(env) {
  return {
    CHAT: parsePositiveIntLimit(env?.FREE_DAILY_CHAT_LIMIT, LIMITS.FREE.CHAT),
    IMAGE_ANALYSIS: parsePositiveIntLimit(env?.FREE_DAILY_IMAGE_ANALYSIS_LIMIT, LIMITS.FREE.IMAGE_ANALYSIS),
    IMAGE_GENERATION: parsePositiveIntLimit(env?.FREE_DAILY_IMAGE_GENERATION_LIMIT, LIMITS.FREE.IMAGE_GENERATION)
  };
}

/**
 * Authoritative Pro subscription lookup (delegates to shared entitlement function).
 */
export async function getUserSubscription(db, userId, options = {}) {
  return getAuthoritativeProEntitlement(db, userId, options);
}

/**
 * Release all expired pending reservations across the database
 */
export async function releaseExpiredReservations(db, options = {}) {
  try {
    const { nowUtc } = resolveNowContext(options);
    const res = await db.prepare(
      `UPDATE quota_reservations
       SET status = 'EXPIRED'
       WHERE status = 'PENDING' AND expires_at <= ?`
    ).bind(nowUtc).run();
    return res.meta?.changes ?? 0;
  } catch (err) {
    console.warn('Failed to release expired reservations:', err.message);
    return 0;
  }
}

/**
 * Get remaining quota for rolling 24-hour UTC window (`created_at > now - 24h`)
 */
export async function getRemainingQuota(db, userId, env = null, options = {}) {
  const freeLimits = getFreeLimits(env);
  const { nowUtc } = resolveNowContext(options);
  const sub = await getUserSubscription(db, userId, { ...options, now: nowUtc });

  if (sub.isActive) {
    return {
      isUnlimited: true,
      plan: sub.plan,
      expireDate: sub.expireDate,
      activeSubscription: sub.activeSubscription,
      chainHead: sub.chainHead,
      remainingSubscriptions: sub.remainingSubscriptions,
      chatRemaining: LIMITS.PRO.CHAT,
      chatUsed: 0,
      chatLimit: LIMITS.PRO.CHAT,
      imageAnalysisRemaining: LIMITS.PRO.IMAGE_ANALYSIS,
      imageAnalysisUsed: 0,
      imageAnalysisLimit: LIMITS.PRO.IMAGE_ANALYSIS,
      imageGenerationRemaining: LIMITS.PRO.IMAGE_GENERATION,
      imageGenerationUsed: 0,
      imageGenerationLimit: LIMITS.PRO.IMAGE_GENERATION,
      imageRemaining: LIMITS.PRO.IMAGE_ANALYSIS,
      imageUsed: 0,
      imageLimit: LIMITS.PRO.IMAGE_ANALYSIS
    };
  }

  // 1. Count committed usage in strict rolling 24-hour UTC window
  const events = await db.prepare(
    `SELECT event_type, COUNT(*) as count FROM usage_events
     WHERE user_id = ? AND created_at > datetime(?, '-24 hours')
     GROUP BY event_type`
  ).bind(userId, nowUtc).all();

  let chatUsed = 0;
  let analysisUsed = 0;
  let generationUsed = 0;

  for (const row of (events.results || [])) {
    if (row.event_type === 'chat') {
      chatUsed += row.count;
    } else if (row.event_type === 'image_analysis' || row.event_type === 'image') {
      analysisUsed += row.count;
    } else if (row.event_type === 'image_generation') {
      generationUsed += row.count;
    }
  }

  // 2. Count active unexpired pending reservations
  const pendingReservations = await db.prepare(
    `SELECT action_type, COUNT(*) as count FROM quota_reservations
     WHERE user_id = ? AND status = 'PENDING' AND expires_at > ?
     GROUP BY action_type`
  ).bind(userId, nowUtc).all();

  for (const row of (pendingReservations.results || [])) {
    if (row.action_type === 'chat') {
      chatUsed += row.count;
    } else if (row.action_type === 'image_analysis') {
      analysisUsed += row.count;
    } else if (row.action_type === 'image_generation') {
      generationUsed += row.count;
    }
  }

  const chatRemaining = Math.max(0, freeLimits.CHAT - chatUsed);
  const imageAnalysisRemaining = Math.max(0, freeLimits.IMAGE_ANALYSIS - analysisUsed);
  const imageGenerationRemaining = Math.max(0, freeLimits.IMAGE_GENERATION - generationUsed);
  const combinedImageRemaining = Math.min(imageAnalysisRemaining, imageGenerationRemaining);

  return {
    isUnlimited: false,
    plan: 'FREE',
    expireDate: null,
    activeSubscription: null,
    chainHead: sub.chainHead,
    remainingSubscriptions: sub.remainingSubscriptions,
    chatRemaining,
    chatUsed,
    chatLimit: freeLimits.CHAT,
    imageAnalysisRemaining,
    imageAnalysisUsed: analysisUsed,
    imageAnalysisLimit: freeLimits.IMAGE_ANALYSIS,
    imageGenerationRemaining,
    imageGenerationUsed: generationUsed,
    imageGenerationLimit: freeLimits.IMAGE_GENERATION,
    imageRemaining: combinedImageRemaining,
    imageUsed: analysisUsed + generationUsed,
    imageLimit: freeLimits.IMAGE_ANALYSIS
  };
}

/**
 * Gate quota and acquire an atomic reservation with unique token, status, and 3-minute expiration.
 * Implements atomic SQL insertion to guarantee strict quota caps under concurrent requests
 * and safe idempotency deduplication when an idempotencyKey is supplied.
 */
export async function assertQuotaAvailable(db, userId, actionType, env = null, options = {}) {
  const freeLimits = getFreeLimits(env);
  const { nowMs, nowUtc } = resolveNowContext(options);
  const expiresAtUtc = toSqliteUtc(new Date(nowMs + 3 * 60 * 1000));
  const idempotencyKey = typeof options?.idempotencyKey === 'string' && options.idempotencyKey.trim()
    ? options.idempotencyKey.trim()
    : null;

  // 1. Release any expired reservations across database first
  await releaseExpiredReservations(db, { now: nowUtc });

  // 2. Check if user has active PRO subscription (unlimited)
  const sub = await getUserSubscription(db, userId, { ...options, now: nowUtc });
  if (sub.isActive) {
    const quota = await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
    return {
      isUnlimited: true,
      token: null,
      reservationId: null,
      quota
    };
  }

  const limit = actionType === 'chat' ? freeLimits.CHAT
    : actionType === 'image_analysis' ? freeLimits.IMAGE_ANALYSIS
    : freeLimits.IMAGE_GENERATION;

  // 3. Deterministic token when idempotencyKey is provided, otherwise unique per request
  const reservationToken = idempotencyKey
    ? await buildIdempotentReservationToken(userId, actionType, idempotencyKey)
    : `resv_${Date.now()}_${crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2)}`;

  // Pre-check idempotency key if supplied so committed/in-flight retries reject immediately without consuming quota
  if (idempotencyKey) {
    const existing = await db.prepare(
      `SELECT status FROM quota_reservations WHERE reservation_token = ? AND user_id = ?`
    ).bind(reservationToken, userId).first();

    if (existing && (existing.status === 'PENDING' || existing.status === 'COMMITTED')) {
      const dupErr = new Error('این درخواست قبلاً ثبت شده یا در حال پردازش است.');
      dupErr.statusCode = 409;
      dupErr.code = 'DUPLICATE_REQUEST';
      dupErr.isDuplicate = true;
      dupErr.quota = await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
      throw dupErr;
    }

    // If a prior attempt with the same key failed/expired, atomically re-open it only if quota remains
    if (existing && (existing.status === 'CANCELLED' || existing.status === 'EXPIRED')) {
      const reopenRes = await db.prepare(
        `UPDATE quota_reservations
         SET status = 'PENDING', created_at = ?, expires_at = ?
         WHERE reservation_token = ?
           AND user_id = ?
           AND status IN ('CANCELLED', 'EXPIRED')
           AND (
             (SELECT COUNT(*) FROM usage_events WHERE user_id = ? AND (event_type = ? OR (? = 'image_analysis' AND event_type = 'image')) AND created_at > datetime(?, '-24 hours'))
             +
             (SELECT COUNT(*) FROM quota_reservations WHERE user_id = ? AND action_type = ? AND status = 'PENDING' AND expires_at > ?)
           ) < ?`
      ).bind(
        nowUtc, expiresAtUtc,
        reservationToken, userId,
        userId, actionType, actionType, nowUtc,
        userId, actionType, nowUtc,
        limit
      ).run();

      const reopenChanges = reopenRes.meta?.changes ?? reopenRes.changes ?? 0;
      if (reopenChanges === 0) {
        const afterCheck = await db.prepare(
          `SELECT status FROM quota_reservations WHERE reservation_token = ? AND user_id = ?`
        ).bind(reservationToken, userId).first();
        if (afterCheck && (afterCheck.status === 'PENDING' || afterCheck.status === 'COMMITTED')) {
          const dupErr = new Error('این درخواست قبلاً ثبت شده یا در حال پردازش است.');
          dupErr.statusCode = 409;
          dupErr.code = 'DUPLICATE_REQUEST';
          dupErr.isDuplicate = true;
          dupErr.quota = await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
          throw dupErr;
        }
        const error = new Error(QUOTA_EXHAUSTED_MESSAGE);
        error.statusCode = 429;
        error.code = 'QUOTA_EXHAUSTED';
        error.quota = await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
        throw error;
      }

      const quota = await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
      return {
        isUnlimited: false,
        token: reservationToken,
        reservationId: reservationToken,
        quota
      };
    }
  }

  // 4. Atomic reservation insertion:
  // ONLY inserts if (committed usage in last 24h + pending unexpired reservations) < limit
  try {
    const res = await db.prepare(
      `INSERT INTO quota_reservations (reservation_token, user_id, action_type, status, created_at, expires_at)
       SELECT ?, ?, ?, 'PENDING', ?, ?
       WHERE (
         (SELECT COUNT(*) FROM usage_events WHERE user_id = ? AND (event_type = ? OR (? = 'image_analysis' AND event_type = 'image')) AND created_at > datetime(?, '-24 hours'))
         +
         (SELECT COUNT(*) FROM quota_reservations WHERE user_id = ? AND action_type = ? AND status = 'PENDING' AND expires_at > ?)
       ) < ?`
    ).bind(
      reservationToken, userId, actionType, nowUtc, expiresAtUtc,
      userId, actionType, actionType, nowUtc,
      userId, actionType, nowUtc,
      limit
    ).run();

    const changes = res.meta?.changes ?? res.changes ?? 0;
    if (changes === 0) {
      const error = new Error(QUOTA_EXHAUSTED_MESSAGE);
      error.statusCode = 429;
      error.code = 'QUOTA_EXHAUSTED';
      error.quota = await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
      throw error;
    }
  } catch (err) {
    if (err.statusCode === 429 || err.statusCode === 409) throw err;
    // Concurrent idempotency race: second request hits UNIQUE constraint on reservation_token
    if (idempotencyKey && String(err.message || '').toLowerCase().includes('unique')) {
      const dupErr = new Error('این درخواست قبلاً ثبت شده یا در حال پردازش است.');
      dupErr.statusCode = 409;
      dupErr.code = 'DUPLICATE_REQUEST';
      dupErr.isDuplicate = true;
      dupErr.quota = await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
      throw dupErr;
    }
    console.warn('Failed to insert atomic quota reservation:', err.message);
    const error = new Error(QUOTA_EXHAUSTED_MESSAGE);
    error.statusCode = 429;
    error.code = 'QUOTA_EXHAUSTED';
    throw error;
  }

  const quota = await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
  return {
    isUnlimited: false,
    token: reservationToken,
    reservationId: reservationToken,
    quota
  };
}

/**
 * Finalize usage reservation upon successful execution of AI service.
 * Guarded by `status = 'PENDING'` so duplicate commits never double-insert usage_events.
 */
export async function commitUsageEvent(db, userId, reservationToken, actionType, isUnlimited = false, env = null, options = {}) {
  const { nowUtc, usageDateUtc } = resolveNowContext(options);

  if (isUnlimited) {
    return await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
  }

  try {
    // 1. Mark reservation as COMMITTED strictly from PENDING
    if (reservationToken) {
      const res = await db.prepare(
        `UPDATE quota_reservations
         SET status = 'COMMITTED'
         WHERE (reservation_token = ? OR id = ?) AND user_id = ? AND status = 'PENDING'`
      ).bind(reservationToken, reservationToken, userId).run();

      const changes = res.meta?.changes ?? res.changes ?? 0;
      if (changes === 0) {
        // Already committed, cancelled, or expired -> do not double-charge
        return await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
      }
    }

    // 2. Insert committed usage event in usage_events (UTC)
    await db.prepare(
      `INSERT INTO usage_events (user_id, event_type, created_at) VALUES (?, ?, ?)`
    ).bind(userId, actionType, nowUtc).run();

    // 3. Update summary table
    const column = actionType === 'chat' ? 'chat_count'
      : actionType === 'image_analysis' ? 'image_analysis_count'
      : 'image_generation_count';

    await db.prepare(
      `INSERT INTO user_usage (user_id, ${column}, last_reset_date, updated_at)
       VALUES (?, 1, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         ${column} = ${column} + 1,
         updated_at = excluded.updated_at`
    ).bind(userId, usageDateUtc, nowUtc).run();
  } catch (err) {
    console.error('Failed to commit usage event:', err);
  }

  return await getRemainingQuota(db, userId, env, { ...options, now: nowUtc });
}

/**
 * Cancel pending reservation if upstream AI service fails or times out (zero quota consumption).
 * Guarded by `status = 'PENDING'` so committed reservations cannot be rolled back.
 */
export async function cancelUsageReservation(db, userId, reservationToken) {
  if (!reservationToken) return;
  try {
    await db.prepare(
      `UPDATE quota_reservations
       SET status = 'CANCELLED'
       WHERE (reservation_token = ? OR id = ?) AND user_id = ? AND status = 'PENDING'`
    ).bind(reservationToken, reservationToken, userId).run();
  } catch (err) {
    console.error('Failed to cancel usage reservation:', err);
  }
}

