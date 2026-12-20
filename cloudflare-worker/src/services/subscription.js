/**
 * Authoritative Subscription Entitlement, Chaining & Audit Service (D1 / SQLite UTC)
 *
 * Implements:
 * - UTC timestamp handling in SQLite format ('YYYY-MM-DD HH:MM:SS') without local timezone drift
 * - Authoritative Pro entitlement ([start_date, expire_date) + ACTIVE + VERIFIED payment)
 * - Refund/revocation state transitions with nearest-eligible-predecessor chain-head promotion
 * - Safe non-secret DTO formatting (never exposes raw tokens or purchase_token_hash)
 */

export const PRODUCT_DURATIONS_DAYS = Object.freeze({
  BUY_MONTH: 30,
  BUY_YEARS: 365
});

export const PRODUCT_PLAN_TYPES = Object.freeze({
  BUY_MONTH: 'MONTHLY',
  BUY_YEARS: 'YEARLY'
});

export const SUBSCRIPTION_DB_ERROR_MESSAGE = 'سرویس بررسی اشتراک موقتاً با خطا مواجه شد. لطفاً لحظاتی دیگر تلاش کنید.';

function createSubscriptionDbError(cause = null) {
  const err = new Error(SUBSCRIPTION_DB_ERROR_MESSAGE);
  err.statusCode = 503;
  err.code = 'SUBSCRIPTION_DB_ERROR';
  if (cause) err.cause = cause;
  return err;
}

/**
 * Format a Date or valid timestamp into SQLite UTC text: 'YYYY-MM-DD HH:MM:SS'.
 */
export function toSqliteUtc(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    throw new Error('Invalid UTC date input');
  }
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  );
}

/**
 * Parse a SQLite UTC ('YYYY-MM-DD HH:MM:SS') or ISO-8601 UTC string into epoch ms strictly in UTC.
 */
export function parseSqliteUtcMs(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]00:?00)?$/i);
  if (!m) return null;
  return Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6])
  );
}

/**
 * Convert a Date, SQLite UTC ('YYYY-MM-DD HH:MM:SS'), or ISO-8601 UTC string into
 * an unambiguous UTC ISO-8601 string ('YYYY-MM-DDTHH:MM:SS.000Z').
 * Never interprets SQLite UTC timestamps as local time.
 */
export function toIsoUtc(input) {
  if (input === null || input === undefined) return null;
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? null : input.toISOString();
  }
  if (typeof input === 'number') {
    const d = new Date(input);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const ms = parseSqliteUtcMs(input);
  if (ms !== null) {
    return new Date(ms).toISOString();
  }
  return null;
}

/**
 * Add an integer number of 24-hour days in UTC to a SQLite UTC timestamp string.
 */
export function addDaysUtc(sqliteUtc, days) {
  const baseMs = parseSqliteUtcMs(sqliteUtc);
  if (baseMs === null) {
    throw new Error(`Invalid UTC timestamp for addition: ${String(sqliteUtc)}`);
  }
  return toSqliteUtc(new Date(baseMs + days * 24 * 60 * 60 * 1000));
}

/**
 * Serialize a database subscription row into a safe client DTO (never exposes token hashes).
 */
export function formatSubscriptionSegment(row) {
  if (!row) return null;
  const productId = row.product_id || row.plan_id || null;
  return {
    id: row.id,
    plan: productId,
    productId,
    planType: row.plan_type || PRODUCT_PLAN_TYPES[productId] || 'FREE',
    status: row.status,
    startDate: row.start_date,
    expireDate: row.expire_date,
    isChainHead: Boolean(row.is_chain_head === 1 || row.is_chain_head === true)
  };
}

/**
 * Compute authoritative Pro entitlement and subscription chain snapshot for a user.
 *
 * A user is Pro ONLY when at least one segment satisfies ALL of:
 * 1. Belongs to the authenticated user (`s.user_id = ?`)
 * 2. `s.status = 'ACTIVE'`
 * 3. `s.start_date <= nowUtc`
 * 4. `s.expire_date > nowUtc` (strict half-open interval `[start_date, expire_date)`)
 * 5. Linked `payments` row exists (`INNER JOIN payments`)
 * 6. Linked payment has `p.status = 'VERIFIED'`
 *
 * Note: `is_chain_head` is a stacking pointer only and NEVER grants Pro on its own.
 */
