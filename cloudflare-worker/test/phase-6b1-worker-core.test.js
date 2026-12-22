import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.js';
import {
  DEFAULT_SESSION_TTL_SECONDS,
  generateToken,
  verifyToken,
  hashToken,
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
  timingSafeEqual,
  sha256Hex
} from '../src/services/auth.js';
import { authenticateToken } from '../src/middleware/auth.js';
import { checkRateLimit } from '../src/middleware/rateLimit.js';
import {
  LIMITS,
  getRemainingQuota,
  assertQuotaAvailable,
  commitUsageEvent,
  cancelUsageReservation,
  releaseExpiredReservations
} from '../src/services/quota.js';
import { getCampaignDetails } from '../src/services/campaign.js';
import { runScheduledCleanup } from '../src/services/cleanup.js';
import { toSqliteUtc, toIsoUtc } from '../src/services/subscription.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_ROOT = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(WORKER_ROOT, 'migrations');

const SQL_0001 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
const SQL_0002 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0002_d1_staging_schema.sql'), 'utf8');
const SQL_0003 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0003_subscription_ledger_alignment.sql'), 'utf8');
const SQL_0004 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0004_usage_event_reservation_identity.sql'), 'utf8');
const SQL_0005 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0005_user_registration_state.sql'), 'utf8');

function createSqliteD1(sqlite) {
  function createPrepared(query) {
    let params = [];
    const stmt = sqlite.prepare(query);
    const runner = {
      _query: query,
      _stmt: stmt,
      _getParams() {
        return params;
      },
      bind(...args) {
        params = args.map((v) => (v === undefined ? null : v));
        return runner;
      },
      async first(colName) {
        const row = stmt.get(...params);
        if (!row) return null;
        if (colName) return row[colName] ?? null;
        return row;
      },
      async all() {
        return {
          success: true,
          results: stmt.all(...params),
          meta: {}
        };
      },
      async run() {
        const info = stmt.run(...params);
        return {
          success: true,
          meta: {
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0)
          }
        };
      }
    };
    return runner;
  }

  return {
    prepare(query) {
      return createPrepared(query);
    },
    async batch(statements) {
      sqlite.exec('BEGIN;');
      try {
        const results = [];
        for (const s of statements) {
          const info = s._stmt.run(...s._getParams());
          results.push({
            success: true,
            results: [],
            meta: {
              changes: Number(info.changes ?? 0),
              last_row_id: Number(info.lastInsertRowid ?? 0)
            }
          });
        }
        sqlite.exec('COMMIT;');
        return results;
      } catch (err) {
        try {
          sqlite.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }
  };
}

function createMigratedDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SQL_0001);
  sqlite.exec(SQL_0002);
  sqlite.exec('BEGIN;');
  sqlite.exec(SQL_0003);
  sqlite.exec('COMMIT;');
  sqlite.exec('BEGIN;');
  sqlite.exec(SQL_0004);
  sqlite.exec('COMMIT;');
  sqlite.exec('BEGIN;');
  sqlite.exec(SQL_0005);
  sqlite.exec('COMMIT;');
  return { sqlite, db: createSqliteD1(sqlite) };
}

function createBaseEnv(db, overrides = {}) {
  return {
    DB: db,
    ENVIRONMENT: 'staging',
    JWT_SECRET: 'p6b1_jwt_secret_9a8b7c6d5e4f3a2b1c0d9e8f',
    ADMIN_SECRET: 'p6b1_admin_secret_1z2y3x4w5v6u7t8s9r0q',
    GROQ_API_KEY: 'gsk_p6b1_test_key_1234567890abcdef',
    MYKET_ACCESS_TOKEN: 'p6b1_myket_token_abc123',
    MYKET_PACKAGE_NAME: 'com.bigigpt.chr',
    ...overrides
  };
}

function base64Url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signCustomJwt(header, payload, secret) {
  const enc = new TextEncoder();
  const h = base64Url(JSON.stringify(header));
  const p = base64Url(JSON.stringify(payload));
  const data = `${h}.${p}`;
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return `${data}.${base64Url(sig)}`;
}

