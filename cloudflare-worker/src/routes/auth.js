/**
 * Authentication Routes for Cloudflare Worker
 *
 * Implements:
 * - Server-side session persistence (`sessions` table storing SHA-256 token hash only)
 * - Session revocation on POST /api/auth/logout
 * - Consistent `deleted_at IS NULL` enforcement across login, middleware, and /api/auth/me
 * - Explicit maximum input length bounds and JSON object type validation
 * - Dummy PBKDF2 verification on unknown or soft-deleted emails
 * - Fail-closed IP + privacy-preserving email-hash rate limiting (503 on storage outage)
 * - Explicit UTC timestamps via `toSqliteUtc`
 */

import {
  DEFAULT_SESSION_TTL_SECONDS,
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
  generateToken,
  hashToken,
  sha256Hex,
  isValidSecret
} from '../services/auth.js';
import { toSqliteUtc } from '../services/subscription.js';
import { authenticateToken } from '../middleware/auth.js';
import { checkRateLimit, getClientIp } from '../middleware/rateLimit.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const MAX_NAME_LENGTH = 100;
export const MAX_EMAIL_LENGTH = 254;
export const MIN_PASSWORD_LENGTH = 6;
export const MAX_PASSWORD_LENGTH = 128;
export const PENDING_REGISTRATION_TTL_MINUTES = 15;

async function createPersistedSession(db, userId, token, ttlSeconds = DEFAULT_SESSION_TTL_SECONDS, nowMs = Date.now()) {
  const alignedSec = Math.floor(nowMs / 1000);
  const alignedMs = alignedSec * 1000;
  const tokenHash = await hashToken(token);
  const createdAtUtc = toSqliteUtc(new Date(alignedMs));
  const expiresAtUtc = toSqliteUtc(new Date(alignedMs + ttlSeconds * 1000));

  const insertRes = await db.prepare(
    `INSERT INTO sessions (user_id, token_hash, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, NULL)`
  ).bind(userId, tokenHash, createdAtUtc, expiresAtUtc).run();

  const changes = insertRes?.meta?.changes ?? insertRes?.changes ?? 0;
  if (changes !== 1) {
    throw new Error(`Session insert affected ${changes} rows (expected 1)`);
  }

  return { tokenHash, createdAtUtc, expiresAtUtc };
}

/**
 * Atomically persist the initial session and promote a PENDING user to ACTIVE inside one `db.batch()`.
 * If session insertion fails or silently changes 0 rows, the `CASE` branch emits `'__ABORT_NO_SESSION__'`,
 * violating the `CHECK (registration_state IN ('PENDING', 'ACTIVE'))` constraint and rolling back
 * both statements inside SQLite/D1.
 */
async function activateRegistrationWithSession(db, userId, token, ttlSeconds = DEFAULT_SESSION_TTL_SECONDS, nowMs = Date.now()) {
  const alignedSec = Math.floor(nowMs / 1000);
  const alignedMs = alignedSec * 1000;
  const tokenHash = await hashToken(token);
  const createdAtUtc = toSqliteUtc(new Date(alignedMs));
  const expiresAtUtc = toSqliteUtc(new Date(alignedMs + ttlSeconds * 1000));

  const batchResults = await db.batch([
    db.prepare(
      `INSERT INTO sessions (user_id, token_hash, created_at, expires_at, revoked_at)
       SELECT ?, ?, ?, ?, NULL
       WHERE EXISTS (
         SELECT 1 FROM users
         WHERE id = ? AND deleted_at IS NULL AND registration_state = 'PENDING'
       )`
    ).bind(userId, tokenHash, createdAtUtc, expiresAtUtc, userId),
    db.prepare(
      `UPDATE users
       SET registration_state = CASE
             WHEN EXISTS (
               SELECT 1 FROM sessions
               WHERE user_id = ? AND token_hash = ? AND revoked_at IS NULL
             ) THEN 'ACTIVE'
             ELSE '__ABORT_NO_SESSION__'
           END,
           registration_expires_at = NULL,
           updated_at = ?
       WHERE id = ? AND deleted_at IS NULL AND registration_state = 'PENDING'`
    ).bind(userId, tokenHash, createdAtUtc, userId)
  ]);

  if (!Array.isArray(batchResults) || batchResults.length !== 2) {
    throw new Error('Unexpected batch result length during registration activation');
  }

  const sessionChanges = batchResults[0]?.meta?.changes ?? batchResults[0]?.changes ?? 0;
  const userChanges = batchResults[1]?.meta?.changes ?? batchResults[1]?.changes ?? 0;

  if (sessionChanges !== 1 || userChanges !== 1) {
    throw new Error(`Registration activation incomplete (session=${sessionChanges}, user=${userChanges})`);
  }

  return { tokenHash, createdAtUtc, expiresAtUtc };
}