export async function getAuthoritativeProEntitlement(db, userId, options = {}) {
  const emptyState = {
    isPro: false,
    isActive: false,
    plan: 'FREE',
    expireDate: null,
    activeSubscription: null,
    chainHead: null,
    remainingSubscriptions: []
  };

  if (!db) {
    throw createSubscriptionDbError();
  }

  if (userId === undefined || userId === null) {
    return emptyState;
  }

  const nowUtc = toSqliteUtc(options.now || new Date());

  try {
    // Query verified ACTIVE segments whose expire_date is strictly in the future (includes current + future segments)
    const verifiedRes = await db.prepare(
      `SELECT
         s.id,
         s.user_id,
         s.original_user_id,
         s.payment_id,
         COALESCE(s.product_id, s.plan_id) AS product_id,
         s.plan_id,
         s.plan_type,
         s.status,
         s.start_date,
         s.expire_date,
         s.is_chain_head
       FROM subscriptions AS s
       INNER JOIN payments AS p ON s.payment_id = p.id
       WHERE s.user_id = ?
         AND s.status = 'ACTIVE'
         AND s.start_date IS NOT NULL
         AND s.expire_date IS NOT NULL
         AND s.expire_date > ?
         AND COALESCE(s.product_id, s.plan_id) IN ('BUY_MONTH', 'BUY_YEARS')
         AND p.status = 'VERIFIED'
       ORDER BY s.start_date ASC, s.expire_date ASC, s.id ASC`
    ).bind(userId, nowUtc).all();

    const verifiedRows = verifiedRes.results || [];

    // Identify the explicit chain head (only among ACTIVE verified unexpired rows)
    const chainHeadRow = verifiedRows.find((r) => r.is_chain_head === 1) || null;
    const activeRow = verifiedRows.find(
      (r) => r.start_date <= nowUtc && r.expire_date > nowUtc
    ) || null;

    const remainingSubscriptions = verifiedRows.map(formatSubscriptionSegment);

    if (!activeRow) {
      return {
        isPro: false,
        isActive: false,
        plan: 'FREE',
        expireDate: null,
        activeSubscription: null,
        chainHead: formatSubscriptionSegment(chainHeadRow),
        remainingSubscriptions
      };
    }

    // Compute contiguous verified coverage end starting from the currently active segment
    let effectiveExpireDate = activeRow.expire_date;
    let foundActive = false;
    for (const seg of verifiedRows) {
      if (seg.id === activeRow.id) {
        foundActive = true;
        effectiveExpireDate = seg.expire_date;
        continue;
      }
      if (foundActive && seg.start_date <= effectiveExpireDate && seg.expire_date > effectiveExpireDate) {
        effectiveExpireDate = seg.expire_date;
      }
    }

    const activeProduct = activeRow.product_id || activeRow.plan_id;

    return {
      isPro: true,
      isActive: true,
      plan: activeProduct,
      expireDate: effectiveExpireDate,
      activeSubscription: formatSubscriptionSegment(activeRow),
      chainHead: formatSubscriptionSegment(chainHeadRow),
      remainingSubscriptions
    };
  } catch (err) {
    console.error('Error computing authoritative Pro entitlement:', err?.message || err);
    throw createSubscriptionDbError(err);
  }
}

/**
 * Find the current eligible chain head for appending a new verified purchase.
 */
export async function findEligibleChainHead(db, userId, nowUtc) {
  return db.prepare(
    `SELECT s.id, s.start_date, s.expire_date, s.is_chain_head,
            COALESCE(s.product_id, s.plan_id) AS product_id
     FROM subscriptions AS s
     INNER JOIN payments AS p ON s.payment_id = p.id
     WHERE s.user_id = ?
       AND s.is_chain_head = 1
       AND s.status = 'ACTIVE'
       AND s.expire_date IS NOT NULL
       AND s.expire_date > ?
       AND COALESCE(s.product_id, s.plan_id) IN ('BUY_MONTH', 'BUY_YEARS')
       AND p.status = 'VERIFIED'
     LIMIT 1`
  ).bind(userId, nowUtc).first();
}

/**
 * Reconcile chain head pointer for a user after refund or revocation without altering dates
 * or revoking later verified successor segments.
 */
