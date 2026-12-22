import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.js';
import { generateToken, hashToken, DEFAULT_SESSION_TTL_SECONDS } from '../src/services/auth.js';

async function issueSessionToken(sqlite, payload, secret) {
  const token = await generateToken(payload, secret, DEFAULT_SESSION_TTL_SECONDS);
  const tokenHash = await hashToken(token);
  const nowMs = Date.now();
  sqlite.prepare(
    `INSERT INTO sessions (user_id, token_hash, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, NULL)`
  ).run(
    payload.id,
    tokenHash,
    toSqliteUtc(new Date(nowMs)),
    toSqliteUtc(new Date(nowMs + DEFAULT_SESSION_TTL_SECONDS * 1000))
  );
  return token;
}
import { toSqliteUtc } from '../src/services/subscription.js';
import {
  QUOTA_EXHAUSTED_MESSAGE,
  LIMITS,
  getRemainingQuota,
  assertQuotaAvailable,
  commitUsageEvent,
  cancelUsageReservation
} from '../src/services/quota.js';
import {
  runScheduledCleanup,
  CLEANUP_BATCH_LIMIT
} from '../src/services/cleanup.js';
import { CONVERSATION_EXPIRED_MESSAGE } from '../src/routes/conversations.js';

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
        if (args.length > 100) {
          throw new Error(`D1_TOO_MANY_BINDS: ${args.length} exceeds 100 parameter limit`);
        }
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
    JWT_SECRET: 'b4_test_jwt_secret_9a8b7c6d5e4f3a2b1c0d',
    ADMIN_SECRET: 'b4_test_admin_secret_1z2y3x4w5v6u7t8s',
    GROQ_API_KEY: 'gsk_b4_test_valid_groq_key_1234567890',
    MYKET_ACCESS_TOKEN: 'b4_test_myket_access_token_xyz',
    MYKET_PACKAGE_NAME: 'com.bigigpt.chr',
    FREE_DAILY_CHAT_LIMIT: '100',
    FREE_DAILY_IMAGE_ANALYSIS_LIMIT: '8',
    FREE_DAILY_IMAGE_GENERATION_LIMIT: '8',
    ...overrides
  };
}

function insertUser(sqlite, id, name, email) {
  sqlite.prepare(
    `INSERT INTO users (id, name, email, password_hash) VALUES (?, ?, ?, 'pbkdf2:salt:hash')`
  ).run(id, name, email);
}

