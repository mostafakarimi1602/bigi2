/**
 * Myket In-App Billing Verification, Token-Hashing & Atomic Ledger Persistence Service
 *
 * Package Name: com.bigigpt.chr
 * Approved Product SKUs: BUY_MONTH (30 days), BUY_YEARS (365 days)
 */

import { isValidSecret } from './auth.js';
import {
  PRODUCT_DURATIONS_DAYS,
  PRODUCT_PLAN_TYPES,
  toSqliteUtc,
  formatSubscriptionSegment,
  findEligibleChainHead
} from './subscription.js';

export const MYKET_PACKAGE_NAME = 'com.bigigpt.chr';
export const ALLOWED_PRODUCTS = ['BUY_MONTH', 'BUY_YEARS'];

export const SUBSCRIPTION_DURATIONS = {
  BUY_MONTH: '+30 days',
  BUY_YEARS: '+365 days'
};

/**
 * Compute lowercase 64-character hexadecimal SHA-256 hash using Web Crypto API.
 */
export async function hashPurchaseToken(rawPurchaseToken) {
  const clean = typeof rawPurchaseToken === 'string' ? rawPurchaseToken.trim() : '';
  if (!clean) {
    const error = new Error('توکن خرید نامعتبر است.');
    error.code = 'INVALID_TOKEN';
    error.statusCode = 400;
    throw error;
  }
  const bytes = new TextEncoder().encode(clean);
  const digestBuffer = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digestBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function sanitizeVerificationPayload(data) {
  if (!data || typeof data !== 'object') return null;
  const sanitized = {};
  for (const [k, v] of Object.entries(data)) {
    const lower = k.toLowerCase();
    if (lower.includes('token')) continue;
    sanitized[k] = v;
  }
  try {
    return JSON.stringify(sanitized);
  } catch {
    return null;
  }
}

function parseOptionalNonNegInt(value) {
  if (value === undefined || value === null) return null;
  const num = Number(value);
  return Number.isInteger(num) && num >= 0 ? num : null;
}

/**
 * Call official Myket Developer Verification API.
 * Uses products endpoint first and falls back to subscriptions endpoint only on 404.
 */
export async function verifyPurchaseTokenWithMyketApi(productId, rawPurchaseToken, env, options = {}) {
  const cleanProductId = typeof productId === 'string' ? productId.trim() : '';
  const cleanToken = typeof rawPurchaseToken === 'string' ? rawPurchaseToken.trim() : '';

  if (!ALLOWED_PRODUCTS.includes(cleanProductId)) {
    const error = new Error('شناسه محصول نامعتبر است. فقط بسته‌های BUY_MONTH و BUY_YEARS مجاز می‌باشند.');
    error.code = 'INVALID_PRODUCT_ID';
    error.statusCode = 400;
    throw error;
  }

  if (!cleanToken || cleanToken.length < 5) {
    const error = new Error('توکن خرید ارسال نشده یا فرمت آن نامعتبر است.');
    error.code = 'INVALID_TOKEN';
    error.statusCode = 400;
    throw error;
  }

  const accessToken = env?.MYKET_ACCESS_TOKEN;
  if (!isValidSecret(accessToken)) {
    const error = new Error('تنظیمات ارتباط با سرور توسعه‌دهندگان مایکت تنظیم نشده است.');
    error.code = 'MYKET_CREDENTIALS_MISSING';
    error.statusCode = 503;
    throw error;
  }

  const packageName = env?.MYKET_PACKAGE_NAME || MYKET_PACKAGE_NAME;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000;

  const fetchEndpoint = async (resourceType) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const url =
      `https://developer.myket.ir/api/applications/${encodeURIComponent(packageName)}` +
      `/purchases/${resourceType}/${encodeURIComponent(cleanProductId)}/tokens/${encodeURIComponent(cleanToken)}`;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'X-Access-Token': accessToken.trim(),
          'Accept': 'application/json'
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      return response;
    } catch (err) {
      clearTimeout(timer);
      if (err?.name === 'AbortError') {
        const timeoutErr = new Error('زمان انتظار برای تأیید خرید از سرور مایکت به پایان رسید.');
        timeoutErr.code = 'MYKET_TIMEOUT';
        timeoutErr.statusCode = 504;
        throw timeoutErr;
      }
      const netErr = new Error('خطا در برقراری ارتباط با سرور تأیید خرید مایکت.');
      netErr.code = 'MYKET_NETWORK_ERROR';
      netErr.statusCode = 502;
      throw netErr;
    }
  };

  let response = await fetchEndpoint('products');
  if (response.status === 404) {
    response = await fetchEndpoint('subscriptions');
  }

  if (response.status === 401 || response.status === 403) {
    const error = new Error('خطای احراز هویت سرور با سرویس مایکت.');
    error.code = 'MYKET_AUTH_ERROR';
    error.statusCode = 502;
    throw error;
  }

  if (response.status === 404) {
    const error = new Error('اطلاعات خرید در سرورهای مایکت یافت نشد.');
    error.code = 'PURCHASE_NOT_FOUND';
    error.statusCode = 404;
    throw error;
  }

  if (response.status === 429 || response.status >= 500) {
    const error = new Error('سرویس تأیید مایکت موقتاً در دسترس نیست. لطفاً مجدداً تلاش کنید.');
    error.code = 'MYKET_UPSTREAM_UNAVAILABLE';
    error.statusCode = 503;
    throw error;
  }

  if (!response.ok) {
    const error = new Error(`مایکت خرید را تأیید نکرد (کد ${response.status}).`);
    error.code = 'VERIFICATION_FAILED';
    error.statusCode = 400;
    throw error;
  }

  let data;
  try {
    data = await response.json();
  } catch {
    const error = new Error('پاسخ دریافتی از سرور مایکت معتبر نیست.');
    error.code = 'MYKET_MALFORMED_RESPONSE';
    error.statusCode = 502;
    throw error;
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const error = new Error('ساختار پاسخ سرور مایکت نامعتبر است.');
    error.code = 'MYKET_MALFORMED_RESPONSE';
    error.statusCode = 502;
    throw error;
  }

  if (typeof data.purchaseState !== 'number' || !Number.isInteger(data.purchaseState)) {
    const error = new Error('وضعیت خرید در پاسخ سرور مایکت مشخص نیست.');
    error.code = 'MYKET_MALFORMED_RESPONSE';
    error.statusCode = 502;
    throw error;
  }

  const reportedSku = data.sku ?? data.productId;
  if (reportedSku !== undefined && reportedSku !== null && String(reportedSku).trim() !== cleanProductId) {
    const error = new Error('شناسه محصول تأییدشده توسط مایکت با محصول درخواستی مطابقت ندارد.');
    error.code = 'PRODUCT_MISMATCH';
    error.statusCode = 400;
    throw error;
  }

  // Only purchaseState === 0 is a valid verified purchase (1 = Canceled/Incomplete, 2 = Refunded)
  if (data.purchaseState !== 0) {
    const error = new Error('این خرید در مایکت فعال نیست یا لغو/مرجوع شده است.');
    error.code = 'PURCHASE_NOT_ACTIVE';
    error.statusCode = 400;
    throw error;
  }

  const orderId =
    typeof data.orderId === 'string' && data.orderId.trim().length > 0
      ? data.orderId.trim()
      : typeof data.transactionId === 'string' && data.transactionId.trim().length > 0
        ? data.transactionId.trim()
        : null;

  const consumptionState =
    data.consumptionState === 0 || data.consumptionState === 1 ? data.consumptionState : null;

  const purchaseTimeMs = parseOptionalNonNegInt(data.purchaseTime ?? data.purchaseTimeMillis);

  return {
    purchaseState: 0,
    consumptionState,
    purchaseTimeMs,
    orderId,
    verificationPayload: sanitizeVerificationPayload(data)
  };
}