async function sendRequest(pathname, options = {}, env) {
  const req = new Request(`https://staging-test.local${pathname}`, {
    method: options.method || 'GET',
    headers: {
      'CF-Connecting-IP': options.ip || '203.0.113.10',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const res = await worker.fetch(req, env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function issueSessionToken(sqlite, payload, secret, ttlSeconds = DEFAULT_SESSION_TTL_SECONDS) {
  const token = await generateToken(payload, secret, ttlSeconds);
  const tokenHash = await hashToken(token);
  const nowMs = Date.now();
  sqlite.prepare(
    `INSERT INTO sessions (user_id, token_hash, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, NULL)`
  ).run(
    payload.id,
    tokenHash,
    toSqliteUtc(new Date(nowMs)),
    toSqliteUtc(new Date(nowMs + ttlSeconds * 1000))
  );
  return { token, tokenHash };
}

describe('BIGI GPT Phase 6B-1 — Worker Core Remediation Suite', () => {
  let sqlite;
  let db;
  let env;

  beforeEach(() => {
    const migrated = createMigratedDatabase();
    sqlite = migrated.sqlite;
    db = migrated.db;
    env = createBaseEnv(db);
  });

  afterEach(() => {
    sqlite.close();
  });

  it('AUTH-02: Enforces strict HS256 header, mandatory integer future exp, positive integer id, and unique jti', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const future = nowSec + 3600;

    const t1 = await generateToken({ id: 7, email: 'a@example.com' }, env.JWT_SECRET);
    const t2 = await generateToken({ id: 7, email: 'a@example.com' }, env.JWT_SECRET);
    assert.notEqual(t1, t2);
    const d1 = await verifyToken(t1, env.JWT_SECRET);
    const d2 = await verifyToken(t2, env.JWT_SECRET);
    assert.ok(d1.jti && typeof d1.jti === 'string');
    assert.ok(d2.jti && typeof d2.jti === 'string');
    assert.notEqual(d1.jti, d2.jti);

    // Reject alg=none, HS384, RS256, wrong typ
    const algNone = await signCustomJwt({ alg: 'none', typ: 'JWT' }, { id: 1, exp: future }, env.JWT_SECRET);
    const algHs384 = await signCustomJwt({ alg: 'HS384', typ: 'JWT' }, { id: 1, exp: future }, env.JWT_SECRET);
    const wrongTyp = await signCustomJwt({ alg: 'HS256', typ: 'AT' }, { id: 1, exp: future }, env.JWT_SECRET);
    assert.equal(await verifyToken(algNone, env.JWT_SECRET), null);
    assert.equal(await verifyToken(algHs384, env.JWT_SECRET), null);
    assert.equal(await verifyToken(wrongTyp, env.JWT_SECRET), null);

    // Reject missing exp, string exp, float exp, expired exp, exact now exp
    const missingExp = await signCustomJwt({ alg: 'HS256', typ: 'JWT' }, { id: 1 }, env.JWT_SECRET);
    const strExp = await signCustomJwt({ alg: 'HS256', typ: 'JWT' }, { id: 1, exp: String(future) }, env.JWT_SECRET);
    const floatExp = await signCustomJwt({ alg: 'HS256', typ: 'JWT' }, { id: 1, exp: future + 0.5 }, env.JWT_SECRET);
    const expiredExp = await signCustomJwt({ alg: 'HS256', typ: 'JWT' }, { id: 1, exp: nowSec - 1 }, env.JWT_SECRET);
    const exactNowExp = await signCustomJwt({ alg: 'HS256', typ: 'JWT' }, { id: 1, exp: nowSec }, env.JWT_SECRET);
    assert.equal(await verifyToken(missingExp, env.JWT_SECRET), null);
    assert.equal(await verifyToken(strExp, env.JWT_SECRET), null);
    assert.equal(await verifyToken(floatExp, env.JWT_SECRET), null);
    assert.equal(await verifyToken(expiredExp, env.JWT_SECRET), null);
    assert.equal(await verifyToken(exactNowExp, env.JWT_SECRET), null);

    // Reject invalid user IDs
    const badIds = [0, -5, '1', 1.5, null, undefined];
    for (const badId of badIds) {
      const badTok = await signCustomJwt({ alg: 'HS256', typ: 'JWT' }, { id: badId, exp: future }, env.JWT_SECRET);
      assert.equal(await verifyToken(badTok, env.JWT_SECRET), null);
    }
    await assert.rejects(() => generateToken({ id: 0 }, env.JWT_SECRET));
    await assert.rejects(() => generateToken({ id: '1' }, env.JWT_SECRET));

    // Reject future nbf
    const futureNbf = await signCustomJwt({ alg: 'HS256', typ: 'JWT' }, { id: 1, nbf: nowSec + 120, exp: future }, env.JWT_SECRET);
    assert.equal(await verifyToken(futureNbf, env.JWT_SECRET), null);

    // Constant-time helper
    assert.equal(timingSafeEqual('abc', 'abc'), true);
    assert.equal(timingSafeEqual('abc', 'abd'), false);
    assert.equal(timingSafeEqual('abc', 'abcd'), false);

    // Malformed PBKDF2 stored hash rejected safely
    assert.equal(await verifyPassword('secret123', 'pbkdf2:nothex:nothex'), false);
    assert.equal(await verifyPassword('secret123', 'plain:abc:def'), false);
  });

  it('AUTH-01/03/04: Full session lifecycle (register, login, logout revocation, expiry, missing session row, soft-deleted user)', async () => {
    const reg = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Sara', email: 'sara@example.com', password: 'Password123' }
    }, env);
    assert.equal(reg.status, 201);
    const regToken = reg.json.token;

    // Session stored hashed (never raw JWT)
    const sessionsAfterReg = sqlite.prepare('SELECT user_id, token_hash, revoked_at FROM sessions').all();
    assert.equal(sessionsAfterReg.length, 1);
    assert.equal(sessionsAfterReg[0].token_hash, await hashToken(regToken));
    assert.notEqual(sessionsAfterReg[0].token_hash, regToken);
    assert.equal(sessionsAfterReg[0].revoked_at, null);

    // Active token accesses /api/auth/me
    const meOk = await sendRequest('/api/auth/me', {
      headers: { Authorization: `Bearer ${regToken}` }
    }, env);
    assert.equal(meOk.status, 200);
    assert.equal(meOk.json.user.email, 'sara@example.com');

    // Valid JWT WITHOUT a sessions DB row MUST be rejected with 401
    const orphanJwt = await generateToken({ id: reg.json.user.id, email: 'sara@example.com' }, env.JWT_SECRET);
    const orphanMe = await sendRequest('/api/auth/me', {
      headers: { Authorization: `Bearer ${orphanJwt}` }
    }, env);
    assert.equal(orphanMe.status, 401);

    // Login creates a second distinct session
    const login = await sendRequest('/api/auth/login', {
      method: 'POST',
      body: { email: 'sara@example.com', password: 'Password123' }
    }, env);
    assert.equal(login.status, 200);
    const loginToken = login.json.token;
    assert.notEqual(loginToken, regToken);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get().c, 2);

    // Logout revokes ONLY the current session
    const logout = await sendRequest('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regToken}` }
    }, env);
    assert.equal(logout.status, 200);

    const revokedMe = await sendRequest('/api/auth/me', {
      headers: { Authorization: `Bearer ${regToken}` }
    }, env);
    assert.equal(revokedMe.status, 401);

    const otherActiveMe = await sendRequest('/api/auth/me', {
      headers: { Authorization: `Bearer ${loginToken}` }
    }, env);
    assert.equal(otherActiveMe.status, 200);

    // Expired session row in DB rejected with 401 even though JWT signature is still valid
    sqlite.prepare(`UPDATE sessions SET expires_at = ? WHERE token_hash = ?`).run(
      toSqliteUtc(new Date(Date.now() - 1000)),
      await hashToken(loginToken)
    );
    const expiredSessionMe = await sendRequest('/api/auth/me', {
      headers: { Authorization: `Bearer ${loginToken}` }
    }, env);
    assert.equal(expiredSessionMe.status, 401);

    // Soft-delete user: blocked on middleware, /me, login, and register returns generic 409
    const freshSession = await issueSessionToken(sqlite, { id: reg.json.user.id, email: 'sara@example.com' }, env.JWT_SECRET);
    sqlite.prepare(`UPDATE users SET deleted_at = ? WHERE id = ?`).run(toSqliteUtc(new Date()), reg.json.user.id);

    const delMe = await sendRequest('/api/auth/me', {
      headers: { Authorization: `Bearer ${freshSession.token}` }
    }, env);
    assert.equal(delMe.status, 401);

    const delLogin = await sendRequest('/api/auth/login', {
      method: 'POST',
      body: { email: 'sara@example.com', password: 'Password123' }
    }, env);
    assert.equal(delLogin.status, 401);

    const delRegister = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Sara New', email: 'sara@example.com', password: 'Password123' }
    }, env);
    assert.equal(delRegister.status, 409);
  });

  it('AUTH-04: Session database error fails closed with HTTP 503 (never bypasses)', async () => {
    const hash = await hashPassword('Password123');
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'Ali', 'ali@example.com', ?)`).run(hash);
    const { token } = await issueSessionToken(sqlite, { id: 1, email: 'ali@example.com' }, env.JWT_SECRET);

    const failingDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                throw new Error('SIMULATED_D1_SESSION_OUTAGE');
              }
            };
          }
        };
      }
    };

    const req = new Request('https://staging-test.local/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` }
    });
    const res = await authenticateToken(req, { ...env, DB: failingDb });
    assert.equal(res.authenticated, false);
    assert.equal(res.response.status, 503);
    const body = await res.response.json();
    assert.equal(body.text?.includes('SIMULATED'), undefined);
    assert.equal(JSON.stringify(body).includes('SIMULATED_D1_SESSION_OUTAGE'), false);
  });

  it('PH2-AUTH-05 & PH2-AUTH-07: Input length bounds, dummy password verification, and privacy-preserving email-hash rate limiting', async () => {
    // Reject non-object JSON arrays
    const arrRes = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: ['invalid']
    }, env);
    assert.equal(arrRes.status, 400);

    // Reject oversized name (>100), email (>254), password (>128), and too short password (<6)
    assert.equal((await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'a'.repeat(101), email: 'ok@example.com', password: 'Password123' }
    }, env)).status, 400);

    assert.equal((await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Valid', email: `${'a'.repeat(245)}@example.com`, password: 'Password123' }
    }, env)).status, 400);

    assert.equal((await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Valid', email: 'ok@example.com', password: 'p'.repeat(129) }
    }, env)).status, 400);

    assert.equal((await sendRequest('/api/auth/login', {
      method: 'POST',
      body: { email: 'ok@example.com', password: 'p'.repeat(129) }
    }, env)).status, 400);

    // Valid exact max boundaries succeed (name=100, password=128)
    const boundaryOk = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.20',
      body: { name: 'n'.repeat(100), email: 'boundary@example.com', password: 'p'.repeat(128) }
    }, env);
    assert.equal(boundaryOk.status, 201);

    // Unknown email triggers dummy PBKDF2 verification and returns generic 401
    assert.equal(await verifyDummyPassword('wrongpass'), false);
    const unknownLogin = await sendRequest('/api/auth/login', {
      method: 'POST',
      ip: '203.0.113.30',
      body: { email: 'secret.user@example.com', password: 'WrongPassword1' }
    }, env);
    assert.equal(unknownLogin.status, 401);

    // Verify rate_limits stores privacy-preserving hash prefix, never raw email
    const rateKeys = sqlite.prepare('SELECT rate_key FROM rate_limits').all().map((r) => r.rate_key);
    const expectedHashPrefix = (await sha256Hex('secret.user@example.com')).slice(0, 16);
    assert.equal(rateKeys.some((k) => k.includes('secret.user@example.com')), false);
    assert.equal(rateKeys.some((k) => k.includes(expectedHashPrefix)), true);
  });

  it('AUDIT-SEC-01: Rate limiter fails closed (503) on auth routes and preserves explicit non-auth policy', async () => {
    const brokenDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                throw new Error('RATE_LIMIT_D1_DOWN');
              }
            };
          }
        };
      }
    };

    const brokenEnv = createBaseEnv(brokenDb);
    const loginRes = await sendRequest('/api/auth/login', {
      method: 'POST',
      body: { email: 'a@example.com', password: 'Password123' }
    }, brokenEnv);
    assert.equal(loginRes.status, 503);
    assert.equal(loginRes.json.code, 'RATE_LIMIT_UNAVAILABLE');

    const regRes = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Ali', email: 'a@example.com', password: 'Password123' }
    }, brokenEnv);
    assert.equal(regRes.status, 503);

    // Strict mode throws 503 on missing DB
    await assert.rejects(
      () => checkRateLimit(null, 'k', 10, 60000, { failClosed: true }),
      (e) => e.statusCode === 503 && e.code === 'RATE_LIMIT_UNAVAILABLE'
    );

    // Explicit non-auth policy allows transient pass-through
    assert.equal(await checkRateLimit(brokenDb, 'chat_1', 10, 60000, { failClosed: false }), true);
  });

  it('AUDIT-SEC-02 & PH5C-SEC-01: Safe staging 500 with X-Request-Id and configurable CORS (no wildcard)', async () => {
    const corsEnv = createBaseEnv(db, {
      ENVIRONMENT: 'staging',
      ALLOWED_ORIGINS: 'https://app.bigigpt.ir, *'
    });

    // Native Android (no Origin header): allowed, no Access-Control-Allow-Origin emitted
    const androidHealth = await sendRequest('/api/health', {}, corsEnv);
    assert.equal(androidHealth.status, 200);
    assert.equal(androidHealth.headers.get('Access-Control-Allow-Origin'), null);
    assert.ok(androidHealth.headers.get('X-Request-Id'));

    // Allowed browser origin: reflected exactly + Vary: Origin
    const allowedOriginRes = await sendRequest('/api/health', {
      headers: { Origin: 'https://app.bigigpt.ir' }
    }, corsEnv);
    assert.equal(allowedOriginRes.status, 200);
    assert.equal(allowedOriginRes.headers.get('Access-Control-Allow-Origin'), 'https://app.bigigpt.ir');
    assert.equal(allowedOriginRes.headers.get('Vary'), 'Origin');

    // Disallowed browser origin (even with '*' present in ALLOWED_ORIGINS): rejected on preflight & no ACAO
    const badPreflight = await sendRequest('/api/auth/login', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' }
    }, corsEnv);
    assert.equal(badPreflight.status, 403);
    assert.equal(badPreflight.headers.get('Access-Control-Allow-Origin'), null);

    // Unhandled staging error MUST NOT leak raw error.message
    const explodingDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                throw new Error('TOP_SECRET_SQL_DETAIL_XYZ');
              }
            };
          }
        };
      }
    };
    const errRes = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.55',
      body: { name: 'Crash', email: 'crash@example.com', password: 'Password123' }
    }, createBaseEnv(explodingDb, { ENVIRONMENT: 'staging' }));
    assert.equal(errRes.status, 503);
    assert.equal(errRes.text.includes('TOP_SECRET_SQL_DETAIL_XYZ'), false);

    // Force unhandled 500 via throwing body/db inside register lookup
    const crashLookupDb = {
      prepare(sql) {
        if (sql.includes('INSERT INTO rate_limits')) {
          return {
            bind() {
              return { async first() { return { request_count: 1 }; } };
            }
          };
        }
        return {
          bind() {
            return {
              async first() {
                throw new Error('SENSITIVE_STACK_LEAK_TOKEN_99');
              }
            };
          }
        };
      }
    };
    const crash500 = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.56',
      body: { name: 'Crash', email: 'crash2@example.com', password: 'Password123' }
    }, createBaseEnv(crashLookupDb, { ENVIRONMENT: 'staging' }));
    assert.equal(crash500.status, 500);
    assert.equal(crash500.text.includes('SENSITIVE_STACK_LEAK_TOKEN_99'), false);
    assert.equal(crash500.json.details, undefined);
    assert.ok(crash500.json.requestId);
    assert.equal(crash500.headers.get('X-Request-Id'), crash500.json.requestId);
  });

  it('QUOTA-01/02, NEW-QUOTA-01/02 & NEW-SUB-01: Atomic batch commit rollback on fault, DB errors mapped to 503, bounded per-user release, and isUnlimited flag', async () => {
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'User1', 'u1@example.com', 'pbkdf2:salt:hash')`).run();
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (2, 'User2', 'u2@example.com', 'pbkdf2:salt:hash')`).run();

    // 1. NEW-QUOTA-01: DB failure in assertQuotaAvailable throws 503 QUOTA_DB_ERROR, NOT 429
    const failingQuotaDb = {
      prepare(sql) {
        if (sql.includes('FROM subscriptions')) {
          return { bind() { return { async all() { return { results: [] }; } }; } };
        }
        return {
          bind() {
            return {
              async run() { throw new Error('D1_LOCKED'); },
              async first() { throw new Error('D1_LOCKED'); }
            };
          }
        };
      }
    };
    await assert.rejects(
      () => assertQuotaAvailable(failingQuotaDb, 1, 'chat', env),
      (err) => err.statusCode === 503 && err.code === 'QUOTA_DB_ERROR'
    );

    // 2. NEW-QUOTA-02: releaseExpiredReservations is bounded & user-scoped
    const pastUtc = toSqliteUtc(new Date(Date.now() - 10 * 60 * 1000));
    const insResv = sqlite.prepare(
      `INSERT INTO quota_reservations (reservation_token, user_id, action_type, status, expires_at)
       VALUES (?, ?, 'chat', 'PENDING', ?)`
    );
    for (let i = 0; i < 5; i++) insResv.run(`u1_exp_${i}`, 1, pastUtc);
    for (let i = 0; i < 3; i++) insResv.run(`u2_exp_${i}`, 2, pastUtc);

    const releasedU1 = await releaseExpiredReservations(db, { userId: 1, limit: 2 });
    assert.equal(releasedU1, 2);
    assert.equal(
      sqlite.prepare(`SELECT COUNT(*) AS c FROM quota_reservations WHERE user_id = 1 AND status = 'EXPIRED'`).get().c,
      2
    );
    assert.equal(
      sqlite.prepare(`SELECT COUNT(*) AS c FROM quota_reservations WHERE user_id = 2 AND status = 'PENDING'`).get().c,
      3
    );

    // 3. QUOTA-01: Atomic commit failure rolls back ALL statements and throws 503 QUOTA_COMMIT_FAILED
    const resv = await assertQuotaAvailable(db, 1, 'chat', env);
    const faultDb = {
      ...db,
      async batch(statements) {
        sqlite.exec('BEGIN;');
        try {
          // Run statement 1 (UPDATE quota_reservations -> COMMITTED), then fail before commit
          statements[0]._stmt.run(...statements[0]._getParams());
          throw new Error('INJECTED_PARTIAL_WRITE_FAILURE');
        } catch (e) {
          sqlite.exec('ROLLBACK;');
          throw e;
        }
      }
    };

    await assert.rejects(
      () => commitUsageEvent(faultDb, 1, resv.reservationId, 'chat', false, env),
      (err) => err.statusCode === 503 && err.code === 'QUOTA_COMMIT_FAILED'
    );

    // Reservation MUST still be PENDING, usage_events MUST still be 0, user_usage MUST still be 0
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(resv.reservationId).status,
      'PENDING'
    );
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 0);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM user_usage WHERE user_id = 1`).get().c, 0);

    // Now commit succeeds atomically; replay commit rejects safely and post-commit cancel is a no-op
    const afterCommit = await commitUsageEvent(db, 1, resv.reservationId, 'chat', false, env);
    assert.equal(afterCommit.chatUsed, 1);
    assert.equal(afterCommit.chatRemaining, 99);
    await assert.rejects(
      () => commitUsageEvent(db, 1, resv.reservationId, 'chat', false, env),
      (err) => err.statusCode === 503 && err.code === 'QUOTA_RESERVATION_ALREADY_COMMITTED'
    );
    await cancelUsageReservation(db, 1, resv.reservationId);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);

    // 4. NEW-SUB-01: isUnlimited explicit flag returned on /api/subscription/status alongside legacy 999999
    const { token } = await issueSessionToken(sqlite, { id: 1, email: 'u1@example.com' }, env.JWT_SECRET);
    const freeStatus = await sendRequest('/api/subscription/status', {
      headers: { Authorization: `Bearer ${token}` }
    }, env);
    assert.equal(freeStatus.status, 200);
    assert.equal(freeStatus.json.isUnlimited, false);

    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 1, 1, 'BUY_MONTH', '1111111111111111111111111111111111111111111111111111111111111111', 'VERIFIED')`
    ).run();
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, status, is_chain_head, start_date, expire_date)
       VALUES (1, 1, 1, 1, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', 'ACTIVE', 1, ?, ?)`
    ).run(toSqliteUtc(new Date(Date.now() - 3600 * 1000)), toSqliteUtc(new Date(Date.now() + 25 * 24 * 3600 * 1000)));

    const proStatus = await sendRequest('/api/subscription/status', {
      headers: { Authorization: `Bearer ${token}` }
    }, env);
    assert.equal(proStatus.status, 200);
    assert.equal(proStatus.json.isUnlimited, true);
    assert.equal(proStatus.json.isPro, true);
    assert.equal(proStatus.json.chatRemaining, LIMITS.PRO.CHAT);
  });

  it('NEW-CAMP-01 & B4-RET-01: Tehran Thu/Fri/Sat campaign boundaries (incl. enabled Saturday) & unambiguous UTC ISO timestamps', async () => {
    // Default (FRIDAY_DISCOUNT_ENABLED=false)
    assert.equal(getCampaignDetails(env, { now: new Date('2026-07-02T20:29:59Z') }).fridayDiscountActive, false); // Thu 23:59:59 IRST
    const friStart = getCampaignDetails(env, { now: new Date('2026-07-02T20:30:00Z') }); // Fri 00:00:00 IRST
    assert.equal(friStart.fridayDiscountActive, true);
    assert.equal(friStart.campaign.endsAt, '2026-07-03T20:30:00.000Z');
    assert.equal(getCampaignDetails(env, { now: new Date('2026-07-03T20:30:00Z') }).fridayDiscountActive, false); // Sat 00:00:00 IRST

    // Explicitly enabled on Saturday 2026-07-04 00:00:00 IRST (2026-07-03T20:30:00Z):
    // MUST end at next Friday end = Saturday 2026-07-11 00:00:00 IRST (2026-07-10T20:30:00.000Z), NOT Sunday!
    const enabledEnv = createBaseEnv(db, { FRIDAY_DISCOUNT_ENABLED: 'true' });
    const satEnabled = getCampaignDetails(enabledEnv, { now: new Date('2026-07-03T20:30:00Z') });
    assert.equal(satEnabled.fridayDiscountActive, true);
    assert.equal(satEnabled.campaign.endsAt, '2026-07-10T20:30:00.000Z');

    // toIsoUtc converts SQLite UTC strictly in UTC without local-timezone drift
    assert.equal(toIsoUtc('2026-07-03 20:30:00'), '2026-07-03T20:30:00.000Z');

    // Conversations API returns unambiguous ISO-8601 UTC timestamps ending with 'Z'
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U', 'u@example.com', 'pbkdf2:salt:hash')`).run();
    const { token } = await issueSessionToken(sqlite, { id: 1, email: 'u@example.com' }, env.JWT_SECRET);
    const created = await sendRequest('/api/conversations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { title: 'تست زمان' }
    }, env);
    assert.equal(created.status, 201);
    assert.match(created.json.conversation.last_activity_at, /Z$/);
    assert.match(created.json.conversation.created_at, /Z$/);
    assert.match(created.json.conversation.updated_at, /Z$/);
  });

  it('NEW-CLEAN-01: Bounded cleanup purges old expired/revoked sessions & expired terminal idempotency keys safely', async () => {
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'Clean', 'c@example.com', 'pbkdf2:salt:hash')`).run();
    const now = new Date('2026-10-01T12:00:00Z');
    const nowMs = now.getTime();
    const oldUtc = toSqliteUtc(new Date(nowMs - 8 * 24 * 3600 * 1000));
    const recentUtc = toSqliteUtc(new Date(nowMs - 2 * 24 * 3600 * 1000));
    const futureUtc = toSqliteUtc(new Date(nowMs + 2 * 24 * 3600 * 1000));

    // Sessions: 1 active, 1 recent expired, 1 recent revoked, 1 old expired, 1 old revoked
    sqlite.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at, revoked_at) VALUES (1, 's_active', ?, NULL)`).run(futureUtc);
    sqlite.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at, revoked_at) VALUES (1, 's_recent_exp', ?, NULL)`).run(recentUtc);
    sqlite.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at, revoked_at) VALUES (1, 's_recent_rev', ?, ?)`).run(futureUtc, recentUtc);
    sqlite.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at, revoked_at) VALUES (1, 's_old_exp', ?, NULL)`).run(oldUtc);
    sqlite.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at, revoked_at) VALUES (1, 's_old_rev', ?, ?)`).run(futureUtc, oldUtc);

    // Purchase idempotency keys: 1 IN_PROGRESS (old expires_at), 1 recent COMPLETED, 1 old COMPLETED, 1 old FAILED
    const tokenHash = '2222222222222222222222222222222222222222222222222222222222222222';
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 1, 1, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(tokenHash);

    const insIdemp = sqlite.prepare(
      `INSERT INTO purchase_idempotency_keys (idempotency_key, user_id, original_user_id, product_id, purchase_token_hash, status, expires_at)
       VALUES (?, 1, 1, 'BUY_MONTH', ?, ?, ?)`
    );
    insIdemp.run('k_in_progress_old', tokenHash, 'IN_PROGRESS', oldUtc);
    insIdemp.run('k_completed_recent', tokenHash, 'COMPLETED', recentUtc);
    insIdemp.run('k_completed_old', tokenHash, 'COMPLETED', oldUtc);
    insIdemp.run('k_failed_old', tokenHash, 'FAILED', oldUtc);

    const report = await runScheduledCleanup(env, { now });
    assert.equal(report.sessionsDeleted, 2);
    assert.equal(report.idempotencyKeysDeleted, 2);

    const remainingSessions = sqlite.prepare('SELECT token_hash FROM sessions ORDER BY token_hash').all().map((r) => r.token_hash);
    assert.deepEqual(remainingSessions, ['s_active', 's_recent_exp', 's_recent_rev']);

    const remainingIdemp = sqlite.prepare('SELECT idempotency_key FROM purchase_idempotency_keys ORDER BY idempotency_key').all().map((r) => r.idempotency_key);
    assert.deepEqual(remainingIdemp, ['k_completed_recent', 'k_in_progress_old']);

    // Payments MUST remain completely untouched
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 1);
  });

  it('QUOTA-01 Follow-up: Fault injection for every batch step, zero-row CHECK abort rollback, retry, mismatch, and concurrent commits', async () => {
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'Q1', 'q1@example.com', 'pbkdf2:salt:hash')`).run();
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (2, 'Q2', 'q2@example.com', 'pbkdf2:salt:hash')`).run();

    const fixedNow = '2026-11-01 10:00:00';

    // Helper: run statements inside real SQLite transaction with customizable per-statement hook
    function makeHookedDb(hook) {
      return {
        prepare: db.prepare.bind(db),
        async batch(statements) {
          sqlite.exec('BEGIN;');
          try {
            const results = [];
            for (let i = 0; i < statements.length; i++) {
              const s = statements[i];
              const override = hook(i, s);
              if (override === 'SKIP_SILENT') {
                results.push({ success: true, results: [], meta: { changes: 0, last_row_id: 0 } });
                continue;
              }
              if (override instanceof Error) {
                throw override;
              }
              const info = s._stmt.run(...s._getParams());
              results.push({
                success: true,
                results: [],
                meta: {
                  changes: Number(info.changes ?? 0),
                  last_row_id: Number(info.lastInsertRowid ?? 0)
                }
              });
            }
            sqlite.exec('COMMIT;');
            return results;
          } catch (err) {
            try { sqlite.exec('ROLLBACK;'); } catch { /* ignore */ }
            throw err;
          }
        }
      };
    }

    const assertZeroState = (token) => {
      assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(token).status, 'PENDING');
      assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 0);
      assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM user_usage WHERE user_id = 1`).get().c, 0);
    };

    const resv = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow });

    // 1. Usage event insertion failure (stmt 0 throws)
    await assert.rejects(
      () => commitUsageEvent(makeHookedDb((i) => i === 0 ? new Error('EVENT_INSERT_FAIL') : null), 1, resv.reservationId, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_COMMIT_FAILED'
    );
    assertZeroState(resv.reservationId);

    // 2. Reservation update failure (stmt 1 throws -> rolls back usage_events AND trigger-synced user_usage)
    await assert.rejects(
      () => commitUsageEvent(makeHookedDb((i) => i === 1 ? new Error('RESV_UPDATE_FAIL') : null), 1, resv.reservationId, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_COMMIT_FAILED'
    );
    assertZeroState(resv.reservationId);

    // 3. Silent zero-row conditional insert on statement 0 (usage_events) -> CHECK/trigger abort rolls back!
    await assert.rejects(
      () => commitUsageEvent(makeHookedDb((i) => i === 0 ? 'SKIP_SILENT' : null), 1, resv.reservationId, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_COMMIT_FAILED' && (
        String(e.cause?.message || '').includes('CHECK constraint') ||
        String(e.cause?.message || '').includes('MISSING_USAGE_EVENT_FOR_COMMIT')
      )
    );
    assertZeroState(resv.reservationId);

    // 4. Missing, mismatched user_id, or mismatched action_type reservation -> explicit 503 rejection
    await assert.rejects(
      () => commitUsageEvent(db, 1, 'non_existent_token', 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_NOT_FOUND'
    );
    await assert.rejects(
      () => commitUsageEvent(db, 2, resv.reservationId, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_NOT_FOUND'
    );
    await assert.rejects(
      () => commitUsageEvent(db, 1, resv.reservationId, 'image_analysis', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_MISMATCH'
    );
    assertZeroState(resv.reservationId);

    // 5. Invalid action type rejected safely
    await assert.rejects(
      () => commitUsageEvent(db, 1, resv.reservationId, 'invalid_action', false, env, { now: fixedNow }),
      (e) => e.statusCode === 400 && e.code === 'INVALID_ACTION_TYPE'
    );

    // 6. Retry after failed commits succeeds cleanly + two concurrent attempts never double-charge (exactly one wins)
    const settled = await Promise.allSettled([
      commitUsageEvent(db, 1, resv.reservationId, 'chat', false, env, { now: fixedNow }),
      commitUsageEvent(db, 1, resv.reservationId, 'chat', false, env, { now: fixedNow })
    ]);
    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(fulfilled[0].value.chatUsed, 1);
    assert.equal(rejected[0].reason.statusCode, 503);
    assert.equal(rejected[0].reason.code, 'QUOTA_RESERVATION_ALREADY_COMMITTED');
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(resv.reservationId).status, 'COMMITTED');
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1 AND reservation_token = ?`).get(resv.reservationId).c, 1);
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);

    // 7. Duplicate commit after COMMITTED rejects safely with 503 QUOTA_RESERVATION_ALREADY_COMMITTED
    await assert.rejects(
      () => commitUsageEvent(db, 1, resv.reservationId, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_ALREADY_COMMITTED'
    );
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 1);

    // 8. Direct (no-token) commit detects zero-row anomaly as 503 QUOTA_COMMIT_FAILED
    const zeroDirectDb = {
      prepare() {
        return {
          bind() {
            return { async run() { return { success: true, meta: { changes: 0 } }; } };
          }
        };
      }
    };
    await assert.rejects(
      () => commitUsageEvent(zeroDirectDb, 1, null, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_COMMIT_FAILED'
    );
  });

  it('NEW-QUOTA-01 Follow-up: Distinguishes genuine FREE users from subscription DB failures (never downgrades PRO to FREE)', async () => {
    const { getAuthoritativeProEntitlement } = await import('../src/services/subscription.js');
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'FreeU', 'freeu@example.com', 'pbkdf2:salt:hash')`).run();
    const { token } = await issueSessionToken(sqlite, { id: 1, email: 'freeu@example.com' }, env.JWT_SECRET);

    // 1. Genuine FREE user returns isPro=false, isUnlimited=false, HTTP 200
    const freeRes = await sendRequest('/api/subscription/status', {
      headers: { Authorization: `Bearer ${token}` }
    }, env);
    assert.equal(freeRes.status, 200);
    assert.equal(freeRes.json.isPro, false);
    assert.equal(freeRes.json.isUnlimited, false);
    assert.equal(freeRes.json.plan, 'FREE');

    // 2. Missing DB throws 503 SUBSCRIPTION_DB_ERROR
    await assert.rejects(
      () => getAuthoritativeProEntitlement(null, 1),
      (e) => e.statusCode === 503 && e.code === 'SUBSCRIPTION_DB_ERROR'
    );

    // 3. Seed an active PRO user, then simulate subscriptions table outage
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 1, 1, 'BUY_MONTH', '3333333333333333333333333333333333333333333333333333333333333333', 'VERIFIED')`
    ).run();
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, status, is_chain_head, start_date, expire_date)
       VALUES (1, 1, 1, 1, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', 'ACTIVE', 1, ?, ?)`
    ).run(toSqliteUtc(new Date(Date.now() - 3600 * 1000)), toSqliteUtc(new Date(Date.now() + 29 * 24 * 3600 * 1000)));

    // Sanity check: healthy DB reports PRO
    const proRes = await sendRequest('/api/subscription/status', {
      headers: { Authorization: `Bearer ${token}` }
    }, env);
    assert.equal(proRes.status, 200);
    assert.equal(proRes.json.isPro, true);
    assert.equal(proRes.json.isUnlimited, true);

    const subFailingDb = {
      prepare(sql) {
        if (sql.includes('FROM subscriptions')) {
          return {
            bind() {
              return {
                async all() {
                  throw new Error('SIMULATED_SUBSCRIPTION_TABLE_OUTAGE');
                }
              };
            }
          };
        }
        return db.prepare(sql);
      }
    };

    // Direct call throws 503 SUBSCRIPTION_DB_ERROR (never FREE)
    await assert.rejects(
      () => getAuthoritativeProEntitlement(subFailingDb, 1),
      (e) => e.statusCode === 503 && e.code === 'SUBSCRIPTION_DB_ERROR'
    );

    // assertQuotaAvailable throws 503 SUBSCRIPTION_DB_ERROR (never 429)
    await assert.rejects(
      () => assertQuotaAvailable(subFailingDb, 1, 'chat', env),
      (e) => e.statusCode === 503 && e.code === 'SUBSCRIPTION_DB_ERROR'
    );

    // GET /api/subscription/status returns safe 503 without leaking SQL error or downgrading PRO->FREE
    const statusOutage = await sendRequest('/api/subscription/status', {
      headers: { Authorization: `Bearer ${token}` }
    }, createBaseEnv(subFailingDb));
    assert.equal(statusOutage.status, 503);
    assert.equal(statusOutage.json.code, 'SUBSCRIPTION_DB_ERROR');
    assert.equal(statusOutage.json.isPro, undefined);
    assert.equal(statusOutage.text.includes('SIMULATED_SUBSCRIPTION_TABLE_OUTAGE'), false);
  });

  it('AUTH-01 Follow-up: Atomic compensating rollback on register session failure, silent 0-row insert check, and exact JWT/session TTL alignment', async () => {
    const { parseSqliteUtcMs } = await import('../src/services/subscription.js');

    // 1. Normal register aligns JWT iat/exp to sessions.created_at/expires_at to the exact second
    const okReg = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.70',
      body: { name: 'Aligned', email: 'aligned@example.com', password: 'Password123' }
    }, env);
    assert.equal(okReg.status, 201);
    const decodedReg = await verifyToken(okReg.json.token, env.JWT_SECRET);
    const sessionRow = sqlite.prepare('SELECT created_at, expires_at, token_hash FROM sessions WHERE user_id = ?').get(okReg.json.user.id);
    assert.equal(sessionRow.token_hash, await hashToken(okReg.json.token));
    assert.equal(decodedReg.iat, Math.floor(parseSqliteUtcMs(sessionRow.created_at) / 1000));
    assert.equal(decodedReg.exp, Math.floor(parseSqliteUtcMs(sessionRow.expires_at) / 1000));

    // 2. Duplicate email still returns 409 without disturbing existing user/session
    const dupReg = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.71',
      body: { name: 'Aligned2', email: 'aligned@example.com', password: 'Password123' }
    }, env);
    assert.equal(dupReg.status, 409);

    // 3. Session insert throws inside activation batch -> orphan PENDING user rolled back, 503 returned, NO token, retry succeeds
    const sessionThrowDb = {
      prepare: db.prepare.bind(db),
      async batch() {
        throw new Error('SESSION_INSERT_BOOM');
      }
    };

    const failReg = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.72',
      body: { name: 'Rollback', email: 'rollback@example.com', password: 'Password123' }
    }, createBaseEnv(sessionThrowDb));
    assert.equal(failReg.status, 503);
    assert.equal(failReg.json.code, 'SESSION_CREATE_FAILED');
    assert.equal(failReg.json.token, undefined);
    assert.equal(failReg.text.includes('SESSION_INSERT_BOOM'), false);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM users WHERE email = 'rollback@example.com'`).get().c, 0);

    // Retry with same email succeeds cleanly!
    const retryReg = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.72',
      body: { name: 'Rollback', email: 'rollback@example.com', password: 'Password123' }
    }, env);
    assert.equal(retryReg.status, 201);
    assert.ok(retryReg.json.token);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM users WHERE email = 'rollback@example.com'`).get().c, 1);

    // 4. Silent 0-row session insert inside batch -> CHECK abort rolls back, orphan PENDING user rolled back, 503 returned
    const sessionZeroRowsDb = {
      prepare: db.prepare.bind(db),
      async batch(statements) {
        sqlite.exec('BEGIN;');
        try {
          const results = [{ success: true, results: [], meta: { changes: 0, last_row_id: 0 } }];
          const info = statements[1]._stmt.run(...statements[1]._getParams());
          results.push({ success: true, results: [], meta: { changes: Number(info.changes ?? 0) } });
          sqlite.exec('COMMIT;');
          return results;
        } catch (err) {
          try { sqlite.exec('ROLLBACK;'); } catch { /* ignore */ }
          throw err;
        }
      }
    };

    const zeroReg = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.73',
      body: { name: 'ZeroRow', email: 'zerorow@example.com', password: 'Password123' }
    }, createBaseEnv(sessionZeroRowsDb));
    assert.equal(zeroReg.status, 503);
    assert.equal(zeroReg.json.code, 'SESSION_CREATE_FAILED');
    assert.equal(zeroReg.json.token, undefined);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM users WHERE email = 'zerorow@example.com'`).get().c, 0);

    // 5. Both activation batch AND compensating DELETE throw -> user remains strictly PENDING (non-authenticatable!), safe 503, NO token
    const doubleFailDb = {
      prepare(sql) {
        if (sql.includes('DELETE FROM users')) {
          return {
            bind() {
              return { async run() { throw new Error('DELETE_COMPENSATION_BOOM'); } };
            }
          };
        }
        return db.prepare(sql);
      },
      async batch() {
        throw new Error('SESSION_DOUBLE_BOOM');
      }
    };

    const doubleFailReg = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '203.0.113.74',
      body: { name: 'DoubleFail', email: 'doublefail@example.com', password: 'Password123' }
    }, createBaseEnv(doubleFailDb));
    assert.equal(doubleFailReg.status, 503);
    assert.equal(doubleFailReg.json.code, 'SESSION_CREATE_FAILED');
    assert.equal(doubleFailReg.json.token, undefined);
    assert.equal(doubleFailReg.text.includes('SESSION_DOUBLE_BOOM'), false);
    assert.equal(doubleFailReg.text.includes('DELETE_COMPENSATION_BOOM'), false);
    const pendingRow = sqlite.prepare(`SELECT registration_state FROM users WHERE email = 'doublefail@example.com'`).get();
    assert.equal(pendingRow.registration_state, 'PENDING');
  });
});
