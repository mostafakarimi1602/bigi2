import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.js';
import {
  generateToken,
  verifyToken,
  isValidSecret
} from '../src/services/auth.js';
import { callGroqChat, analyzeImageWithGroq } from '../src/services/groq.js';
import { generateImageWithWorkersAI } from '../src/services/cloudflareAI.js';
import { runScheduledCleanup, CLEANUP_BATCH_LIMIT } from '../src/services/cleanup.js';
import { getRemainingQuota, getFreeLimits } from '../src/services/quota.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_ROOT = path.resolve(__dirname, '..');
const INITIAL_SCHEMA_SQL = fs.readFileSync(
  path.join(WORKER_ROOT, 'migrations', '0001_initial_schema.sql'),
  'utf8'
);
const STAGING_SCHEMA_SQL = fs.readFileSync(
  path.join(WORKER_ROOT, 'migrations', '0002_d1_staging_schema.sql'),
  'utf8'
);
const LEDGER_SCHEMA_SQL = fs.readFileSync(
  path.join(WORKER_ROOT, 'migrations', '0003_subscription_ledger_alignment.sql'),
  'utf8'
);
const RESERVATION_IDENTITY_SQL = fs.readFileSync(
  path.join(WORKER_ROOT, 'migrations', '0004_usage_event_reservation_identity.sql'),
  'utf8'
);
const REGISTRATION_STATE_SQL = fs.readFileSync(
  path.join(WORKER_ROOT, 'migrations', '0005_user_registration_state.sql'),
  'utf8'
);

/**
 * Minimal Cloudflare D1 adapter backed by Node 22 built-in node:sqlite (DatabaseSync).
 */