async function resolveExistingTokenOutcome(db, tokenHash, cleanProductId, userId, nowUtc) {
  const existingPayment = await db.prepare(
    `SELECT * FROM payments WHERE purchase_token_hash = ? LIMIT 1`
  ).bind(tokenHash).first();

  const existingSub = await db.prepare(
    `SELECT * FROM subscriptions WHERE purchase_token_hash = ? LIMIT 1`
  ).bind(tokenHash).first();

  if (!existingPayment && !existingSub) {
    return null;
  }

  const ownerOriginalId = existingPayment?.original_user_id ?? existingSub?.original_user_id;
  const ownerCurrentId = existingPayment?.user_id ?? existingSub?.user_id;

  // Cross-user token replay check (never disclose original account info)
  if (ownerOriginalId !== userId || (ownerCurrentId !== null && ownerCurrentId !== userId)) {
    const error = new Error('این توکن خرید قبلاً استفاده شده و متعلق به حساب دیگری است.');
    error.code = 'TOKEN_ALREADY_USED';
    error.statusCode = 409;
    throw error;
  }

  const existingProductId = existingPayment?.product_id || existingSub?.product_id || existingSub?.plan_id;
  if (existingProductId && existingProductId !== cleanProductId) {
    const error = new Error('این توکن خرید قبلاً برای محصول دیگری ثبت شده است.');
    error.code = 'TOKEN_PRODUCT_MISMATCH';
    error.statusCode = 409;
    throw error;
  }

  const payStatus = existingPayment?.status;
  const subStatus = existingSub?.status;
  if (
    payStatus === 'REFUNDED' ||
    payStatus === 'REVOKED' ||
    payStatus === 'REJECTED' ||
    subStatus === 'REFUNDED' ||
    subStatus === 'REVOKED'
  ) {
    const error = new Error('این خرید در سوابق سرور لغو یا مرجوع شده است.');
    error.code = 'PURCHASE_REVOKED_OR_REFUNDED';
    error.statusCode = 409;
    throw error;
  }

  if (payStatus === 'VERIFIED' && existingSub) {
    const chainHead = await findEligibleChainHead(db, userId, nowUtc);
    const segment = formatSubscriptionSegment(existingSub);
    return {
      success: true,
      restored: true,
      productId: cleanProductId,
      plan: cleanProductId,
      expireDate: segment.expireDate,
      subscription: segment,
      segment,
      chainHead: formatSubscriptionSegment(chainHead),
      paymentId: existingPayment.id
    };
  }

  const error = new Error('وضعیت قبلی این تراکنش قابل بازیابی نیست.');
  error.code = 'INVALID_PAYMENT_STATE';
  error.statusCode = 409;
  throw error;
}