/**
 * Compensating cleanup for a brand-new PENDING user created during register when activation fails.
 * Guarded so it can NEVER remove an ACTIVE account or any account with sessions, payments, or subscriptions.
 */
async function rollbackOrphanRegisteredUser(db, userId) {
  if (!db || !userId) return;
  try {
    await db.prepare(
      `DELETE FROM users
       WHERE id = ?
         AND registration_state = 'PENDING'
         AND deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM sessions WHERE user_id = ?)
         AND NOT EXISTS (SELECT 1 FROM payments WHERE original_user_id = ?)
         AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE original_user_id = ?)`
    ).bind(userId, userId, userId, userId).run();
  } catch (cleanupErr) {
    console.error('Failed to roll back PENDING registration user:', cleanupErr?.message || cleanupErr);
  }
}

async function enforceAuthRateLimit(db, key, limit, windowMs, exceededMessage) {
  try {
    const ok = await checkRateLimit(db, key, limit, windowMs, { failClosed: true });
    if (!ok) {
      return jsonResponse({ success: false, error: exceededMessage }, 429);
    }
    return null;
  } catch (err) {
    if (err?.code === 'RATE_LIMIT_UNAVAILABLE') {
      return jsonResponse({
        success: false,
        code: 'RATE_LIMIT_UNAVAILABLE',
        error: 'سرویس موقتاً در دسترس نیست. لطفاً کمی بعد تلاش کنید.'
      }, 503);
    }
    throw err;
  }
}

