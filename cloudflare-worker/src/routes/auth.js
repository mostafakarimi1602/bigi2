/**
 * Authentication Routes for Cloudflare Worker
 * Audited for Phase 3: Brute-Force Rate Limiting, PBKDF2 Password Hashing, Safe Response Filtering
 */

import { hashPassword, verifyPassword, generateToken, isValidSecret } from '../services/auth.js';
import { authenticateToken } from '../middleware/auth.js';
import { checkRateLimit, getClientIp } from '../middleware/rateLimit.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

    const ip = getClientIp(request);
    const rateOk = await checkRateLimit(env.DB, `reg_${ip}`, 10, 60000);
    if (!rateOk) {
      return jsonResponse({
        success: false,
        error: 'تعداد درخواست‌های ثبت‌نام از سمت شما بیش از حد مجاز است. لطفاً کمی بعد تلاش کنید.'
      }, 429);
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return jsonResponse({ success: false, error: 'فرمت داده‌های ارسالی نامعتبر است.' }, 400);
    }

    const rawName = body.name || body.username || '';
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body.password;

    if (!name || name.length < 2) {
      return jsonResponse({ success: false, error: 'نام کاربر باید حداقل ۲ حرف باشد.' }, 400);
    }

    if (!email || !EMAIL_REGEX.test(email)) {
      return jsonResponse({ success: false, error: 'لطفاً یک ایمیل معتبر وارد کنید.' }, 400);
    }

    if (!password || typeof password !== 'string' || password.length < 6) {
      return jsonResponse({ success: false, error: 'رمز عبور باید حداقل ۶ کاراکتر باشد.' }, 400);
    }

    // Check if user already exists
    const existing = await env.DB.prepare(
      'SELECT id FROM users WHERE email = ?'
    ).bind(email).first();

    if (existing) {
      return jsonResponse({ success: false, error: 'کاربری با این ایمیل قبلاً ثبت‌نام کرده است.' }, 409);
    }

    // Hash password securely (PBKDF2-SHA256, 100,000 iterations, 16-byte random salt)
    const passwordHash = await hashPassword(password);

    // Insert user into D1
    const insertRes = await env.DB.prepare(
      `INSERT INTO users (name, email, password_hash, created_at, updated_at) 
       VALUES (?, ?, ?, datetime('now'), datetime('now'))`
    ).bind(name, email, passwordHash).run();

    const userId = insertRes.meta?.last_row_id;
    const newUser = await env.DB.prepare(
      'SELECT id, name, email, created_at FROM users WHERE id = ?'
    ).bind(userId).first();

    const token = await generateToken({
      id: newUser.id,
      email: newUser.email,
      name: newUser.name
    }, env.JWT_SECRET);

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

    const ip = getClientIp(request);
    const rateOk = await checkRateLimit(env.DB, `login_${ip}`, 15, 60000);
    if (!rateOk) {
      return jsonResponse({
        success: false,
        error: 'تعداد دفعات ورود اشتباه بیش از حد مجاز است. لطفاً چند دقیقه بعد تلاش کنید.'
      }, 429);
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return jsonResponse({ success: false, error: 'فرمت داده‌های ارسالی نامعتبر است.' }, 400);
    }

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body.password;

    if (!email || !password) {
      return jsonResponse({ success: false, error: 'لطفاً ایمیل و رمز عبور را وارد نمایید.' }, 400);
    }

    const user = await env.DB.prepare(
      'SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?'
    ).bind(email).first();

    if (!user) {
      return jsonResponse({ success: false, error: 'ایمیل یا رمز عبور اشتباه است.' }, 401);
    }

    const isMatch = await verifyPassword(password, user.password_hash);
    if (!isMatch) {
      return jsonResponse({ success: false, error: 'ایمیل یا رمز عبور اشتباه است.' }, 401);
    }

    const token = await generateToken({
      id: user.id,
      email: user.email,
      name: user.name
    }, env.JWT_SECRET);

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
      'SELECT id, name, email, created_at FROM users WHERE id = ?'
    ).bind(auth.user.id).first();

    if (!user) {
      return jsonResponse({ success: false, error: 'کاربر یافت نشد.' }, 404);
    }

    return jsonResponse({ success: true, user }, 200);
  }

  // 4. POST /api/auth/logout
  if (path === '/api/auth/logout' && method === 'POST') {
    const auth = await authenticateToken(request, env);
    if (!auth.authenticated) return auth.response;

    return jsonResponse({ success: true, message: 'خروج با موفقیت انجام شد.' }, 200);
  }

  return null;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    }
  });
}