async function resolveExistingIdempotencyOutcome(db, userId, effectiveIdempotencyKey, tokenHash, cleanProductId, nowUtc) {
  const existing = await db.prepare(
    `SELECT * FROM purchase_idempotency_keys WHERE original_user_id = ? AND idempotency_key = ? LIMIT 1`
  ).bind(userId, effectiveIdempotencyKey).first();

  if (!existing) return null;

  if (existing.purchase_token_hash !== tokenHash || existing.product_id !== cleanProductId) {
    const error = new Error('کلید یکتای عملیات (Idempotency-Key) قبلاً برای درخواست دیگری استفاده شده است.');
    error.code = 'IDEMPOTENCY_KEY_CONFLICT';
    error.statusCode = 409;
    throw error;
  }

  if (existing.status === 'COMPLETED') {
    const restored = await resolveExistingTokenOutcome(db, tokenHash, cleanProductId, userId, nowUtc);
    if (restored) return restored;
  }

  return null;
}

/**
 * Verify a Myket purchase token, persist payment ledger + chained subscription atomically,
 * or perform an idempotent same-user restore / cross-user replay rejection.
 */
export async function verifyMyketPurchase(productId, purchaseToken, env, db, userId, options = {}) {
  if (!db) {
    const error = new Error('پایگاه داده در دسترس نیست.');
    error.code = 'DATABASE_UNAVAILABLE';
    error.statusCode = 503;
    throw error;
  }

  if (userId === undefined || userId === null) {
    const error = new Error('کاربر احراز هویت نشده است.');
    error.code = 'UNAUTHORIZED';
    error.statusCode = 401;
    throw error;
  }

  const cleanProductId = typeof productId === 'string' ? productId.trim() : '';
  const cleanToken = typeof purchaseToken === 'string' ? purchaseToken.trim() : '';

  if (!cleanProductId || !ALLOWED_PRODUCTS.includes(cleanProductId)) {
    const error = new Error('شناسه محصول نامعتبر است. فقط بسته‌های BUY_MONTH و BUY_YEARS مجاز می‌باشند.');
    error.code = 'INVALID_PRODUCT_ID';
    error.statusCode = 400;
    throw error;
  }

  if (!cleanToken || cleanToken.length < 5) {
    const error = new Error('توکن خرید ارسال نشده یا فرمت آن نامعتبر است.');
    error.code = 'INVALID_TOKEN';
    error.statusCode = 400;
    throw error;
  }

  // Immediately hash the raw purchase token; never store or log rawToken afterward.
  const tokenHash = await hashPurchaseToken(cleanToken);
  const nowUtc = toSqliteUtc(options.now || new Date());

  const providedIdempKey =
    typeof options.idempotencyKey === 'string' && options.idempotencyKey.trim().length > 0
      ? options.idempotencyKey.trim()
      : null;
  const effectiveIdempotencyKey = providedIdempKey || `verify:${cleanProductId}:${tokenHash}`;

  // 1. Pre-check existing token ownership & same-user restore / idempotency before calling Myket
  const existingIdempOutcome = await resolveExistingIdempotencyOutcome(
    db, userId, effectiveIdempotencyKey, tokenHash, cleanProductId, nowUtc
  );
  if (existingIdempOutcome) {
    return existingIdempOutcome;
  }

  const existingTokenOutcome = await resolveExistingTokenOutcome(
    db, tokenHash, cleanProductId, userId, nowUtc
  );
  if (existingTokenOutcome) {
    return existingTokenOutcome;
  }

  // 2. Independently verify with Myket Developer API before creating payment/subscription
  const verifiedMyket = await verifyPurchaseTokenWithMyketApi(cleanProductId, cleanToken, env, options);

  // 3. Atomic D1 batch write (NO BEGIN/COMMIT, NO last_insert_rowid across statements)
  const durationDays = PRODUCT_DURATIONS_DAYS[cleanProductId];
  const durationModifier = `+${durationDays} days`;
  const planType = PRODUCT_PLAN_TYPES[cleanProductId];

  const chainStartExpr = `
    COALESCE(
      (
        SELECT CASE WHEN s_head.expire_date > ? THEN s_head.expire_date ELSE ? END
        FROM subscriptions AS s_head
        INNER JOIN payments AS p_head ON s_head.payment_id = p_head.id
        WHERE s_head.user_id = ?
          AND s_head.is_chain_head = 1
          AND s_head.status = 'ACTIVE'
          AND s_head.expire_date IS NOT NULL
          AND s_head.expire_date > ?
          AND COALESCE(s_head.product_id, s_head.plan_id) IN ('BUY_MONTH', 'BUY_YEARS')
          AND p_head.status = 'VERIFIED'
        LIMIT 1
      ),
      ?
    )
  `;

  try {
    await db.batch([
      // A. Insert VERIFIED payment ledger row (UNIQUE constraints guard token_hash & idempotency_key)
      db.prepare(
        `INSERT INTO payments (
           user_id, original_user_id, subscription_id, product_id,
           purchase_token_hash, myket_transaction_id, idempotency_key,
           amount, currency, status, purchase_state, consumption_state,
           purchase_time_ms, verification_payload, paid_at, verified_at,
           created_at, updated_at
         ) VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, NULL, 'VERIFIED', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        userId,
        userId,
        cleanProductId,
        tokenHash,
        verifiedMyket.orderId,
        effectiveIdempotencyKey,
        verifiedMyket.purchaseState,
        verifiedMyket.consumptionState,
        verifiedMyket.purchaseTimeMs,
        verifiedMyket.verificationPayload,
        nowUtc,
        nowUtc,
        nowUtc,
        nowUtc
      ),

      // B. Insert chained subscription segment (initially is_chain_head = 0 before promoting)
      db.prepare(
        `INSERT INTO subscriptions (
           user_id, original_user_id, payment_id, plan_id, product_id, plan_type,
           purchase_token_hash, status, is_chain_head, start_date, expire_date,
           created_at, updated_at
         )
         SELECT
           ?,
           ?,
           (SELECT id FROM payments WHERE purchase_token_hash = ?),
           ?,
           ?,
           ?,
           ?,
           'ACTIVE',
           0,
           ${chainStartExpr},
           datetime(${chainStartExpr}, '${durationModifier}'),
           ?,
           ?`
      ).bind(
        userId,
        userId,
        tokenHash,
        cleanProductId,
        cleanProductId,
        planType,
        tokenHash,
        nowUtc, nowUtc, userId, nowUtc, nowUtc,
        nowUtc, nowUtc, userId, nowUtc, nowUtc,
        nowUtc,
        nowUtc
      ),

      // C. Clear previous chain head for this user (handles both legacy NULL and non-null token hashes)
      db.prepare(
        `UPDATE subscriptions
         SET is_chain_head = 0, updated_at = ?
         WHERE user_id = ? AND is_chain_head = 1
           AND (purchase_token_hash IS NULL OR purchase_token_hash != ?)`
      ).bind(nowUtc, userId, tokenHash),

      // D. Promote new segment as the single chain head
      db.prepare(
        `UPDATE subscriptions
         SET is_chain_head = 1, updated_at = ?
         WHERE purchase_token_hash = ?`
      ).bind(nowUtc, tokenHash),

      // E. Back-link payments.subscription_id to the created subscription segment
      db.prepare(
        `UPDATE payments
         SET subscription_id = (SELECT id FROM subscriptions WHERE purchase_token_hash = ?),
             updated_at = ?
         WHERE purchase_token_hash = ?`
      ).bind(tokenHash, nowUtc, tokenHash),

      // F. Record idempotency operation identity
      db.prepare(
        `INSERT INTO purchase_idempotency_keys (
           idempotency_key, user_id, original_user_id, product_id, purchase_token_hash,
           payment_id, subscription_id, status, response_status, created_at, updated_at
         ) VALUES (
           ?, ?, ?, ?, ?,
           (SELECT id FROM payments WHERE purchase_token_hash = ?),
           (SELECT id FROM subscriptions WHERE purchase_token_hash = ?),
           'COMPLETED', 200, ?, ?
         )`
      ).bind(
        effectiveIdempotencyKey,
        userId,
        userId,
        cleanProductId,
        tokenHash,
        tokenHash,
        tokenHash,
        nowUtc,
        nowUtc
      )
    ]);
  } catch (dbErr) {
    const msg = String(dbErr?.message || '');
    if (/UNIQUE constraint failed/i.test(msg)) {
      // Concurrent race or duplicate retry: re-read authoritative DB records to classify cleanly.
      const racedIdemp = await resolveExistingIdempotencyOutcome(
        db, userId, effectiveIdempotencyKey, tokenHash, cleanProductId, nowUtc
      );
      if (racedIdemp) return racedIdemp;

      const racedToken = await resolveExistingTokenOutcome(
        db, tokenHash, cleanProductId, userId, nowUtc
      );
      if (racedToken) return racedToken;

      if (verifiedMyket.orderId) {
        const existingTx = await db.prepare(
          `SELECT id, user_id, original_user_id FROM payments WHERE myket_transaction_id = ? LIMIT 1`
        ).bind(verifiedMyket.orderId).first();
        if (existingTx) {
          const txErr = new Error('این شناسه تراکنش قبلاً در سیستم ثبت شده است.');
          txErr.code = 'TRANSACTION_ALREADY_USED';
          txErr.statusCode = 409;
          throw txErr;
        }
      }
    }

    const err = new Error('خطا در ثبت اطلاعات اشتراک و تراکنش در پایگاه داده.');
    err.code = 'PAYMENT_PERSISTENCE_FAILED';
    err.statusCode = 500;
    throw err;
  }

  const createdSub = await db.prepare(
    `SELECT * FROM subscriptions WHERE purchase_token_hash = ? LIMIT 1`
  ).bind(tokenHash).first();
  const createdPayment = await db.prepare(
    `SELECT id FROM payments WHERE purchase_token_hash = ? LIMIT 1`
  ).bind(tokenHash).first();
  const chainHead = await findEligibleChainHead(db, userId, nowUtc);
  const segment = formatSubscriptionSegment(createdSub);

  return {
    success: true,
    restored: false,
    productId: cleanProductId,
    plan: cleanProductId,
    expireDate: segment?.expireDate || null,
    subscription: segment,
    segment,
    chainHead: formatSubscriptionSegment(chainHead),
    paymentId: createdPayment?.id || null
  };
}
