/**
 * Auth Service for Cloudflare Worker
 * Uses native Web Crypto API for secure PBKDF2 password hashing, SHA-256 token hashing,
 * and strict HS256 JWT generation/verification.
 */

export const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 3600;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;
const HEX_32_REGEX = /^[0-9a-f]{32}$/i;
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;

// Cached per-isolate dummy PBKDF2 hash used to equalize work for unknown/deleted emails.
let cachedDummyPasswordHash = null;

// Helper: Base64Url encode/decode
function base64UrlEncode(str) {
  const bytes = typeof str === 'string' ? new TextEncoder().encode(str) : new Uint8Array(str);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlDecode(str) {
  if (typeof str !== 'string' || !str || !BASE64URL_REGEX.test(str)) {
    throw new Error('Invalid base64url segment');
  }
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Compute lowercase 64-char SHA-256 hex digest of a string.
 */
export async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value ?? ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Hash a bearer session token for storage/lookup in `sessions.token_hash`.
 */
export async function hashToken(token) {
  return sha256Hex(token);
}

/**
 * Constant-time string comparison to reduce timing side channels.
 */
export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const maxLen = Math.max(a.length, b.length);
  let mismatch = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const codeA = i < a.length ? a.charCodeAt(i) : 0;
    const codeB = i < b.length ? b.charCodeAt(i) : 0;
    mismatch |= codeA ^ codeB;
  }
  return mismatch === 0;
}

/**
 * Hash password using PBKDF2-SHA256 (100,000 iterations, 16-byte random salt per user)
 */
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const hashBuffer = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: 100000,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  );

  const saltHex = Array.from(salt).map(b => b.toString(16).padStart(2, '0')).join('');
  const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
  return `pbkdf2:${saltHex}:${hashHex}`;
}

/**
 * Verify password against stored PBKDF2 hash using timing-safe comparison
 */
export async function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }

  // Handle PBKDF2 format strictly
  if (storedHash.startsWith('pbkdf2:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const saltHex = parts[1];
    const targetHashHex = parts[2].toLowerCase();

    if (!HEX_32_REGEX.test(saltHex) || !HEX_64_REGEX.test(targetHashHex)) {
      return false;
    }

    const match = saltHex.match(/.{2}/g);
    if (!match || match.length !== 16) return false;

    const salt = new Uint8Array(match.map(byte => parseInt(byte, 16)));
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const hashBuffer = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt,
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      256
    );
    const computedHashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
    return timingSafeEqual(computedHashHex, targetHashHex);
  }

  return false;
}

/**
 * Perform a dummy PBKDF2 verification using the existing password-hashing path
 * so unknown or soft-deleted emails do not bypass password-hashing cost.
 */
export async function verifyDummyPassword(password) {
  if (!cachedDummyPasswordHash) {
    const randomSeed = typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16))).map((b) => b.toString(16).padStart(2, '0')).join('');
    cachedDummyPasswordHash = await hashPassword(randomSeed);
  }
  const safeInput = typeof password === 'string' && password.length > 0 ? password : 'dummy';
  await verifyPassword(safeInput, cachedDummyPasswordHash);
  return false;
}

const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'bigi_gpt_super_secret_jwt_key_2026_production',
  'bigi_gpt_default_jwt_secret_change_in_production',
  'test_mock_key',
  'your_groq_api_key_here',
  'your_jwt_secret_here',
  'your_admin_secret_here',
  'change_me',
  'changeme',
  'placeholder',
  'replace_me'
]);

/**
 * Validate that a secret/credential is present, non-empty, and not a known placeholder.
 */
export function isValidSecret(secret) {
  if (typeof secret !== 'string') return false;
  const trimmed = secret.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (KNOWN_PLACEHOLDER_SECRETS.has(lower)) return false;
  if (/^your_[a-z0-9_]+_here$/i.test(trimmed)) return false;
  return true;
}

/**
 * Resolve a required server secret or throw a 503 configuration error without leaking its value.
 */
