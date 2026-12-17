/**
 * Auth Service for Cloudflare Worker
 * Uses native Web Crypto API for secure PBKDF2 password hashing and HS256 JWT tokens.
 * Audited for Phase 3: timing-safe comparison, strict PBKDF2 enforcement, and token validation.
 */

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

/**
 * Constant-time string comparison to prevent timing attacks
 */
export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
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

  // Handle PBKDF2 format
  if (storedHash.startsWith('pbkdf2:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const saltHex = parts[1];
    const targetHashHex = parts[2];

    const match = saltHex.match(/.{1,2}/g);
    if (!match) return false;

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

/**
 * Generate a signed JWT token using HMAC-SHA256
 */
export async function generateToken(payload, secret, expiresInSeconds = 30 * 24 * 3600) {
  const rawSecret = requireValidSecret(secret, 'JWT_SECRET');
  const enc = new TextEncoder();
  const secretKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(rawSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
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
 * Verify and decode a JWT token using HMAC-SHA256
 */
export async function verifyToken(token, secret) {
  const rawSecret = requireValidSecret(secret, 'JWT_SECRET');
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const dataToSign = `${encodedHeader}.${encodedPayload}`;

  try {
    const enc = new TextEncoder();
    const secretKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(rawSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const signatureBytes = base64UrlDecode(encodedSignature);
    const isValid = await crypto.subtle.verify('HMAC', secretKey, signatureBytes, enc.encode(dataToSign));

    if (!isValid) return null;

    const payloadJson = new TextDecoder().decode(base64UrlDecode(encodedPayload));
    const payload = JSON.parse(payloadJson);

    // Check expiration
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp && payload.exp < now) {
      return null;
    }

    return payload;
  } catch (err) {
    return null;
  }
}
