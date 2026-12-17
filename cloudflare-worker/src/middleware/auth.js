/**
 * Auth Middleware for Cloudflare Worker
 * Validates Bearer JWT tokens on protected routes
 */

import { isValidSecret, verifyToken } from '../services/auth.js';

export async function authenticateToken(request, env) {
  if (!isValidSecret(env?.JWT_SECRET)) {
    return {
      authenticated: false,
      response: new Response(JSON.stringify({
        success: false,
        error: 'پیکربندی احراز هویت سرور ناقص یا نامعتبر است.'
      }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' }
      })
    };
  }

  const authHeader = request.headers.get('Authorization') || request.headers.get('authorization');
  
  if (!authHeader) {
    return {
      authenticated: false,
      response: new Response(JSON.stringify({
        success: false,
        error: 'توکن احراز هویت ارسال نشده است.'
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      })
    };
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return {
      authenticated: false,
      response: new Response(JSON.stringify({
        success: false,
        error: 'فرمت توکن احراز هویت نامعتبر است.'
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      })
    };
  }

  const token = parts[1].trim();
  const decoded = await verifyToken(token, env.JWT_SECRET);

  if (!decoded || !decoded.id) {
    return {
      authenticated: false,
      response: new Response(JSON.stringify({
        success: false,
        error: 'نشست کاربری شما نامعتبر یا منقضی شده است. لطفاً مجدداً وارد شوید.'
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      })
    };
  }

  return {
    authenticated: true,
    user: decoded
  };
}