function createSqliteD1(sqlite) {
  function createPrepared(query) {
    let params = [];
    const stmt = sqlite.prepare(query);
    const runner = {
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
        const rows = stmt.all(...params);
        return {
          success: true,
          results: rows,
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

function createTestDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(INITIAL_SCHEMA_SQL);
  sqlite.exec(STAGING_SCHEMA_SQL);
  sqlite.exec('BEGIN;');
  sqlite.exec(LEDGER_SCHEMA_SQL);
  sqlite.exec('COMMIT;');
  sqlite.exec('BEGIN;');
  sqlite.exec(RESERVATION_IDENTITY_SQL);
  sqlite.exec('COMMIT;');
  sqlite.exec('BEGIN;');
  sqlite.exec(REGISTRATION_STATE_SQL);
  sqlite.exec('COMMIT;');
  return { sqlite, db: createSqliteD1(sqlite) };
}

function createBaseEnv(db, overrides = {}) {
  return {
    DB: db,
    ENVIRONMENT: 'staging',
    JWT_SECRET: 'unit_test_jwt_secret_9a8b7c6d5e4f3a2b1c0d',
    ADMIN_SECRET: 'unit_test_admin_secret_1z2y3x4w5v6u7t8s',
    GROQ_API_KEY: 'gsk_unit_test_valid_groq_key_1234567890',
    MYKET_ACCESS_TOKEN: 'unit_test_myket_token_123456',
    FREE_DAILY_CHAT_LIMIT: '100',
    FREE_DAILY_IMAGE_ANALYSIS_LIMIT: '8',
    FREE_DAILY_IMAGE_GENERATION_LIMIT: '8',
    ...overrides
  };
}

async function sendRequest(pathname, options = {}, env) {
  const url = `https://staging-test.local${pathname}`;
  const req = new Request(url, {
    method: options.method || 'GET',
    headers: {
      'CF-Connecting-IP': options.ip || '198.51.100.10',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });

  const res = await worker.fetch(req, env, { waitUntil() {} });
  let json = null;
  const text = await res.text();
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

describe('Phase B1 Validation Suite (Security, Config, AI Hardening, Rate-Limit Cleanup)', () => {
  let sqlite;
  let db;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    const created = createTestDatabase();
    sqlite = created.sqlite;
    db = created.db;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    sqlite.close();
  });

  it('1. Missing JWT_SECRET fails closed on register, login, protected route, and token helpers', async () => {
    const envMissing = createBaseEnv(db, { JWT_SECRET: undefined });

    await assert.rejects(
      () => generateToken({ id: 1, email: 'a@test.com', name: 'Test' }, undefined),
      (err) => err.statusCode === 503
    );
    await assert.rejects(
      () => verifyToken('a.b.c', undefined),
      (err) => err.statusCode === 503
    );

    const reg = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Ali', email: 'ali@example.com', password: 'password123' }
    }, envMissing);
    assert.equal(reg.status, 503);
    assert.equal(reg.json.success, false);
    assert.equal(reg.json.token, undefined);

    const userCount = sqlite.prepare('SELECT COUNT(*) as c FROM users').get().c;
    assert.equal(userCount, 0);

    const login = await sendRequest('/api/auth/login', {
      method: 'POST',
      body: { email: 'ali@example.com', password: 'password123' }
    }, envMissing);
    assert.equal(login.status, 503);
    assert.equal(login.json.success, false);

    // Even a token forged with the removed legacy fallback must be rejected
    const me = await sendRequest('/api/auth/me', {
      method: 'GET',
      headers: { Authorization: 'Bearer invalid.forged.token' }
    }, envMissing);
    assert.equal(me.status, 503);
    assert.equal(me.json.success, false);
  });

  it('2. Empty or whitespace JWT_SECRET fails closed everywhere', async () => {
    for (const badSecret of ['', '   ', '\t\n']) {
      assert.equal(isValidSecret(badSecret), false);
      await assert.rejects(() => generateToken({ id: 1 }, badSecret), (e) => e.statusCode === 503);
      await assert.rejects(() => verifyToken('a.b.c', badSecret), (e) => e.statusCode === 503);

      const envEmpty = createBaseEnv(db, { JWT_SECRET: badSecret });
      const reg = await sendRequest('/api/auth/register', {
        method: 'POST',
        body: { name: 'Sara', email: 'sara@example.com', password: 'password123' }
      }, envEmpty);
      assert.equal(reg.status, 503);

      const me = await sendRequest('/api/auth/me', {
        method: 'GET',
        headers: { Authorization: 'Bearer some.jwt.token' }
      }, envEmpty);
      assert.equal(me.status, 503);
    }
  });

  it('3. Placeholder JWT_SECRET (including removed legacy literal) fails closed', async () => {
    const legacyLiteral = 'bigi_gpt_super_secret_jwt_key_2026_production';
    for (const placeholder of [
      legacyLiteral,
      'bigi_gpt_default_jwt_secret_change_in_production',
      'your_jwt_secret_here',
      'change_me'
    ]) {
      assert.equal(isValidSecret(placeholder), false);
      await assert.rejects(() => generateToken({ id: 1 }, placeholder), (e) => e.statusCode === 503);
      await assert.rejects(() => verifyToken('a.b.c', placeholder), (e) => e.statusCode === 503);

      const envPlaceholder = createBaseEnv(db, { JWT_SECRET: placeholder });
      const login = await sendRequest('/api/auth/login', {
        method: 'POST',
        body: { email: 'user@example.com', password: 'password123' }
      }, envPlaceholder);
      assert.equal(login.status, 503);

      const me = await sendRequest('/api/auth/me', {
        method: 'GET',
        headers: { Authorization: 'Bearer any.token.value' }
      }, envPlaceholder);
      assert.equal(me.status, 503);
    }
  });

  it('4. Missing, empty, and placeholder ADMIN_SECRET fail closed on /api/admin/run-cleanup', async () => {
    for (const badAdminSecret of [
      undefined,
      '',
      '   ',
      'bigi_gpt_super_secret_jwt_key_2026_production',
      'your_admin_secret_here'
    ]) {
      const env = createBaseEnv(db, { ADMIN_SECRET: badAdminSecret });
      const res = await sendRequest('/api/admin/run-cleanup', {
        method: 'POST',
        headers: { 'X-Admin-Key': badAdminSecret || 'anything' }
      }, env);
      assert.equal(res.status, 503);
      assert.equal(res.json.success, false);
    }
  });

  it('5. JWT_SECRET is never accepted or reused as ADMIN_SECRET', async () => {
    const jwtSecret = 'distinct_jwt_secret_value_abc123456';
    const envNoAdmin = createBaseEnv(db, {
      JWT_SECRET: jwtSecret,
      ADMIN_SECRET: undefined
    });

    const missingAdminRes = await sendRequest('/api/admin/run-cleanup', {
      method: 'POST',
      headers: { 'X-Admin-Key': jwtSecret }
    }, envNoAdmin);
    assert.equal(missingAdminRes.status, 503);

    const envBoth = createBaseEnv(db, {
      JWT_SECRET: jwtSecret,
      ADMIN_SECRET: 'distinct_admin_secret_value_xyz789'
    });

    const reuseRes = await sendRequest('/api/admin/run-cleanup', {
      method: 'POST',
      headers: { 'X-Admin-Key': jwtSecret }
    }, envBoth);
    assert.equal(reuseRes.status, 403);
    assert.equal(reuseRes.json.success, false);

    const validRes = await sendRequest('/api/admin/run-cleanup', {
      method: 'POST',
      headers: { 'X-Admin-Key': envBoth.ADMIN_SECRET }
    }, envBoth);
    assert.equal(validRes.status, 200);
    assert.equal(validRes.json.success, true);
  });

  it('6. Valid secrets preserve register, login, /api/auth/me, and JWT verification contracts', async () => {
    const env = createBaseEnv(db);

    const reg = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Reza', email: 'reza@example.com', password: 'strongPassword1' }
    }, env);
    assert.equal(reg.status, 201);
    assert.equal(reg.json.success, true);
    assert.ok(reg.json.token);
    assert.equal(reg.json.user.email, 'reza@example.com');

    const decoded = await verifyToken(reg.json.token, env.JWT_SECRET);
    assert.equal(decoded.id, reg.json.user.id);
    assert.equal(decoded.email, 'reza@example.com');

    const wrongVerify = await verifyToken(reg.json.token, 'different_valid_secret_000000');
    assert.equal(wrongVerify, null);

    const login = await sendRequest('/api/auth/login', {
      method: 'POST',
      body: { email: 'reza@example.com', password: 'strongPassword1' }
    }, env);
    assert.equal(login.status, 200);
    assert.equal(login.json.success, true);
    assert.ok(login.json.token);

    const me = await sendRequest('/api/auth/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${login.json.token}` }
    }, env);
    assert.equal(me.status, 200);
    assert.equal(me.json.success, true);
    assert.equal(me.json.user.email, 'reza@example.com');
  });

  it('7. GROQ_API_KEY = test_mock_key fails with 503 and never returns fake AI text', async () => {
    const env = createBaseEnv(db, { GROQ_API_KEY: 'test_mock_key' });

    await assert.rejects(
      () => callGroqChat([{ role: 'user', content: 'سلام' }], env),
      (err) => err.statusCode === 503
    );

    await assert.rejects(
      () => analyzeImageWithGroq({ imageBase64: 'AAAA', mimeType: 'image/jpeg', prompt: 'describe' }, env),
      (err) => err.statusCode === 503
    );
  });

  it('8. Missing AI binding or remote-execution failure throws explicit server error and never returns dummy PNG', async () => {
    const mockR2 = {
      async put() {
        throw new Error('should not upload dummy image');
      }
    };

    await assert.rejects(
      () => generateImageWithWorkersAI({
        prompt: 'یک گربه',
        userId: 1,
        conversationId: null,
        db,
        r2: mockR2,
        ai: undefined
      }),
      (err) => err.statusCode === 503
    );

    const remoteErrorAi = {
      async run() {
        throw new Error('Workers AI binding needs to be run remotely');
      }
    };

    await assert.rejects(
      () => generateImageWithWorkersAI({
        prompt: 'یک گربه',
        userId: 1,
        conversationId: null,
        db,
        r2: mockR2,
        ai: remoteErrorAi
      }),
      (err) => err.statusCode === 503
    );
  });

  it('9. AI failures on /api/chat and /api/images/* cancel reservation and do not consume quota', async () => {
    const env = createBaseEnv(db, { GROQ_API_KEY: 'test_mock_key', AI: undefined });

    const reg = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'QuotaUser', email: 'quota@example.com', password: 'password123' }
    }, env);
    assert.equal(reg.status, 201);
    const token = reg.json.token;
    const userId = reg.json.user.id;

    // A. Chat failure cancels reservation
    const chatFail = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { message: 'سلام چطوری؟' }
    }, env);
    assert.equal(chatFail.status, 503);
    assert.equal(chatFail.json.success, false);

    // B. Image analysis failure cancels reservation
    const analyzeFail = await sendRequest('/api/images/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { image_base64: 'dGVzdA==', mime_type: 'image/jpeg', prompt: 'توضیح بده' }
    }, env);
    assert.equal(analyzeFail.status, 503);
    assert.equal(analyzeFail.json.success, false);

    // C. Image generation failure (missing AI binding) cancels reservation
    const genFail = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { prompt: 'A sunset over mountains' }
    }, env);
    assert.equal(genFail.status, 503);
    assert.equal(genFail.json.success, false);

    // D. Upstream Groq 500 failure also cancels reservation
    const envUpstreamFail = createBaseEnv(db);
    globalThis.fetch = async () => new Response('Upstream Error', { status: 500 });
    const upstreamFail = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { message: 'Hello upstream fail' }
    }, envUpstreamFail);
    assert.equal(upstreamFail.status, 502);
    assert.equal(upstreamFail.json.success, false);

    const quotaAfter = await getRemainingQuota(db, userId, env);
    assert.equal(quotaAfter.chatUsed, 0);
    assert.equal(quotaAfter.chatRemaining, 100);
    assert.equal(quotaAfter.imageAnalysisUsed, 0);
    assert.equal(quotaAfter.imageAnalysisRemaining, 8);
    assert.equal(quotaAfter.imageGenerationUsed, 0);
    assert.equal(quotaAfter.imageGenerationRemaining, 8);

    const pendingCount = sqlite
      .prepare("SELECT COUNT(*) as c FROM quota_reservations WHERE status = 'PENDING'")
      .get().c;
    const cancelledCount = sqlite
      .prepare("SELECT COUNT(*) as c FROM quota_reservations WHERE status = 'CANCELLED'")
      .get().c;
    assert.equal(pendingCount, 0);
    assert.equal(cancelledCount, 4);
  });

  it('10 & 11 & 12. Scheduled cleanup deletes expired rate_limits, keeps active rows, and respects batch limit', async () => {
    const now = Date.now();
    const expiredWindowMs = now - 60 * 60 * 1000; // 1 hour ago (well past 5m retention)
    const activeWindowMs = now - (now % 60000); // current active 60s window

    const insertRate = sqlite.prepare(
      'INSERT INTO rate_limits (rate_key, request_count, window_start_ms) VALUES (?, ?, ?)'
    );

    const expiredTotal = 550;
    for (let i = 0; i < expiredTotal; i++) {
      insertRate.run(`expired_key_${i}`, 3, expiredWindowMs - i * 1000);
    }
    insertRate.run('active_key_1', 2, activeWindowMs);
    insertRate.run('active_key_2', 5, activeWindowMs);

    const env = createBaseEnv(db);

    // First cleanup pass: bounded to CLEANUP_BATCH_LIMIT (500)
    const firstReport = await runScheduledCleanup(env);
    assert.equal(firstReport.errors.length, 0);
    assert.equal(firstReport.rateLimitsDeleted, CLEANUP_BATCH_LIMIT);

    const remainingAfterFirst = sqlite.prepare('SELECT COUNT(*) as c FROM rate_limits').get().c;
    assert.equal(remainingAfterFirst, (expiredTotal - CLEANUP_BATCH_LIMIT) + 2);

    // Second cleanup pass: deletes remaining 50 expired rows, preserves the 2 active rows
    const secondReport = await runScheduledCleanup(env);
    assert.equal(secondReport.errors.length, 0);
    assert.equal(secondReport.rateLimitsDeleted, expiredTotal - CLEANUP_BATCH_LIMIT);

    const activeRows = sqlite.prepare('SELECT rate_key, request_count FROM rate_limits ORDER BY rate_key').all();
    assert.deepEqual(activeRows.map((r) => ({ rate_key: r.rate_key, request_count: r.request_count })), [
      { rate_key: 'active_key_1', request_count: 2 },
      { rate_key: 'active_key_2', request_count: 5 }
    ]);
  });

  it('13 & 14. /api/health never exposes secrets, omits obsolete resource names, and reports accurate status', async () => {
    const envStaging = createBaseEnv(db, {
      ENVIRONMENT: 'staging',
      AI: { async run() { return new ArrayBuffer(0); } },
      IMAGES_BUCKET: undefined
    });

    const res1 = await sendRequest('/api/health', { method: 'GET' }, envStaging);
    assert.equal(res1.status, 200);
    assert.equal(res1.json.status, 'ok');
    assert.equal(res1.json.environment, 'staging');
    assert.equal(res1.json.dbConfigured, true);
    assert.equal(res1.json.groqConfigured, true);
    assert.equal(res1.json.aiConfigured, true);
    assert.equal(res1.json.r2Configured, false);
    assert.equal(res1.json.database.type, 'Cloudflare D1');
    assert.equal(res1.json.storage.connected, false);

    // Must never contain obsolete resource identifiers or any secret values
    assert.equal(res1.text.includes('bigi-gpt-db-01'), false);
    assert.equal(res1.text.includes('bigi-gpt-images'), false);
    assert.equal(res1.text.includes(envStaging.JWT_SECRET), false);
    assert.equal(res1.text.includes(envStaging.ADMIN_SECRET), false);
    assert.equal(res1.text.includes(envStaging.GROQ_API_KEY), false);
    assert.equal(res1.text.includes(envStaging.MYKET_ACCESS_TOKEN), false);

    // Misconfigured / missing bindings reported accurately
    const envUnconfigured = createBaseEnv(db, {
      DB: undefined,
      GROQ_API_KEY: 'test_mock_key',
      AI: undefined,
      IMAGES_BUCKET: undefined
    });

    const res2 = await sendRequest('/api/health', { method: 'GET' }, envUnconfigured);
    assert.equal(res2.status, 200);
    assert.equal(res2.json.status, 'ok');
    assert.equal(res2.json.dbConfigured, false);
    assert.equal(res2.json.groqConfigured, false);
    assert.equal(res2.json.aiConfigured, false);
    assert.equal(res2.json.r2Configured, false);
  });

  it('Wrangler config & quota service align on separate staging image analysis/generation limits', () => {
    const wranglerText = fs.readFileSync(path.join(WORKER_ROOT, 'wrangler.toml'), 'utf8');
    assert.match(wranglerText, /ENVIRONMENT\s*=\s*"staging"/);
    assert.match(wranglerText, /FREE_DAILY_CHAT_LIMIT\s*=\s*"100"/);
    assert.match(wranglerText, /FREE_DAILY_IMAGE_ANALYSIS_LIMIT\s*=\s*"8"/);
    assert.match(wranglerText, /FREE_DAILY_IMAGE_GENERATION_LIMIT\s*=\s*"8"/);
    assert.equal(wranglerText.includes('FREE_DAILY_IMAGE_LIMIT ='), false);

    const parsedLimits = getFreeLimits({
      FREE_DAILY_CHAT_LIMIT: '120',
      FREE_DAILY_IMAGE_ANALYSIS_LIMIT: '10',
      FREE_DAILY_IMAGE_GENERATION_LIMIT: '6'
    });
    assert.deepEqual(parsedLimits, {
      CHAT: 120,
      IMAGE_ANALYSIS: 10,
      IMAGE_GENERATION: 6
    });
  });
});