async function sendRequest(pathname, options = {}, env) {
  const req = new Request(`https://staging-test.local${pathname}`, {
    method: options.method || 'GET',
    headers: {
      'CF-Connecting-IP': options.ip || '198.51.100.40',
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

describe('BIGI GPT Phase B4 — Quotas, Conversation Retention, Image Retention & Cleanup', () => {
  let sqlite;
  let db;
  let env;
  let originalFetch;
  let user1Token;
  let user2Token;

  beforeEach(async () => {
    const migrated = createMigratedDatabase();
    sqlite = migrated.sqlite;
    db = migrated.db;
    env = createBaseEnv(db);
    originalFetch = globalThis.fetch;

    insertUser(sqlite, 1, 'کاربر رایگان', 'free1@example.com');
    insertUser(sqlite, 2, 'کاربر دوم', 'free2@example.com');
    user1Token = await issueSessionToken(sqlite, { id: 1, email: 'free1@example.com', name: 'کاربر رایگان' }, env.JWT_SECRET);
    user2Token = await issueSessionToken(sqlite, { id: 2, email: 'free2@example.com', name: 'کاربر دوم' }, env.JWT_SECRET);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    sqlite.close();
  });

  it('1. Enforces FREE rolling 24h independent quotas (100 chat, 8 analysis, 8 generation) and exact Persian 429 message', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('api.groq.com')) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'پاسخ موفق هوش مصنوعی' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    env = createBaseEnv(db, {
      AI: {
        async run() {
          return new Uint8Array(256).fill(7).buffer;
        }
      }
    });

    // Seed 99 recent chat usage_events so 100th succeeds and 101st hits 429
    for (let i = 0; i < 99; i++) {
      sqlite.prepare(`INSERT INTO usage_events (user_id, event_type, created_at) VALUES (1, 'chat', datetime('now', '-1 hour'))`).run();
    }

    const chat100 = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'سوال صدم' }
    }, env);
    assert.equal(chat100.status, 200);
    assert.equal(chat100.json.chatRemaining, 0);
    assert.equal(chat100.json.imageAnalysisRemaining, 8);
    assert.equal(chat100.json.imageGenerationRemaining, 8);

    const chat101 = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'سوال صد و یکم' }
    }, env);
    assert.equal(chat101.status, 429);
    assert.equal(chat101.json.success, false);
    assert.equal(chat101.json.quotaExhausted, true);
    assert.equal(chat101.json.error, QUOTA_EXHAUSTED_MESSAGE);
    assert.equal(chat101.json.error, 'سهمیه شما تمام شده است لطفا به Pro ارتقا دهید.');

    // Chat exhausted -> image_analysis MUST still allow 8 independent calls
    const dummyImg = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    for (let i = 0; i < 8; i++) {
      const aRes = await sendRequest('/api/images/analyze', {
        method: 'POST',
        headers: { Authorization: `Bearer ${user1Token}` },
        body: { image_base64: dummyImg, mime_type: 'image/png', prompt: `تحلیل ${i}` }
      }, env);
      assert.equal(aRes.status, 200);
      assert.equal(aRes.json.imageAnalysisRemaining, 7 - i);
      assert.equal(aRes.json.imageGenerationRemaining, 8);
    }

    const a9 = await sendRequest('/api/images/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { image_base64: dummyImg, mime_type: 'image/png', prompt: 'تحلیل نهم' }
    }, env);
    assert.equal(a9.status, 429);
    assert.equal(a9.json.quotaExhausted, true);
    assert.equal(a9.json.error, QUOTA_EXHAUSTED_MESSAGE);

    // Chat + image_analysis exhausted -> image_generation MUST still allow 8 independent calls
    for (let i = 0; i < 8; i++) {
      const gRes = await sendRequest('/api/images/generate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${user1Token}` },
        body: { prompt: `منظره ${i}` }
      }, env);
      assert.equal(gRes.status, 200);
      assert.equal(gRes.json.imageGenerationRemaining, 7 - i);
    }

    const g9 = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { prompt: 'منظره نهم' }
    }, env);
    assert.equal(g9.status, 429);
    assert.equal(g9.json.quotaExhausted, true);
    assert.equal(g9.json.error, QUOTA_EXHAUSTED_MESSAGE);
  });

  it('2. Rolling 24h window recovers at exact +24h UTC boundary and NOT at UTC calendar midnight', async () => {
    const t0 = new Date('2026-07-01T23:55:00Z');
    sqlite.prepare(
      `INSERT INTO usage_events (user_id, event_type, created_at) VALUES (1, 'chat', ?)`
    ).run(toSqliteUtc(t0));

    // Across UTC midnight (+10m): STILL counted -> 99 remaining
    const afterMidnight = await getRemainingQuota(db, 1, env, { now: new Date('2026-07-02T00:05:00Z') });
    assert.equal(afterMidnight.chatUsed, 1);
    assert.equal(afterMidnight.chatRemaining, 99);

    // At +23h 59m 59s: STILL counted -> 99 remaining
    const beforeBoundary = await getRemainingQuota(db, 1, env, { now: new Date('2026-07-02T23:54:59Z') });
    assert.equal(beforeBoundary.chatUsed, 1);
    assert.equal(beforeBoundary.chatRemaining, 99);

    // At exact +24h 00m 00s: RECOVERED -> 100 remaining
    const atExactBoundary = await getRemainingQuota(db, 1, env, { now: new Date('2026-07-02T23:55:00Z') });
    assert.equal(atExactBoundary.chatUsed, 0);
    assert.equal(atExactBoundary.chatRemaining, 100);
  });

  it('3. Failed AI requests release quota reservation cleanly and duplicate commits never double-charge', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('api.groq.com')) {
        return new Response(JSON.stringify({ error: { message: 'Upstream failure' } }), { status: 500 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const failChat = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'تست خطای سرویس' }
    }, env);
    assert.equal(failChat.status >= 400, true);

    const quotaAfterFail = await getRemainingQuota(db, 1, env);
    assert.equal(quotaAfterFail.chatUsed, 0);
    assert.equal(quotaAfterFail.chatRemaining, 100);

    const cancelledCount = sqlite.prepare(
      `SELECT COUNT(*) AS c FROM quota_reservations WHERE user_id = 1 AND status = 'CANCELLED'`
    ).get().c;
    assert.equal(cancelledCount, 1);

    // Duplicate commitUsageEvent on same reservationToken must reject safely and NOT double-insert usage_events
    const resv = await assertQuotaAvailable(db, 1, 'chat', env);
    await commitUsageEvent(db, 1, resv.reservationId, 'chat', false, env);
    await assert.rejects(
      () => commitUsageEvent(db, 1, resv.reservationId, 'chat', false, env),
      (err) => err.statusCode === 503 && err.code === 'QUOTA_RESERVATION_ALREADY_COMMITTED'
    );
    // Cancel after commit must NOT mutate status from COMMITTED
    await cancelUsageReservation(db, 1, resv.reservationId);

    const usageCount = sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c;
    assert.equal(usageCount, 1);
    const statusRow = sqlite.prepare(
      `SELECT status FROM quota_reservations WHERE reservation_token = ?`
    ).get(resv.reservationId);
    assert.equal(statusRow.status, 'COMMITTED');
  });

  it('4. Concurrent quota requests respect hard limit and Idempotency-Key deduplicates retries without extra quota consumption', async () => {
    // Fill 5 of 8 image_analysis slots -> only 3 remaining
    for (let i = 0; i < 5; i++) {
      sqlite.prepare(`INSERT INTO usage_events (user_id, event_type, created_at) VALUES (1, 'image_analysis', datetime('now', '-5 minutes'))`).run();
    }

    const attempts = await Promise.all(
      Array.from({ length: 10 }, () =>
        assertQuotaAvailable(db, 1, 'image_analysis', env)
          .then((r) => ({ ok: true, r }))
          .catch((e) => ({ ok: false, status: e.statusCode }))
      )
    );
    const acquired = attempts.filter((a) => a.ok);
    const rejected = attempts.filter((a) => !a.ok);
    assert.equal(acquired.length, 3);
    assert.equal(rejected.length, 7);

    // Commit 1 of them and cancel the others
    await commitUsageEvent(db, 1, acquired[0].r.reservationId, 'image_analysis', false, env);
    await cancelUsageReservation(db, 1, acquired[1].r.reservationId);
    await cancelUsageReservation(db, 1, acquired[2].r.reservationId);

    // Idempotent chat requests for user 2
    let groqCalls = 0;
    let shouldFailGroq = true;
    globalThis.fetch = async (url) => {
      if (String(url).includes('api.groq.com')) {
        groqCalls++;
        if (shouldFailGroq) {
          return new Response(JSON.stringify({ error: { message: 'Temporary error' } }), { status: 502 });
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'موفق با کلید یکتا' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    // First attempt with key 'req-abc' fails upstream -> 0 usage consumed
    const firstTry = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user2Token}`, 'Idempotency-Key': 'req-abc' },
      body: { message: 'تلاش اول ناموفق' }
    }, env);
    assert.equal(firstTry.status >= 400, true);
    assert.equal((await getRemainingQuota(db, 2, env)).chatUsed, 0);

    // Retry with same key 'req-abc' after failure succeeds once
    shouldFailGroq = false;
    const secondTry = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user2Token}`, 'Idempotency-Key': 'req-abc' },
      body: { message: 'تلاش دوم موفق' }
    }, env);
    assert.equal(secondTry.status, 200);
    assert.equal(secondTry.json.chatRemaining, 99);

    // Duplicate replay with same key 'req-abc' after commit -> 409 and NO extra quota deducted
    const thirdReplay = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user2Token}`, 'Idempotency-Key': 'req-abc' },
      body: { message: 'تلاش تکراری' }
    }, env);
    assert.equal(thirdReplay.status, 409);
    assert.equal((await getRemainingQuota(db, 2, env)).chatUsed, 1);
    assert.equal((await getRemainingQuota(db, 2, env)).chatRemaining, 99);
    assert.equal(groqCalls, 2);
  });

  it('5. PRO users have unlimited quotas while future/expired/unverified/refunded/chain_head-only accounts stay strictly FREE', async () => {
    const nowMs = Date.now();
    const pastStart = toSqliteUtc(new Date(nowMs - 2 * 24 * 3600 * 1000));
    const futureEnd = toSqliteUtc(new Date(nowMs + 20 * 24 * 3600 * 1000));

    // User 1 has active verified BUY_YEARS -> unlimited
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 1, 1, 'BUY_YEARS', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'VERIFIED')`
    ).run();
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, status, is_chain_head, start_date, expire_date)
       VALUES (1, 1, 1, 1, 'BUY_YEARS', 'BUY_YEARS', 'YEARLY', 'ACTIVE', 1, ?, ?)`
    ).run(pastStart, futureEnd);

    const proQuota = await getRemainingQuota(db, 1, env);
    assert.equal(proQuota.isUnlimited, true);
    assert.equal(proQuota.chatRemaining, LIMITS.PRO.CHAT);

    // User 2 has REFUNDED payment + is_chain_head=1 -> MUST stay FREE and hit 429
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (2, 2, 2, 'BUY_MONTH', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'REFUNDED')`
    ).run();
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, status, is_chain_head, start_date, expire_date)
       VALUES (2, 2, 2, 2, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', 'ACTIVE', 1, ?, ?)`
    ).run(pastStart, futureEnd);

    const freeQuota = await getRemainingQuota(db, 2, env);
    assert.equal(freeQuota.isUnlimited, false);
    assert.equal(freeQuota.plan, 'FREE');
    assert.equal(freeQuota.chatRemaining, 100);
  });

  it('6. 7-day conversation retention: read/open/failed-AI never extend retention, exact 7-day boundary expires immediately, successful AI extends retention', async () => {
    const nowMs = Date.now();
    const almostExpiredActivity = toSqliteUtc(new Date(nowMs - (7 * 24 * 3600 * 1000 - 10 * 1000))); // 7d - 10s
    const exactExpiredActivity = toSqliteUtc(new Date(nowMs - 7 * 24 * 3600 * 1000)); // exact 7d mark

    sqlite.prepare(
      `INSERT INTO conversations (id, user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
       VALUES (10, 1, 'نزدیک انقضا', ?, ?, ?, ?)`
    ).run(almostExpiredActivity, almostExpiredActivity, almostExpiredActivity, almostExpiredActivity);
    sqlite.prepare(
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, created_at)
       VALUES (10, 10, 1, 'user', 'پیام قدیمی فعال', ?)`
    ).run(almostExpiredActivity);

    sqlite.prepare(
      `INSERT INTO conversations (id, user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
       VALUES (11, 1, 'منقضی شده در مرز دقیق', ?, ?, ?, ?)`
    ).run(exactExpiredActivity, exactExpiredActivity, exactExpiredActivity, exactExpiredActivity);
    sqlite.prepare(
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, created_at)
       VALUES (11, 11, 1, 'user', 'پیام منقضی', ?)`
    ).run(exactExpiredActivity);

    // Listing conversations excludes expired conv 11 immediately, includes active conv 10
    const listRes = await sendRequest('/api/conversations', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, env);
    assert.equal(listRes.status, 200);
    assert.deepEqual(listRes.json.conversations.map((c) => c.id), [10]);

    // Reading active conv 10 and /messages works AND MUST NOT extend last_activity_at!
    const getActive = await sendRequest('/api/conversations/10', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, env);
    assert.equal(getActive.status, 200);
    assert.equal(getActive.json.messages.length, 1);

    const getActiveMsgs = await sendRequest('/api/conversations/10/messages', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, env);
    assert.equal(getActiveMsgs.status, 200);
    assert.equal(getActiveMsgs.json.messages.length, 1);

    const rowAfterRead = sqlite.prepare(`SELECT last_activity_at FROM conversations WHERE id = 10`).get();
    assert.equal(rowAfterRead.last_activity_at, almostExpiredActivity);

    // Reading or posting to expired conv 11 MUST fail with 404 immediately BEFORE cron cleanup!
    const getExpired = await sendRequest('/api/conversations/11', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, env);
    assert.equal(getExpired.status, 404);
    assert.equal(getExpired.json.error, CONVERSATION_EXPIRED_MESSAGE);

    const getExpiredMsgs = await sendRequest('/api/conversations/11/messages', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, env);
    assert.equal(getExpiredMsgs.status, 404);

    globalThis.fetch = async (url) => {
      if (String(url).includes('api.groq.com')) {
        return new Response(JSON.stringify({ error: { message: 'Groq failed' } }), { status: 500 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const postExpired = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 11, message: 'ادامه گفتگوی منقضی' }
    }, env);
    assert.equal(postExpired.status, 404);
    assert.equal(sqlite.prepare(`SELECT last_activity_at FROM conversations WHERE id = 11`).get().last_activity_at, exactExpiredActivity);

    // Failed AI request on active conv 10 MUST NOT extend last_activity_at and MUST NOT insert partial user messages!
    const failPostActive = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 10, message: 'پیام ناموفق' }
    }, env);
    assert.equal(failPostActive.status >= 400, true);
    assert.equal(sqlite.prepare(`SELECT last_activity_at FROM conversations WHERE id = 10`).get().last_activity_at, almostExpiredActivity);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM messages WHERE conversation_id = 10`).get().c, 1);

    // Failed AI request with no conversation_id MUST NOT create ghost conversation!
    const convCountBefore = sqlite.prepare(`SELECT COUNT(*) AS c FROM conversations`).get().c;
    const failNew = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'گفتگوی جدید ناموفق' }
    }, env);
    assert.equal(failNew.status >= 400, true);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM conversations`).get().c, convCountBefore);

    // Successful AI message on active conv 10 DOES extend last_activity_at and keeps all messages!
    globalThis.fetch = async () => new Response(
      JSON.stringify({ choices: [{ message: { content: 'پاسخ موفق جدید' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
    const successPostActive = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 10, message: 'پیام موفق' }
    }, env);
    assert.equal(successPostActive.status, 200);
    const rowAfterSuccess = sqlite.prepare(`SELECT last_activity_at FROM conversations WHERE id = 10`).get();
    assert.equal(rowAfterSuccess.last_activity_at > almostExpiredActivity, true);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM messages WHERE conversation_id = 10`).get().c, 3);
  });

  it('7. Hourly Cron & bounded cleanup (<= 500 batch limit) purges expired data safely without touching accounts, payments, or subscriptions', async () => {
    const wranglerToml = fs.readFileSync(path.join(WORKER_ROOT, 'wrangler.toml'), 'utf8');
    assert.match(wranglerToml, /crons\s*=\s*\[\s*"0 \* \* \* \*"\s*\]/);

    const now = new Date('2026-08-15T12:00:00Z');
    const nowMs = now.getTime();
    const expired7dUtc = toSqliteUtc(new Date(nowMs - 8 * 24 * 3600 * 1000));
    const activeConvUtc = toSqliteUtc(new Date(nowMs - 2 * 24 * 3600 * 1000));
    const expired24hUtc = toSqliteUtc(new Date(nowMs - 25 * 3600 * 1000));
    const active24hUtc = toSqliteUtc(new Date(nowMs + 10 * 3600 * 1000));
    const expired48hUtc = toSqliteUtc(new Date(nowMs - 49 * 3600 * 1000));
    const activeUsageUtc = toSqliteUtc(new Date(nowMs - 2 * 3600 * 1000));

    // Protected records: active/recent sessions, settings, payments, subscriptions, purchase_idempotency_keys
    // Also seed one old expired session (>7d grace) to verify bounded cleanup removes stale sessions only
    sqlite.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (1, 'sess_hash_expired_old', ?)`).run(expired7dUtc);
    sqlite.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (1, 'sess_hash_recent', ?)`).run(activeConvUtc);
    sqlite.prepare(`INSERT INTO settings (user_id, account_settings) VALUES (1, '{"lang":"fa"}')`).run();
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (50, 1, 1, 'BUY_YEARS', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'VERIFIED')`
    ).run();
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, status, is_chain_head, start_date, expire_date)
       VALUES (50, 1, 1, 50, 'BUY_YEARS', 'BUY_YEARS', 'YEARLY', 'ACTIVE', 1, ?, ?)`
    ).run(expired7dUtc, toSqliteUtc(new Date(nowMs + 300 * 24 * 3600 * 1000)));
    sqlite.prepare(
      `INSERT INTO purchase_idempotency_keys (idempotency_key, user_id, original_user_id, product_id, purchase_token_hash, payment_id, subscription_id, status, response_status, response_body)
       VALUES ('idem-protect-1', 1, 1, 'BUY_YEARS', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 50, 50, 'COMPLETED', 200, '{"ok":true}')`
    ).run();

    // Seed 540 expired conversations + 2 messages each + 1 active conversation with 2 messages
    const insertConv = sqlite.prepare(
      `INSERT INTO conversations (id, user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
       VALUES (?, 1, ?, ?, ?, ?, ?)`
    );
    const insertMsg = sqlite.prepare(
      `INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, created_at)
       VALUES (?, ?, 1, ?, 'محتوا', ?)`
    );
    for (let i = 1; i <= 540; i++) {
      insertConv.run(i, `منقضی ${i}`, expired7dUtc, expired7dUtc, expired7dUtc, expired7dUtc);
      insertMsg.run(i, i, 'user', expired7dUtc);
      insertMsg.run(i, i, 'assistant', expired7dUtc);
    }
    insertConv.run(999, 'فعال', activeConvUtc, activeConvUtc, activeConvUtc, activeConvUtc);
    insertMsg.run(999, 999, 'user', activeConvUtc);
    insertMsg.run(999, 999, 'assistant', activeConvUtc);

    // Seed 515 expired images (2 with R2 keys that fail/succeed) + 1 active image
    const insertImg = sqlite.prepare(
      `INSERT INTO images (user_id, conversation_id, r2_key, mime_type, size_bytes, created_at, expires_at)
       VALUES (1, ?, ?, 'image/jpeg', 128, ?, ?)`
    );
    for (let i = 1; i <= 515; i++) {
      insertImg.run(i <= 540 ? i : null, `images/1/exp_${i}.jpg`, expired24hUtc, expired24hUtc);
    }
    insertImg.run(999, 'images/1/active.jpg', activeConvUtc, active24hUtc);

    // Seed 525 expired usage_events (>48h) + 2 active rolling usage_events
    const insertUsage = sqlite.prepare(
      `INSERT INTO usage_events (user_id, event_type, created_at) VALUES (1, 'chat', ?)`
    );
    for (let i = 0; i < 525; i++) insertUsage.run(expired48hUtc);
    insertUsage.run(activeUsageUtc);
    insertUsage.run(activeUsageUtc);

    const r2Deleted = [];
    const mockR2 = {
      async delete(key) {
        if (key === 'images/1/exp_1.jpg') {
          throw new Error('NoSuchKey in R2');
        }
        r2Deleted.push(key);
      }
    };

    const testEnv = createBaseEnv(db, { IMAGES_BUCKET: mockR2 });

    // Pass 1: Bounded to <= 500 per entity, no D1_TOO_MANY_BINDS failure, continues past missing R2 key
    const pass1 = await runScheduledCleanup(testEnv, { now });
    assert.equal(pass1.conversationsDeleted, CLEANUP_BATCH_LIMIT);
    assert.equal(pass1.messagesDeleted, CLEANUP_BATCH_LIMIT * 2);
    assert.equal(pass1.imagesDeleted, CLEANUP_BATCH_LIMIT);
    assert.equal(pass1.usageEventsPurged, CLEANUP_BATCH_LIMIT);
    assert.equal(pass1.hasMore, true);
    assert.equal(r2Deleted.length, CLEANUP_BATCH_LIMIT - 1);

    // Pass 2: Completes remaining expired records safely
    const pass2 = await runScheduledCleanup(testEnv, { now });
    assert.equal(pass2.conversationsDeleted, 40);
    assert.equal(pass2.messagesDeleted, 80);
    assert.equal(pass2.imagesDeleted, 15);
    assert.equal(pass2.usageEventsPurged, 25);
    assert.equal(pass2.hasMore, false);

    // Pass 3: Idempotent zero-op
    const pass3 = await runScheduledCleanup(testEnv, { now });
    assert.equal(pass3.conversationsDeleted, 0);
    assert.equal(pass3.messagesDeleted, 0);
    assert.equal(pass3.imagesDeleted, 0);
    assert.equal(pass3.usageEventsPurged, 0);

    // Verify active data + protected tables untouched
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM conversations`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM messages`).get().c, 2);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM images`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events`).get().c, 2);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM users`).get().c, 2);
    // 2 active beforeEach sessions + 1 recent expired session within 7d grace window remain; 1 old expired (>7d) deleted
    assert.equal(pass1.sessionsDeleted, 1);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM sessions`).get().c, 3);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM settings`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM subscriptions`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM payments`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM purchase_idempotency_keys`).get().c, 1);
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check;').all(), []);
  });

  it('8. Temporary server-side image endpoint enforces exact 24h UTC boundary (410 Gone) and cross-tenant isolation (403)', async () => {
    const now = Date.now();
    const activeExpUtc = toSqliteUtc(new Date(now + 60 * 60 * 1000));
    const exactOrPastExpUtc = toSqliteUtc(new Date(now));

    sqlite.prepare(
      `INSERT INTO images (user_id, r2_key, mime_type, size_bytes, created_at, expires_at)
       VALUES (1, 'images/1/ok.jpg', 'image/jpeg', 4, ?, ?)`
    ).run(toSqliteUtc(new Date(now - 3600 * 1000)), activeExpUtc);

    sqlite.prepare(
      `INSERT INTO images (user_id, r2_key, mime_type, size_bytes, created_at, expires_at)
       VALUES (1, 'images/1/expired.jpg', 'image/jpeg', 4, ?, ?)`
    ).run(toSqliteUtc(new Date(now - 24 * 3600 * 1000)), exactOrPastExpUtc);

    const bucketEnv = createBaseEnv(db, {
      IMAGES_BUCKET: {
        async get(key) {
          if (key === 'images/1/ok.jpg') {
            return {
              body: new Uint8Array([1, 2, 3, 4]),
              httpEtag: '"ok-etag"',
              writeHttpMetadata(headers) {
                headers.set('Content-Type', 'image/jpeg');
              }
            };
          }
          return null;
        }
      }
    });

    const okRes = await sendRequest('/api/images/images%2F1%2Fok.jpg', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, bucketEnv);
    assert.equal(okRes.status, 200);

    // User 2 cannot fetch User 1's active image
    const crossUserRes = await sendRequest('/api/images/images%2F1%2Fok.jpg', {
      headers: { Authorization: `Bearer ${user2Token}` }
    }, bucketEnv);
    assert.equal(crossUserRes.status, 403);

    // Expired image at exact UTC boundary returns 410 Gone even before cleanup runs
    const expiredRes = await sendRequest('/api/images/images%2F1%2Fexpired.jpg', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, bucketEnv);
    assert.equal(expiredRes.status, 410);
  });
});