export function requireValidSecret(secret, secretName = 'SECRET') {
  if (!isValidSecret(secret)) {
    const error = new Error(`پیکربندی امنیتی سرور (${secretName}) ناقص یا نامعتبر است.`);
    error.code = 'SERVER_SECRET_MISCONFIGURED';
    error.statusCode = 503;
    throw error;
  }
  return secret.trim();
}

function generateJti() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Generate a signed JWT token using HMAC-SHA256 with a cryptographically random unique `jti`.
 */
export async function generateToken(payload, secret, expiresInSeconds = DEFAULT_SESSION_TTL_SECONDS, options = {}) {
  const rawSecret = requireValidSecret(secret, 'JWT_SECRET');
  if (!isPlainObject(payload)) {
    throw new Error('JWT payload must be a plain object');
  }
  if (!Number.isSafeInteger(payload.id) || payload.id <= 0) {
    throw new Error('JWT payload.id must be a positive safe integer');
  }
  if (typeof expiresInSeconds !== 'number' || !Number.isInteger(expiresInSeconds) || expiresInSeconds <= 0) {
    throw new Error('JWT expiresInSeconds must be a positive integer');
  }

  const enc = new TextEncoder();
  const secretKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(rawSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const header = { alg: 'HS256', typ: 'JWT' };
  const rawNowMs = typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs) && options.nowMs > 0
    ? options.nowMs
    : Date.now();
  const now = Math.floor(rawNowMs / 1000);
  const fullPayload = {
    ...payload,
    jti: generateJti(),
    iat: now,
    exp: now + expiresInSeconds
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const dataToSign = `${encodedHeader}.${encodedPayload}`;

  const signature = await crypto.subtle.sign('HMAC', secretKey, enc.encode(dataToSign));
  const encodedSignature = base64UrlEncode(signature);

  return `${dataToSign}.${encodedSignature}`;
}

/**
 * Verify and decode a JWT token using strict HMAC-SHA256 validation.
 * - Requires header.alg === 'HS256' (and header.typ === 'JWT' if present)
 * - Requires valid 32-byte HMAC-SHA256 signature
 * - Requires finite integer `exp` strictly in the future (`exp > now`)
 * - Rejects future `nbf` if present
 * - Requires positive safe integer `id`
 */
export async function verifyToken(token, secret) {
  const rawSecret = requireValidSecret(secret, 'JWT_SECRET');
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null;
  const dataToSign = `${encodedHeader}.${encodedPayload}`;

  try {
    // 1. Strict header validation BEFORE accepting signature algorithm
    const headerJson = new TextDecoder().decode(base64UrlDecode(encodedHeader));
    const header = JSON.parse(headerJson);
    if (!isPlainObject(header)) return null;
    if (header.alg !== 'HS256') return null;
    if (header.typ !== undefined && header.typ !== 'JWT') return null;

    // 2. HMAC-SHA256 signature verification (exact 32-byte digest)
    const signatureBytes = base64UrlDecode(encodedSignature);
    if (signatureBytes.byteLength !== 32) return null;

    const enc = new TextEncoder();
    const secretKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(rawSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const isValid = await crypto.subtle.verify('HMAC', secretKey, signatureBytes, enc.encode(dataToSign));
    if (!isValid) return null;

    // 3. Strict payload claims validation
    const payloadJson = new TextDecoder().decode(base64UrlDecode(encodedPayload));
    const payload = JSON.parse(payloadJson);
    if (!isPlainObject(payload)) return null;

    const now = Math.floor(Date.now() / 1000);

    // Mandatory numeric integer exp strictly in the future
    if (
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      !Number.isInteger(payload.exp) ||
      payload.exp <= now
    ) {
      return null;
    }

    if (payload.nbf !== undefined) {
      if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf) || payload.nbf > now) {
        return null;
      }
    }

    if (payload.iat !== undefined) {
      if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || !Number.isInteger(payload.iat)) {
        return null;
      }
    }

    // Mandatory positive safe integer user ID
    if (typeof payload.id !== 'number' || !Number.isSafeInteger(payload.id) || payload.id <= 0) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}
