/**
 * Auth Middleware for Cloudflare Worker
 * Validates Bearer JWT tokens, active server-side sessions, and non-deleted user accounts.
 * Never bypasses session validation on database errors.
 */

import { isValidSecret, verifyToken, hashToken } from '../services/auth.js';
import { parseSqliteUtcMs } from '../services/subscription.js';

function authError(error, status = 401, code = undefined) {
  return {
    authenticated: false,
    response: new Response(JSON.stringify({
      success: false,
      ...(code ? { code } : {}),
      error
    }), {
      status,
      headers: { 'Content-Type': 'application/json' }
    })
  };
}

export async function authenticateToken(request, env) {
  if (!isValidSecret(env?.JWT_SECRET)) {
    return authError('پیکربندی احراز هویت سرور ناقص یا نامعتبر است.', 503, 'AUTH_MISCONFIGURED');
  }

  if (!env?.DB) {
    return authError('سرویس پایگاه داده موقتاً در دسترس نیست.', 503, 'AUTH_DB_UNAVAILABLE');
  }

  const authHeader = request.headers.get('Authorization') || request.headers.get('authorization');

  if (!authHeader) {
    return authError('توکن احراز هویت ارسال نشده است.', 401);
  }

  const parts = authHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
    return authError('فرمت توکن احراز هویت نامعتبر است.', 401);
  }

  const token = parts[1].trim();
  const decoded = await verifyToken(token, env.JWT_SECRET);

  if (!decoded || !decoded.id) {
    return authError('نشست کاربری شما نامعتبر یا منقضی شده است. لطفاً مجدداً وارد شوید.', 401);
  }

  let tokenHash;
  let sessionRow;
  try {
    tokenHash = await hashToken(token);
    sessionRow = await env.DB.prepare(
      `SELECT
         s.id AS session_id,
         s.user_id,
         s.expires_at,
         s.revoked_at,
         u.id AS u_id,
         u.email,
         u.name,
         u.deleted_at,
         u.registration_state
       FROM sessions AS s
       INNER JOIN users AS u ON u.id = s.user_id
       WHERE s.token_hash = ?
       LIMIT 1`
    ).bind(tokenHash).first();
  } catch (err) {
    console.error('Session validation database error:', err?.message || err);
    return authError('سرویس احراز هویت موقتاً با خطا مواجه شد. لطفاً لحظاتی دیگر تلاش کنید.', 503, 'AUTH_DB_ERROR');
  }

  if (!sessionRow) {
    return authError('نشست کاربری شما نامعتبر یا منقضی شده است. لطفاً مجدداً وارد شوید.', 401);
  }

  if (sessionRow.user_id !== decoded.id || sessionRow.u_id !== decoded.id) {
    return authError('نشست کاربری شما نامعتبر یا منقضی شده است. لطفاً مجدداً وارد شوید.', 401);
  }

  if (sessionRow.revoked_at !== null && sessionRow.revoked_at !== undefined) {
    return authError('نشست کاربری شما خاتمه یافته است. لطفاً مجدداً وارد شوید.', 401);
  }

  const expiresAtMs = parseSqliteUtcMs(sessionRow.expires_at);
  if (expiresAtMs === null || expiresAtMs <= Date.now()) {
    return authError('نشست کاربری شما منقضی شده است. لطفاً مجدداً وارد شوید.', 401);
  }

  if (sessionRow.deleted_at !== null && sessionRow.deleted_at !== undefined) {
    return authError('حساب کاربری غیرفعال یا حذف شده است.', 401);
  }

  if (sessionRow.registration_state !== 'ACTIVE') {
    return authError('فرآیند ثبت‌نام حساب کاربری تکمیل نشده است.', 401);
  }

  return {
    authenticated: true,
    user: {
      ...decoded,
      id: sessionRow.u_id,
      email: sessionRow.email,
      name: sessionRow.name
    },
    sessionId: sessionRow.session_id,
    tokenHash
  };
}