export async function reconcileChainHead(db, userId, nowUtc = toSqliteUtc()) {
  if (userId === undefined || userId === null) {
    return null;
  }

  // If an eligible ACTIVE + VERIFIED unexpired segment already holds is_chain_head = 1, keep it.
  const currentValidHead = await findEligibleChainHead(db, userId, nowUtc);
  if (currentValidHead) {
    return currentValidHead;
  }

  // Otherwise promote nearest eligible predecessor (ACTIVE, unexpired, linked VERIFIED payment).
  const candidate = await db.prepare(
    `SELECT s.id, s.start_date, s.expire_date, COALESCE(s.product_id, s.plan_id) AS product_id
     FROM subscriptions AS s
     INNER JOIN payments AS p ON s.payment_id = p.id
     WHERE s.user_id = ?
       AND s.status = 'ACTIVE'
       AND s.expire_date IS NOT NULL
       AND s.expire_date > ?
       AND COALESCE(s.product_id, s.plan_id) IN ('BUY_MONTH', 'BUY_YEARS')
       AND p.status = 'VERIFIED'
     ORDER BY s.expire_date DESC, s.id DESC
     LIMIT 1`
  ).bind(userId, nowUtc).first();

  if (!candidate) {
    await db.prepare(
      `UPDATE subscriptions SET is_chain_head = 0, updated_at = ? WHERE user_id = ? AND is_chain_head = 1`
    ).bind(nowUtc, userId).run();
    return null;
  }

  await db.batch([
    db.prepare(
      `UPDATE subscriptions SET is_chain_head = 0, updated_at = ?
       WHERE user_id = ? AND is_chain_head = 1 AND id != ?`
    ).bind(nowUtc, userId, candidate.id),
    db.prepare(
      `UPDATE subscriptions SET is_chain_head = 1, updated_at = ?
       WHERE id = ?`
    ).bind(nowUtc, candidate.id)
  ]);

  return db.prepare(
    `SELECT id, user_id, original_user_id, payment_id, product_id, plan_id, plan_type, status, start_date, expire_date, is_chain_head
     FROM subscriptions WHERE id = ?`
  ).bind(candidate.id).first();
}

/**
 * Transition an existing verified purchase/payment to REFUNDED or REVOKED.
 *
 * Preserves audit history, leaves historical start_date/expire_date untouched,
 * does NOT cascade-revoke later verified successor segments, and reconciles
 * the chain head to the nearest eligible predecessor if the refunded segment was head.
 */
export async function applyRefundOrRevocation(db, {
  paymentId = null,
  purchaseTokenHash = null,
  targetStatus = 'REFUNDED',
  reason = null,
  now = new Date()
}) {
  if (targetStatus !== 'REFUNDED' && targetStatus !== 'REVOKED') {
    const err = new Error('Invalid revocation status');
    err.statusCode = 400;
    throw err;
  }

  const nowUtc = toSqliteUtc(now);
  const payment = paymentId !== null
    ? await db.prepare('SELECT * FROM payments WHERE id = ?').bind(paymentId).first()
    : purchaseTokenHash
      ? await db.prepare('SELECT * FROM payments WHERE purchase_token_hash = ?').bind(purchaseTokenHash).first()
      : null;

  if (!payment) {
    const err = new Error('Payment record not found');
    err.statusCode = 404;
    throw err;
  }

  const refundedAt = targetStatus === 'REFUNDED' ? nowUtc : payment.refunded_at;
  const revokedAt = targetStatus === 'REVOKED' ? nowUtc : payment.revoked_at;

  // Atomically update payment and its directly linked subscription only (never touch successors or dates)
  await db.batch([
    db.prepare(
      `UPDATE payments
       SET status = ?,
           refunded_at = ?,
           revoked_at = ?,
           revocation_reason = COALESCE(?, revocation_reason),
           updated_at = ?
       WHERE id = ?`
    ).bind(targetStatus, refundedAt, revokedAt, reason, nowUtc, payment.id),
    db.prepare(
      `UPDATE subscriptions
       SET status = ?,
           is_chain_head = 0,
           refunded_at = ?,
           revoked_at = ?,
           revocation_reason = COALESCE(?, revocation_reason),
           updated_at = ?
       WHERE payment_id = ?`
    ).bind(targetStatus, refundedAt, revokedAt, reason, nowUtc, payment.id)
  ]);

  let promotedHead = null;
  if (payment.user_id !== null && payment.user_id !== undefined) {
    promotedHead = await reconcileChainHead(db, payment.user_id, nowUtc);
  }

  const updatedPayment = await db.prepare('SELECT * FROM payments WHERE id = ?').bind(payment.id).first();
  const updatedSub = await db.prepare('SELECT * FROM subscriptions WHERE payment_id = ?').bind(payment.id).first();

  return {
    payment: updatedPayment,
    subscription: updatedSub,
    promotedChainHead: formatSubscriptionSegment(promotedHead)
  };
}