export async function handleAuthRoutes(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  // 1. POST /api/auth/register
  if (path === '/api/auth/register' && method === 'POST') {
    if (!isValidSecret(env?.JWT_SECRET)) {
      return jsonResponse({
        success: false,
        error: 'پیکربندی احراز هویت سرور ناقص یا نامعتبر است.'
      }, 503);
    }

    if (!env?.DB) {
      return jsonResponse({
        success: false,
        code: 'DATABASE_UNAVAILABLE',
        error: 'سرویس پایگاه داده موقتاً در دسترس نیست.'
      }, 503);
    }

    const ip = getClientIp(request);
    const ipLimitRes = await enforceAuthRateLimit(
      env.DB,
      `reg_ip_${ip}`,
      10,
      60000,
      'تعداد درخواست‌های ثبت‌نام از سمت شما بیش از حد مجاز است. لطفاً کمی بعد تلاش کنید.'
    );
    if (ipLimitRes) return ipLimitRes;

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, error: 'فرمت داده‌های ارسالی نامعتبر است.' }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ success: false, error: 'فرمت داده‌های ارسالی نامعتبر است.' }, 400);
    }

    const rawName = body.name ?? body.username ?? '';
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body.password;

    if (!name || name.length < 2) {
      return jsonResponse({ success: false, error: 'نام کاربر باید حداقل ۲ حرف باشد.' }, 400);
    }
    if (name.length > MAX_NAME_LENGTH) {
      return jsonResponse({ success: false, error: `نام کاربر نباید بیشتر از ${MAX_NAME_LENGTH} کاراکتر باشد.` }, 400);
    }

    if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
      return jsonResponse({ success: false, error: 'لطفاً یک ایمیل معتبر وارد کنید.' }, 400);
    }

    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      return jsonResponse({ success: false, error: `رمز عبور باید حداقل ${MIN_PASSWORD_LENGTH} کاراکتر باشد.` }, 400);
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      return jsonResponse({ success: false, error: `رمز عبور نباید بیشتر از ${MAX_PASSWORD_LENGTH} کاراکتر باشد.` }, 400);
    }

    // Privacy-preserving email-hash + IP rate limit
    const emailHash = (await sha256Hex(email)).slice(0, 16);
    const acctLimitRes = await enforceAuthRateLimit(
      env.DB,
      `reg_acct_${ip}_${emailHash}`,
      5,
      60000,
      'تعداد درخواست‌های ثبت‌نام برای این ایمیل بیش از حد مجاز است. لطفاً کمی بعد تلاش کنید.'
    );
    if (acctLimitRes) return acctLimitRes;

    // Check if any account (active or soft-deleted) already holds this email.
    // Soft-deleted rows keep their email reserved (returning the same generic 409)
    // to prevent account takeover and preserve financial audit linkages.
    const existing = await env.DB.prepare(
      'SELECT id, deleted_at FROM users WHERE email = ?'
    ).bind(email).first();

    if (existing) {
      return jsonResponse({ success: false, error: 'کاربری با این ایمیل قبلاً ثبت‌نام کرده است.' }, 409);
    }

    // Hash password securely (PBKDF2-SHA256, 100,000 iterations, 16-byte random salt)
    const passwordHash = await hashPassword(password);
    const issuedAtMs = Math.floor(Date.now() / 1000) * 1000;
    const nowUtc = toSqliteUtc(new Date(issuedAtMs));
    const pendingExpiresAtUtc = toSqliteUtc(new Date(issuedAtMs + PENDING_REGISTRATION_TTL_MINUTES * 60 * 1000));

    // Step 1: Insert user in non-authenticatable PENDING state.
    // An unauthenticated caller can never claim an existing PENDING row using email alone (returns 409).
    let insertRes;
    try {
      insertRes = await env.DB.prepare(
        `INSERT INTO users (name, email, password_hash, registration_state, registration_expires_at, created_at, updated_at)
         VALUES (?, ?, ?, 'PENDING', ?, ?, ?)`
      ).bind(name, email, passwordHash, pendingExpiresAtUtc, nowUtc, nowUtc).run();
    } catch (err) {
      if (String(err?.message || '').toLowerCase().includes('unique')) {
        return jsonResponse({ success: false, error: 'کاربری با این ایمیل قبلاً ثبت‌نام کرده است.' }, 409);
      }
      throw err;
    }

    const userId = insertRes.meta?.last_row_id;
    const newUser = await env.DB.prepare(
      `SELECT id, name, email, created_at
       FROM users
       WHERE id = ? AND deleted_at IS NULL AND registration_state = 'PENDING'`
    ).bind(userId).first();

    if (!newUser) {
      await rollbackOrphanRegisteredUser(env.DB, userId);
      return jsonResponse({
        success: false,
        code: 'AUTH_DB_ERROR',
        error: 'خطا در ایجاد حساب کاربری. لطفاً دوباره تلاش کنید.'
      }, 503);
    }

    const token = await generateToken({
      id: newUser.id,
      email: newUser.email,
      name: newUser.name
    }, env.JWT_SECRET, DEFAULT_SESSION_TTL_SECONDS, { nowMs: issuedAtMs });

    // Step 2: Atomically persist session token_hash and promote user from PENDING -> ACTIVE.
    try {
      await activateRegistrationWithSession(env.DB, newUser.id, token, DEFAULT_SESSION_TTL_SECONDS, issuedAtMs);
    } catch (err) {
      console.error('Failed to activate registration session atomically:', err?.message || err);
      await rollbackOrphanRegisteredUser(env.DB, newUser.id);
      return jsonResponse({
        success: false,
        code: 'SESSION_CREATE_FAILED',
        error: 'ایجاد نشست کاربری موقتاً با خطا مواجه شد. لطفاً دوباره تلاش کنید.'
      }, 503);
    }

    return jsonResponse({
      success: true,
      message: 'ثبت‌نام با موفقیت انجام شد.',
      token,
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        created_at: newUser.created_at
      }
    }, 201);
  }

  // 2. POST /api/auth/login
  if (path === '/api/auth/login' && method === 'POST') {
    if (!isValidSecret(env?.JWT_SECRET)) {
      return jsonResponse({
        success: false,
        error: 'پیکربندی احراز هویت سرور ناقص یا نامعتبر است.'
      }, 503);
    }

    if (!env?.DB) {
      return jsonResponse({
        success: false,
        code: 'DATABASE_UNAVAILABLE',
        error: 'سرویس پایگاه داده موقتاً در دسترس نیست.'
      }, 503);
    }

    const ip = getClientIp(request);
    const ipLimitRes = await enforceAuthRateLimit(
      env.DB,
      `login_ip_${ip}`,
      15,
      60000,
      'تعداد دفعات ورود اشتباه بیش از حد مجاز است. لطفاً چند دقیقه بعد تلاش کنید.'
    );
    if (ipLimitRes) return ipLimitRes;

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, error: 'فرمت داده‌های ارسالی نامعتبر است.' }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ success: false, error: 'فرمت داده‌های ارسالی نامعتبر است.' }, 400);
    }

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body.password;

    if (!email || typeof password !== 'string' || !password) {
      return jsonResponse({ success: false, error: 'لطفاً ایمیل و رمز عبور را وارد نمایید.' }, 400);
    }

    if (email.length > MAX_EMAIL_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      return jsonResponse({ success: false, error: 'ایمیل یا رمز عبور نامعتبر است.' }, 400);
    }

    // Privacy-preserving email-hash rate limiting (stops both single-IP brute force & distributed stuffing)
    const emailHash = (await sha256Hex(email)).slice(0, 16);
    const acctLimitRes = await enforceAuthRateLimit(
      env.DB,
      `login_acct_${ip}_${emailHash}`,
      10,
      60000,
      'تعداد دفعات ورود اشتباه بیش از حد مجاز است. لطفاً چند دقیقه بعد تلاش کنید.'
    );
    if (acctLimitRes) return acctLimitRes;

    const emailLimitRes = await enforceAuthRateLimit(
      env.DB,
      `login_email_${emailHash}`,
      30,
      60000,
      'تعداد تلاش‌های ورود برای این حساب موقتاً محدود شده است. لطفاً کمی بعد تلاش کنید.'
    );
    if (emailLimitRes) return emailLimitRes;

    const user = await env.DB.prepare(
      'SELECT id, name, email, password_hash, created_at, deleted_at, registration_state FROM users WHERE email = ?'
    ).bind(email).first();

    // Equalize password-hash verification work for unknown, soft-deleted, or PENDING accounts
    if (
      !user ||
      (user.deleted_at !== null && user.deleted_at !== undefined) ||
      user.registration_state !== 'ACTIVE'
    ) {
      await verifyDummyPassword(password);
      return jsonResponse({ success: false, error: 'ایمیل یا رمز عبور اشتباه است.' }, 401);
    }

    const isMatch = await verifyPassword(password, user.password_hash);
    if (!isMatch) {
      return jsonResponse({ success: false, error: 'ایمیل یا رمز عبور اشتباه است.' }, 401);
    }

    const issuedAtMs = Math.floor(Date.now() / 1000) * 1000;
    const token = await generateToken({
      id: user.id,
      email: user.email,
      name: user.name
    }, env.JWT_SECRET, DEFAULT_SESSION_TTL_SECONDS, { nowMs: issuedAtMs });

    try {
      await createPersistedSession(env.DB, user.id, token, DEFAULT_SESSION_TTL_SECONDS, issuedAtMs);
    } catch (err) {
      console.error('Failed to persist session on login:', err?.message || err);
      return jsonResponse({
        success: false,
        code: 'SESSION_CREATE_FAILED',
        error: 'ایجاد نشست کاربری موقتاً با خطا مواجه شد. لطفاً لحظاتی دیگر تلاش کنید.'
      }, 503);
    }

    return jsonResponse({
      success: true,
      message: 'ورود موفقیت‌آمیز بود.',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        created_at: user.created_at
      }
    }, 200);
  }

  // 3. GET /api/auth/me
  if (path === '/api/auth/me' && method === 'GET') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const user = await env.DB.prepare(
      `SELECT id, name, email, created_at
       FROM users
       WHERE id = ? AND deleted_at IS NULL AND registration_state = 'ACTIVE'`
    ).bind(auth.user.id).first();

    if (!user) {
      return jsonResponse({ success: false, error: 'حساب کاربری غیرفعال یا حذف شده است.' }, 401);
    }

    return jsonResponse({ success: true, user }, 200);
  }

  // 4. POST /api/auth/logout
  if (path === '/api/auth/logout' && method === 'POST') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    const revokedAtUtc = toSqliteUtc(new Date());
    try {
      await env.DB.prepare(
        `UPDATE sessions
         SET revoked_at = ?
         WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL`
      ).bind(revokedAtUtc, auth.tokenHash, auth.user.id).run();
    } catch (err) {
      console.error('Failed to revoke session on logout:', err?.message || err);
      return jsonResponse({
        success: false,
        code: 'SESSION_REVOKE_FAILED',
        error: 'خاتمه نشست کاربری موقتاً با خطا مواجه شد. لطفاً دوباره تلاش کنید.'
      }, 503);
    }

    return jsonResponse({ success: true, message: 'خروج با موفقیت انجام شد.' }, 200);
  }

  return null;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json'
    }
  });
}
