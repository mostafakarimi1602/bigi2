import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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
import {
  PRODUCT_DURATIONS_DAYS,
  toSqliteUtc,
  addDaysUtc,
  getAuthoritativeProEntitlement,
  applyRefundOrRevocation
} from '../src/services/subscription.js';
import {
  hashPurchaseToken,
  verifyPurchaseTokenWithMyketApi,
  verifyMyketPurchase
} from '../src/services/myket.js';
import {
  getRemainingQuota,
  assertQuotaAvailable
} from '../src/services/quota.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migrations');

const SQL_0001 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
const SQL_0002 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0002_d1_staging_schema.sql'), 'utf8');
const SQL_0003 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0003_subscription_ledger_alignment.sql'), 'utf8');
const SQL_0004 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0004_usage_event_reservation_identity.sql'), 'utf8');
const SQL_0005 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0005_user_registration_state.sql'), 'utf8');

/**
 * Cloudflare D1 adapter backed by Node 22 node:sqlite (DatabaseSync),
 * including atomic sequential db.batch() modeling D1 batch semantics.
 */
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
          // ignore if transaction already rolled back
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
    JWT_SECRET: 'b3_test_jwt_secret_9a8b7c6d5e4f3a2b1c0d',
    ADMIN_SECRET: 'b3_test_admin_secret_1z2y3x4w5v6u7t8s',
    GROQ_API_KEY: 'gsk_b3_test_valid_groq_key_1234567890',
    MYKET_ACCESS_TOKEN: 'b3_test_myket_access_token_xyz',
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
      'CF-Connecting-IP': options.ip || '198.51.100.20',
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

let orderSeq = 0;

function mockMyketFetch({
  status = 200,
  body = null,
  rawText = null,
  productsStatus = null,
  delayMs = 0,
  capture = null,
  orderIdPrefix = null
} = {}) {
  globalThis.fetch = async (url, init = {}) => {
    if (capture) capture.push({ url, init });
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const isProducts = String(url).includes('/purchases/products/');
    const effectiveStatus = isProducts && productsStatus !== null ? productsStatus : status;

    if (effectiveStatus === 404 && isProducts && productsStatus === 404) {
      return new Response(JSON.stringify({ message: 'Not in products' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    let payloadObj = body ?? { purchaseState: 0, consumptionState: 0 };
    if (rawText === null && orderIdPrefix) {
      orderSeq += 1;
      payloadObj = { ...payloadObj, orderId: `${orderIdPrefix}_${orderSeq}` };
    } else if (rawText === null && body === null) {
      orderSeq += 1;
      payloadObj = { ...payloadObj, orderId: `myket_ord_${orderSeq}` };
    }

    const payloadText = rawText !== null ? rawText : JSON.stringify(payloadObj);

    return new Response(payloadText, {
      status: effectiveStatus,
      headers: { 'Content-Type': 'application/json' }
    });
  };
}

describe('Phase B3 Subscription, Myket Verification, Chaining & Pro Entitlement Suite', () => {
  let sqlite;
  let db;
  let env;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    const created = createMigratedDatabase();
    sqlite = created.sqlite;
    db = created.db;
    env = createBaseEnv(db);
    insertUser(sqlite, 1, 'Ali', 'ali@example.com');
    insertUser(sqlite, 2, 'Sara', 'sara@example.com');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    sqlite.close();
  });

  // =========================================================================
  // 1-8. Myket Verification
  // =========================================================================

  it('1 & 2. Verifies valid BUY_MONTH (30d) and BUY_YEARS (365d), including products->subscriptions 404 fallback', async () => {
    const capturedCalls = [];
    // Test 404 on /purchases/products/ falling back to /purchases/subscriptions/
    mockMyketFetch({
      productsStatus: 404,
      status: 200,
      capture: capturedCalls,
      body: {
        purchaseState: 0,
        consumptionState: 0,
        orderId: 'order_month_1',
        purchaseTime: 1735689600000,
        sku: 'BUY_MONTH'
      }
    });

    const t0 = new Date('2026-06-01T12:00:00Z');
    const monthRes = await verifyMyketPurchase('BUY_MONTH', 'raw_myket_token_month_001', env, db, 1, { now: t0 });

    assert.equal(capturedCalls.length, 2);
    assert.match(capturedCalls[0].url, /\/purchases\/products\/BUY_MONTH\/tokens\//);
    assert.match(capturedCalls[1].url, /\/purchases\/subscriptions\/BUY_MONTH\/tokens\//);
    assert.equal(capturedCalls[0].init.headers['X-Access-Token'], env.MYKET_ACCESS_TOKEN);

    assert.equal(monthRes.success, true);
    assert.equal(monthRes.restored, false);
    assert.equal(monthRes.productId, 'BUY_MONTH');
    assert.equal(monthRes.subscription.startDate, '2026-06-01 12:00:00');
    assert.equal(monthRes.subscription.expireDate, addDaysUtc('2026-06-01 12:00:00', PRODUCT_DURATIONS_DAYS.BUY_MONTH));
    assert.equal(monthRes.subscription.expireDate, '2026-07-01 12:00:00');
    assert.equal(monthRes.subscription.isChainHead, true);

    // Verify BUY_YEARS on user 2 directly from /purchases/products/
    const yearCalls = [];
    mockMyketFetch({
      status: 200,
      capture: yearCalls,
      body: { purchaseState: 0, orderId: 'order_year_2', sku: 'BUY_YEARS' }
    });
    const yearRes = await verifyMyketPurchase('BUY_YEARS', 'raw_myket_token_years_002', env, db, 2, { now: t0 });
    assert.equal(yearCalls.length, 1);
    assert.equal(yearRes.productId, 'BUY_YEARS');
    assert.equal(yearRes.subscription.startDate, '2026-06-01 12:00:00');
    assert.equal(yearRes.subscription.expireDate, '2027-06-01 12:00:00');

    // Check database ledger fields (nullable amount/currency preserved as NULL)
    const payRow = sqlite.prepare('SELECT * FROM payments WHERE id = ?').get(monthRes.paymentId);
    assert.equal(payRow.status, 'VERIFIED');
    assert.equal(payRow.amount, null);
    assert.equal(payRow.currency, null);
    assert.equal(payRow.myket_transaction_id, 'order_month_1');
    assert.equal(payRow.subscription_id, monthRes.subscription.id);
    assert.equal(payRow.purchase_state, 0);
    assert.equal(payRow.consumption_state, 0);
    assert.equal(payRow.purchase_time_ms, 1735689600000);
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  });

  it('3 & 4. Rejects unknown product ID and invalid/empty/short token without calling Myket or writing DB', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    };

    for (const badProduct of ['', 'FREE', 'BUY_WEEK', 'PRO_LIFETIME']) {
      await assert.rejects(
        () => verifyMyketPurchase(badProduct, 'valid_token_12345', env, db, 1),
        (err) => err.statusCode === 400 && err.code === 'INVALID_PRODUCT_ID'
      );
    }

    for (const badToken of ['', '   ', '1234', null, undefined]) {
      await assert.rejects(
        () => verifyMyketPurchase('BUY_MONTH', badToken, env, db, 1),
        (err) => err.statusCode === 400 && err.code === 'INVALID_TOKEN'
      );
    }

    assert.equal(fetchCalled, false);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions').get().c, 0);
  });

  it('5. Rejects purchaseState !== 0 (1 = canceled, 2 = refunded) and creates zero verified payments or subscriptions', async () => {
    for (const state of [1, 2]) {
      mockMyketFetch({
        status: 200,
        body: { purchaseState: state, orderId: `ord_state_${state}` }
      });

      await assert.rejects(
        () => verifyMyketPurchase('BUY_MONTH', `token_state_${state}_abcd`, env, db, 1),
        (err) => err.statusCode === 400 && err.code === 'PURCHASE_NOT_ACTIVE'
      );
    }

    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions').get().c, 0);
  });

  it('6. Rejects malformed JSON, missing/non-integer purchaseState, and SKU mismatch', async () => {
    // Malformed JSON
    mockMyketFetch({ status: 200, rawText: '{not-valid-json' });
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'token_malformed_json_1', env, db, 1),
      (err) => err.statusCode === 502 && err.code === 'MYKET_MALFORMED_RESPONSE'
    );

    // Missing purchaseState
    mockMyketFetch({ status: 200, body: { orderId: 'ord_missing_state' } });
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'token_missing_state_2', env, db, 1),
      (err) => err.statusCode === 502 && err.code === 'MYKET_MALFORMED_RESPONSE'
    );

    // Non-integer purchaseState
    mockMyketFetch({ status: 200, body: { purchaseState: '0' } });
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'token_string_state_3', env, db, 1),
      (err) => err.statusCode === 502 && err.code === 'MYKET_MALFORMED_RESPONSE'
    );

    // SKU mismatch
    mockMyketFetch({ status: 200, body: { purchaseState: 0, sku: 'BUY_YEARS' } });
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'token_sku_mismatch_4', env, db, 1),
      (err) => err.statusCode === 400 && err.code === 'PRODUCT_MISMATCH'
    );

    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions').get().c, 0);
  });

  it('7. Fails closed on Myket timeout (504), upstream 5xx/429 (503), auth 401/403 (502), 404 (404), and network error (502)', async () => {
    // Timeout (AbortError)
    globalThis.fetch = async (_url, init) => {
      return await new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('The operation was aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    };
    await assert.rejects(
      () => verifyPurchaseTokenWithMyketApi('BUY_MONTH', 'token_timeout_12345', env, { timeoutMs: 15 }),
      (err) => err.statusCode === 504 && err.code === 'MYKET_TIMEOUT'
    );

    // Upstream 500 & 429
    for (const status of [500, 502, 429]) {
      mockMyketFetch({ status, body: { error: 'upstream busy' } });
      await assert.rejects(
        () => verifyMyketPurchase('BUY_MONTH', `token_upstream_${status}_xx`, env, db, 1),
        (err) => err.statusCode === 503 && err.code === 'MYKET_UPSTREAM_UNAVAILABLE'
      );
    }

    // Upstream 401/403
    mockMyketFetch({ status: 401, body: { error: 'unauthorized' } });
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'token_auth_401_xxxx', env, db, 1),
      (err) => err.statusCode === 502 && err.code === 'MYKET_AUTH_ERROR'
    );

    // Upstream 404 on both endpoints
    mockMyketFetch({ status: 404, productsStatus: 404, body: { error: 'not found' } });
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'token_not_found_404_x', env, db, 1),
      (err) => err.statusCode === 404 && err.code === 'PURCHASE_NOT_FOUND'
    );

    // Network error
    globalThis.fetch = async () => {
      throw new TypeError('network down');
    };
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'token_network_err_x', env, db, 1),
      (err) => err.statusCode === 502 && err.code === 'MYKET_NETWORK_ERROR'
    );

    // Missing MYKET_ACCESS_TOKEN
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'token_no_secret_xxx', { ...env, MYKET_ACCESS_TOKEN: 'your_myket_token_here' }, db, 1),
      (err) => err.statusCode === 503 && err.code === 'MYKET_CREDENTIALS_MISSING'
    );

    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions').get().c, 0);
  });

  it('8. Never stores, logs, or returns raw purchase tokens or token hashes in DB, logs, errors, or HTTP responses', async () => {
    const rawSecretToken = 'MYKET_SECRET_RAW_PURCHASE_TOKEN_9988776655';
    const expectedHash = crypto.createHash('sha256').update(rawSecretToken).digest('hex');

    const capturedLogs = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;
    console.log = (...args) => capturedLogs.push(args.map(String).join(' '));
    console.warn = (...args) => capturedLogs.push(args.map(String).join(' '));
    console.error = (...args) => capturedLogs.push(args.map(String).join(' '));

    try {
      // Even if Myket echoes a token field inside its JSON payload, it must be stripped before persistence
      mockMyketFetch({
        status: 200,
        body: {
          purchaseState: 0,
          orderId: 'ord_secret_check',
          purchaseToken: rawSecretToken,
          token: rawSecretToken
        }
      });

      const jwt1 = await issueSessionToken(sqlite, { id: 1, name: 'Ali', email: 'ali@example.com' }, env.JWT_SECRET);
      const jwt2 = await issueSessionToken(sqlite, { id: 2, name: 'Sara', email: 'sara@example.com' }, env.JWT_SECRET);

      const res1 = await sendRequest('/api/subscription/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${jwt1}` },
        body: { productId: 'BUY_MONTH', purchaseToken: rawSecretToken }
      }, env);
      assert.equal(res1.status, 200);
      assert.equal(res1.text.includes(rawSecretToken), false);
      assert.equal(res1.text.includes(expectedHash), false);

      const statusRes = await sendRequest('/api/subscription/status', {
        method: 'GET',
        headers: { Authorization: `Bearer ${jwt1}` }
      }, env);
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.text.includes(rawSecretToken), false);
      assert.equal(statusRes.text.includes(expectedHash), false);

      // Cross-user replay error must not expose raw token or hash either
      const replayRes = await sendRequest('/api/subscription/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${jwt2}` },
        body: { productId: 'BUY_MONTH', purchaseToken: rawSecretToken }
      }, env);
      assert.equal(replayRes.status, 409);
      assert.equal(replayRes.text.includes(rawSecretToken), false);
      assert.equal(replayRes.text.includes(expectedHash), false);

      // Check every table in SQLite for absence of raw token
      const payDump = JSON.stringify(sqlite.prepare('SELECT * FROM payments').all());
      const subDump = JSON.stringify(sqlite.prepare('SELECT * FROM subscriptions').all());
      const idempDump = JSON.stringify(sqlite.prepare('SELECT * FROM purchase_idempotency_keys').all());
      assert.equal(payDump.includes(rawSecretToken), false);
      assert.equal(subDump.includes(rawSecretToken), false);
      assert.equal(idempDump.includes(rawSecretToken), false);
      assert.equal(payDump.includes(expectedHash), true);
      assert.equal(subDump.includes(expectedHash), true);
      assert.equal(idempDump.includes(expectedHash), true);

      // Check captured logs
      const allLogs = capturedLogs.join('\n');
      assert.equal(allLogs.includes(rawSecretToken), false);
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
    }
  });

  // =========================================================================
  // 9-15. Token Hashing & Replay Protection
  // =========================================================================

  it('9. hashPurchaseToken produces deterministic lowercase 64-char hex SHA-256', async () => {
    const sample = 'token_sample_hash_check_123';
    const expected = crypto.createHash('sha256').update(sample).digest('hex');
    const actual = await hashPurchaseToken(`  ${sample}  `);
    assert.equal(actual, expected);
    assert.match(actual, /^[0-9a-f]{64}$/);
  });

  it('10 & 12 & 13. Same-user restore returns restored=true without duplicating records or extending expiry; mismatched SKU or refunded replay returns 409', async () => {
    const t0 = new Date('2026-06-01T00:00:00Z');
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ purchaseState: 0, orderId: 'ord_restore_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const first = await verifyMyketPurchase('BUY_MONTH', 'restore_token_11111', env, db, 1, { now: t0 });
    assert.equal(first.restored, false);
    assert.equal(fetchCount, 1);

    // Same user restores later at t0 + 10 days
    const tLater = new Date('2026-06-11T00:00:00Z');
    const restored = await verifyMyketPurchase('BUY_MONTH', 'restore_token_11111', env, db, 1, { now: tLater });
    assert.equal(restored.success, true);
    assert.equal(restored.restored, true);
    assert.equal(restored.subscription.id, first.subscription.id);
    assert.equal(restored.subscription.expireDate, first.subscription.expireDate);
    assert.equal(fetchCount, 1); // Handled directly from authoritative DB record
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions').get().c, 1);

    // Same user with mismatched productId rejected with 409
    await assert.rejects(
      () => verifyMyketPurchase('BUY_YEARS', 'restore_token_11111', env, db, 1, { now: tLater }),
      (err) => err.statusCode === 409 && err.code === 'TOKEN_PRODUCT_MISMATCH'
    );

    // Refund the purchase, then same user tries to replay it -> rejected with 409
    await applyRefundOrRevocation(db, { paymentId: first.paymentId, targetStatus: 'REFUNDED', reason: 'user refund', now: tLater });
    await assert.rejects(
      () => verifyMyketPurchase('BUY_MONTH', 'restore_token_11111', env, db, 1, { now: tLater }),
      (err) => err.statusCode === 409 && err.code === 'PURCHASE_REVOKED_OR_REFUNDED'
    );
  });

  it('11. Cross-user purchase-token replay is rejected with 409 without transferring ownership or leaking original user PII', async () => {
    mockMyketFetch({ status: 200, body: { purchaseState: 0, orderId: 'ord_user1_only' } });

    const jwt1 = await issueSessionToken(sqlite, { id: 1, name: 'Ali', email: 'ali@example.com' }, env.JWT_SECRET);
    const jwt2 = await issueSessionToken(sqlite, { id: 2, name: 'Sara', email: 'sara@example.com' }, env.JWT_SECRET);

    const res1 = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt1}` },
      body: { productId: 'BUY_YEARS', purchaseToken: 'shared_attack_token_123' }
    }, env);
    assert.equal(res1.status, 200);

    const res2 = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt2}` },
      body: { productId: 'BUY_YEARS', purchaseToken: 'shared_attack_token_123' }
    }, env);

    assert.equal(res2.status, 409);
    assert.equal(res2.json.success, false);
    assert.equal(res2.json.code, 'TOKEN_ALREADY_USED');
    // Must not disclose User 1's identity
    assert.equal(res2.text.includes('ali@example.com'), false);
    assert.equal(res2.text.includes('Ali'), false);

    // User 2 remains FREE
    const ent2 = await getAuthoritativeProEntitlement(db, 2);
    assert.equal(ent2.isPro, false);

    // Ownership remains strictly User 1
    const subRow = sqlite.prepare('SELECT user_id, original_user_id FROM subscriptions').get();
    assert.equal(subRow.user_id, 1);
    assert.equal(subRow.original_user_id, 1);

    // Distinct token sharing the same Myket orderId/transactionId is also rejected cleanly with 409 (no 500, no partial writes)
    const dupTxRes = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt2}` },
      body: { productId: 'BUY_YEARS', purchaseToken: 'distinct_token_same_tx_id' }
    }, env);
    assert.equal(dupTxRes.status, 409);
    assert.equal(dupTxRes.json.code, 'TRANSACTION_ALREADY_USED');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions').get().c, 1);
  });

  it('14. Concurrent duplicate verification requests create exactly 1 payment and 1 subscription cleanly', async () => {
    mockMyketFetch({
      status: 200,
      delayMs: 25,
      body: { purchaseState: 0, orderId: 'ord_race_1' }
    });

    const t0 = new Date('2026-06-01T10:00:00Z');
    const [r1, r2] = await Promise.all([
      verifyMyketPurchase('BUY_MONTH', 'concurrent_token_99999', env, db, 1, { now: t0 }),
      verifyMyketPurchase('BUY_MONTH', 'concurrent_token_99999', env, db, 1, { now: t0, idempotencyKey: 'client-key-2' })
    ]);

    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
    assert.equal(r1.subscription.id, r2.subscription.id);
    assert.equal([r1.restored, r2.restored].filter((v) => v === false).length, 1);
    assert.equal([r1.restored, r2.restored].filter((v) => v === true).length, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions').get().c, 1);
  });

  it('15. Conflicting Idempotency-Key reuse returns 409 while same-key retry restores and different users stay isolated', async () => {
    mockMyketFetch({ status: 200, orderIdPrefix: 'ord_idemp', body: { purchaseState: 0 } });
    const jwt1 = await issueSessionToken(sqlite, { id: 1, name: 'Ali', email: 'ali@example.com' }, env.JWT_SECRET);
    const jwt2 = await issueSessionToken(sqlite, { id: 2, name: 'Sara', email: 'sara@example.com' }, env.JWT_SECRET);

    // User 1 first request with key 'op-key-1'
    const ok1 = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt1}`, 'Idempotency-Key': 'op-key-1' },
      body: { productId: 'BUY_MONTH', purchaseToken: 'idemp_token_user1_a' }
    }, env);
    assert.equal(ok1.status, 200);
    assert.equal(ok1.json.restored, false);

    // Same key, same token, same SKU -> idempotent restore
    const okRetry = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt1}`, 'Idempotency-Key': 'op-key-1' },
      body: { productId: 'BUY_MONTH', purchaseToken: 'idemp_token_user1_a' }
    }, env);
    assert.equal(okRetry.status, 200);
    assert.equal(okRetry.json.restored, true);

    // Same key, different token -> 409 conflict
    const conflict = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt1}`, 'Idempotency-Key': 'op-key-1' },
      body: { productId: 'BUY_MONTH', purchaseToken: 'idemp_token_user1_different' }
    }, env);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');

    // User 2 using the same header string 'op-key-1' with their own token succeeds (per-user scoping)
    const user2Ok = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt2}`, 'Idempotency-Key': 'op-key-1' },
      body: { productId: 'BUY_MONTH', purchaseToken: 'idemp_token_user2_b' }
    }, env);
    assert.equal(user2Ok.status, 200);
    assert.equal(user2Ok.json.restored, false);
  });

  // =========================================================================
  // 16-25. Subscription Chaining & Refund/Revocation Reconciliation
  // =========================================================================

  it('16, 17, 19 & 20. BUY_MONTH -> BUY_YEARS stacks 395 days without rewriting predecessor dates and keeps single chain head', async () => {
    mockMyketFetch({ status: 200, orderIdPrefix: 'ord_chain', body: { purchaseState: 0 } });
    const t0 = new Date('2026-06-01T00:00:00Z');
    const s1 = await verifyMyketPurchase('BUY_MONTH', 'chain_m_y_token_1', env, db, 1, { now: t0 });

    assert.equal(s1.subscription.startDate, '2026-06-01 00:00:00');
    assert.equal(s1.subscription.expireDate, '2026-07-01 00:00:00');
    assert.equal(s1.subscription.isChainHead, true);

    const t1 = new Date('2026-06-10T08:30:00Z');
    const s2 = await verifyMyketPurchase('BUY_YEARS', 'chain_m_y_token_2', env, db, 1, { now: t1 });

    // S2 appends strictly to S1.expireDate (30 + 365 = 395 days total)
    assert.equal(s2.subscription.startDate, '2026-07-01 00:00:00');
    assert.equal(s2.subscription.expireDate, '2027-07-01 00:00:00');
    assert.equal(s2.subscription.isChainHead, true);

    // Predecessor S1 dates must remain untouched and is_chain_head demoted to 0
    const s1Row = sqlite.prepare('SELECT start_date, expire_date, is_chain_head FROM subscriptions WHERE id = ?').get(s1.subscription.id);
    assert.equal(s1Row.start_date, '2026-06-01 00:00:00');
    assert.equal(s1Row.expire_date, '2026-07-01 00:00:00');
    assert.equal(s1Row.is_chain_head, 0);

    // Single chain head per user invariant
    const headCount = sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions WHERE user_id = 1 AND is_chain_head = 1').get().c;
    assert.equal(headCount, 1);

    // Effective entitlement reports currently active segment (S1) and contiguous expiry (S2.expireDate)
    const entAtT1 = await getAuthoritativeProEntitlement(db, 1, { now: t1 });
    assert.equal(entAtT1.isPro, true);
    assert.equal(entAtT1.plan, 'BUY_MONTH');
    assert.equal(entAtT1.activeSubscription.id, s1.subscription.id);
    assert.equal(entAtT1.expireDate, '2027-07-01 00:00:00');
    assert.equal(entAtT1.chainHead.id, s2.subscription.id);
  });

  it('18. BUY_YEARS -> BUY_MONTH stacks 395 days cleanly in reverse SKU order', async () => {
    mockMyketFetch({ status: 200, orderIdPrefix: 'ord_chain_rev', body: { purchaseState: 0 } });
    const t0 = new Date('2026-06-01T00:00:00Z');
    const s1 = await verifyMyketPurchase('BUY_YEARS', 'chain_y_m_token_1', env, db, 1, { now: t0 });
    assert.equal(s1.subscription.expireDate, '2027-06-01 00:00:00');

    const t1 = new Date('2026-06-05T00:00:00Z');
    const s2 = await verifyMyketPurchase('BUY_MONTH', 'chain_y_m_token_2', env, db, 1, { now: t1 });
    assert.equal(s2.subscription.startDate, '2027-06-01 00:00:00');
    assert.equal(s2.subscription.expireDate, '2027-07-01 00:00:00');

    const ent = await getAuthoritativeProEntitlement(db, 1, { now: t1 });
    assert.equal(ent.isPro, true);
    assert.equal(ent.plan, 'BUY_YEARS');
    assert.equal(ent.expireDate, '2027-07-01 00:00:00');
  });

  it('21 & 22. Refunding S1 leaves future S2 & S3 intact/valid and new S4 appends to future S3 chain head', async () => {
    mockMyketFetch({ status: 200, orderIdPrefix: 'ord_future_policy', body: { purchaseState: 0 } });
    const t0 = new Date('2026-06-01T00:00:00Z');
    const s1 = await verifyMyketPurchase('BUY_MONTH', 'future_pol_tok_1', env, db, 1, { now: t0 }); // Jun 1 -> Jul 1
    const s2 = await verifyMyketPurchase('BUY_MONTH', 'future_pol_tok_2', env, db, 1, { now: t0 }); // Jul 1 -> Jul 31
    const s3 = await verifyMyketPurchase('BUY_YEARS', 'future_pol_tok_3', env, db, 1, { now: t0 }); // Jul 31 -> 2027-07-31

    // Refund S1 on Jun 5
    const tRefund = new Date('2026-06-05T00:00:00Z');
    const revRes = await applyRefundOrRevocation(db, {
      paymentId: s1.paymentId,
      targetStatus: 'REFUNDED',
      reason: 'customer refund S1',
      now: tRefund
    });
    assert.equal(revRes.payment.status, 'REFUNDED');
    assert.equal(revRes.subscription.status, 'REFUNDED');
    assert.equal(revRes.promotedChainHead.id, s3.subscription.id);

    // S2 and S3 remain ACTIVE, VERIFIED, and dates untouched
    const s2Row = sqlite.prepare('SELECT status, start_date, expire_date, is_chain_head FROM subscriptions WHERE id = ?').get(s2.subscription.id);
    const s3Row = sqlite.prepare('SELECT status, start_date, expire_date, is_chain_head FROM subscriptions WHERE id = ?').get(s3.subscription.id);
    assert.equal(s2Row.status, 'ACTIVE');
    assert.equal(s2Row.start_date, '2026-07-01 00:00:00');
    assert.equal(s2Row.expire_date, '2026-07-31 00:00:00');
    assert.equal(s3Row.status, 'ACTIVE');
    assert.equal(s3Row.start_date, '2026-07-31 00:00:00');
    assert.equal(s3Row.expire_date, '2027-07-31 00:00:00');
    assert.equal(s3Row.is_chain_head, 1);

    // On Jun 5 (gap left by refunded S1), user is NOT Pro yet because S2 starts Jul 1!
    const entOnJun5 = await getAuthoritativeProEntitlement(db, 1, { now: tRefund });
    assert.equal(entOnJun5.isPro, false);
    assert.equal(entOnJun5.plan, 'FREE');
    assert.equal(entOnJun5.expireDate, null);
    assert.equal(entOnJun5.chainHead.id, s3.subscription.id);
    assert.equal(entOnJun5.remainingSubscriptions.length, 2);

    // Owner-approved policy: user buys S4 on Jun 6 while only future-dated S2 & S3 remain -> MUST append to S3!
    const tBuyS4 = new Date('2026-06-06T00:00:00Z');
    const s4 = await verifyMyketPurchase('BUY_MONTH', 'future_pol_tok_4', env, db, 1, { now: tBuyS4 });
    assert.equal(s4.subscription.startDate, '2027-07-31 00:00:00');
    assert.equal(s4.subscription.expireDate, '2027-08-30 00:00:00');
    assert.equal(s4.subscription.isChainHead, true);

    // Verify S2 & S3 dates remained untouched
    assert.equal(sqlite.prepare('SELECT start_date FROM subscriptions WHERE id = ?').get(s2.subscription.id).start_date, '2026-07-01 00:00:00');
    assert.equal(sqlite.prepare('SELECT expire_date FROM subscriptions WHERE id = ?').get(s3.subscription.id).expire_date, '2027-07-31 00:00:00');

    // On Jul 2 (inside S2 window), user becomes Pro automatically with contiguous expiry through S4
    const entOnJul2 = await getAuthoritativeProEntitlement(db, 1, { now: new Date('2026-07-02T00:00:00Z') });
    assert.equal(entOnJul2.isPro, true);
    assert.equal(entOnJul2.activeSubscription.id, s2.subscription.id);
    assert.equal(entOnJul2.expireDate, '2027-08-30 00:00:00');
  });

  it('23, 24 & 25. Refunding/revoking chain head promotes nearest eligible predecessor, skips ineligible ones, or clears head if none qualify', async () => {
    mockMyketFetch({ status: 200, orderIdPrefix: 'ord_head_reconcile', body: { purchaseState: 0 } });
    const t0 = new Date('2026-01-01T00:00:00Z');
    const s1 = await verifyMyketPurchase('BUY_MONTH', 'rec_tok_1', env, db, 1, { now: t0 }); // Jan 1 -> Jan 31 (will be expired by Jun)

    // S2 purchased on Jun 1 (since S1 expired Jan 31, S2 starts Jun 1 -> Jul 1)
    const tJun1 = new Date('2026-06-01T00:00:00Z');
    const s2 = await verifyMyketPurchase('BUY_MONTH', 'rec_tok_2', env, db, 1, { now: tJun1 }); // Jun 1 -> Jul 1
    const s3 = await verifyMyketPurchase('BUY_MONTH', 'rec_tok_3', env, db, 1, { now: tJun1 }); // Jul 1 -> Jul 31 (ineligible once revoked)
    const s4 = await verifyMyketPurchase('BUY_MONTH', 'rec_tok_4', env, db, 1, { now: tJun1 }); // Jul 31 -> Aug 30 (head)

    // Revoke middle segment S3 on Jun 5
    const tJun5 = new Date('2026-06-05T00:00:00Z');
    await applyRefundOrRevocation(db, { paymentId: s3.paymentId, targetStatus: 'REVOKED', reason: 'chargeback', now: tJun5 });
    assert.equal(sqlite.prepare('SELECT is_chain_head FROM subscriptions WHERE id = ?').get(s4.subscription.id).is_chain_head, 1);

    // Refund head S4 on Jun 6 -> must skip revoked S3 and expired S1, promoting eligible S2!
    const tJun6 = new Date('2026-06-06T00:00:00Z');
    const afterS4Refund = await applyRefundOrRevocation(db, { paymentId: s4.paymentId, targetStatus: 'REFUNDED', reason: 'refund head', now: tJun6 });
    assert.equal(afterS4Refund.promotedChainHead?.id, s2.subscription.id);
    assert.equal(sqlite.prepare('SELECT is_chain_head FROM subscriptions WHERE id = ?').get(s2.subscription.id).is_chain_head, 1);
    assert.equal(sqlite.prepare('SELECT is_chain_head FROM subscriptions WHERE id = ?').get(s4.subscription.id).is_chain_head, 0);

    // Now refund S2 -> only expired S1 remains, so zero chain heads must remain!
    const afterS2Refund = await applyRefundOrRevocation(db, { paymentId: s2.paymentId, targetStatus: 'REFUNDED', reason: 'refund last eligible', now: tJun6 });
    assert.equal(afterS2Refund.promotedChainHead, null);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM subscriptions WHERE user_id = 1 AND is_chain_head = 1').get().c, 0);

    // Next purchase S5 starts cleanly at now (Jun 6)
    const s5 = await verifyMyketPurchase('BUY_MONTH', 'rec_tok_5', env, db, 1, { now: tJun6 });
    assert.equal(s5.subscription.startDate, '2026-06-06 00:00:00');
    assert.equal(s5.subscription.expireDate, '2026-07-06 00:00:00');
    assert.equal(s5.subscription.isChainHead, true);
  });

  // =========================================================================
  // 26-33. Entitlement Calculation & Quota Integration
  // =========================================================================

  it('26, 27 & 28. Active verified segment grants Pro + unlimited quota; future and expired segments do NOT', async () => {
    const nowMs = Date.now();
    const pastStart = toSqliteUtc(new Date(nowMs - 2 * 3600 * 1000));
    const futureEnd = toSqliteUtc(new Date(nowMs + 29 * 24 * 3600 * 1000));

    // Insert verified active segment for User 1
    const hActive = await hashPurchaseToken('ent_active_tok_1');
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (100, 1, 1, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(hActive);
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, purchase_token_hash, status, is_chain_head, start_date, expire_date)
       VALUES (100, 1, 1, 100, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', ?, 'ACTIVE', 1, ?, ?)`
    ).run(hActive, pastStart, futureEnd);

    const quotaPro = await getRemainingQuota(db, 1, env);
    assert.equal(quotaPro.isUnlimited, true);
    assert.equal(quotaPro.plan, 'BUY_MONTH');
    const reservationPro = await assertQuotaAvailable(db, 1, 'chat', env);
    assert.equal(reservationPro.isUnlimited, true);

    // User 2 has ONLY a future-dated verified segment (+10d .. +40d) -> MUST NOT grant Pro
    const hFuture = await hashPurchaseToken('ent_future_tok_2');
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (200, 2, 2, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(hFuture);
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, purchase_token_hash, status, is_chain_head, start_date, expire_date)
       VALUES (200, 2, 2, 200, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', ?, 'ACTIVE', 1, ?, ?)`
    ).run(
      hFuture,
      toSqliteUtc(new Date(nowMs + 10 * 24 * 3600 * 1000)),
      toSqliteUtc(new Date(nowMs + 40 * 24 * 3600 * 1000))
    );

    const quotaFuture = await getRemainingQuota(db, 2, env);
    assert.equal(quotaFuture.isUnlimited, false);
    assert.equal(quotaFuture.plan, 'FREE');
    assert.equal(quotaFuture.expireDate, null);
    assert.equal(quotaFuture.chatRemaining, 100);

    // Expired segment for User 3 -> MUST NOT grant Pro
    insertUser(sqlite, 3, 'Reza', 'reza@example.com');
    const hExpired = await hashPurchaseToken('ent_expired_tok_3');
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (300, 3, 3, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(hExpired);
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, purchase_token_hash, status, is_chain_head, start_date, expire_date)
       VALUES (300, 3, 3, 300, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', ?, 'ACTIVE', 1, ?, ?)`
    ).run(
      hExpired,
      toSqliteUtc(new Date(nowMs - 31 * 24 * 3600 * 1000)),
      toSqliteUtc(new Date(nowMs - 1 * 24 * 3600 * 1000))
    );

    const quotaExpired = await getRemainingQuota(db, 3, env);
    assert.equal(quotaExpired.isUnlimited, false);
    assert.equal(quotaExpired.plan, 'FREE');
  });

  it('29, 30, 31, 32 & 33. Unlinked/PENDING/REJECTED/REFUNDED/REVOKED payments, exact expire_date == now boundary, and is_chain_head=1 alone NEVER grant Pro', async () => {
    const now = new Date('2026-06-15T12:00:00Z');
    const start = '2026-06-01 00:00:00';
    const endFuture = '2026-07-01 00:00:00';

    // 29a. Unlinked payment_id = NULL even with is_chain_head = 1
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, status, is_chain_head, start_date, expire_date)
       VALUES (1, 1, 1, NULL, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', 'ACTIVE', 1, ?, ?)`
    ).run(start, endFuture);
    let ent = await getAuthoritativeProEntitlement(db, 1, { now });
    assert.equal(ent.isPro, false);

    // 29b. Linked PENDING and REJECTED payments
    for (const badPayStatus of ['PENDING', 'REJECTED', 'REFUNDED', 'REVOKED']) {
      sqlite.prepare('DELETE FROM subscriptions WHERE user_id = 1').run();
      sqlite.prepare('DELETE FROM payments WHERE user_id = 1').run();

      const h = await hashPurchaseToken(`bad_pay_${badPayStatus}`);
      sqlite.prepare(
        `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
         VALUES (10, 1, 1, 'BUY_MONTH', ?, ?)`
      ).run(h, badPayStatus);
      sqlite.prepare(
        `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, purchase_token_hash, status, is_chain_head, start_date, expire_date)
         VALUES (10, 1, 1, 10, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', ?, 'ACTIVE', 1, ?, ?)`
      ).run(h, start, endFuture);

      ent = await getAuthoritativeProEntitlement(db, 1, { now });
      assert.equal(ent.isPro, false, `Payment status ${badPayStatus} must never grant Pro`);
      assert.equal(ent.plan, 'FREE');
    }

    // 32 & 33. Exact half-open boundary: [start_date, expire_date)
    sqlite.prepare('DELETE FROM subscriptions WHERE user_id = 1').run();
    sqlite.prepare('DELETE FROM payments WHERE user_id = 1').run();
    const hBound = await hashPurchaseToken('boundary_exact_tok');
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (20, 1, 1, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(hBound);
    sqlite.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, plan_id, product_id, plan_type, purchase_token_hash, status, is_chain_head, start_date, expire_date)
       VALUES (20, 1, 1, 20, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', ?, 'ACTIVE', 1, '2026-06-01 00:00:00', '2026-07-01 00:00:00')`
    ).run(hBound);

    // At start_date == now -> Pro is TRUE
    const atStart = await getAuthoritativeProEntitlement(db, 1, { now: new Date('2026-06-01T00:00:00Z') });
    assert.equal(atStart.isPro, true);

    // At 1 second before expire_date -> Pro is TRUE
    const beforeEnd = await getAuthoritativeProEntitlement(db, 1, { now: new Date('2026-06-30T23:59:59Z') });
    assert.equal(beforeEnd.isPro, true);

    // At exact expire_date == now -> Pro MUST BE FALSE (even with is_chain_head = 1)
    const atExactEnd = await getAuthoritativeProEntitlement(db, 1, { now: new Date('2026-07-01T00:00:00Z') });
    assert.equal(atExactEnd.isPro, false);
    assert.equal(atExactEnd.plan, 'FREE');
    assert.equal(atExactEnd.expireDate, null);
  });

  // =========================================================================
  // 34-37. Account Deletion Audit & Cross-User Isolation
  // =========================================================================

  it('34 & 35 & 36. Account deletion preserves payments/subscriptions/idempotency audit records; cross-user & unauthenticated requests stay isolated', async () => {
    mockMyketFetch({ status: 200, body: { purchaseState: 0, orderId: 'ord_audit_1' } });
    const jwt1 = await issueSessionToken(sqlite, { id: 1, name: 'Ali', email: 'ali@example.com' }, env.JWT_SECRET);
    const jwt2 = await issueSessionToken(sqlite, { id: 2, name: 'Sara', email: 'sara@example.com' }, env.JWT_SECRET);

    // Unauthenticated endpoints fail closed
    const unauthStatus = await sendRequest('/api/subscription/status', { method: 'GET' }, env);
    assert.equal(unauthStatus.status, 401);
    const unauthVerify = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      body: { productId: 'BUY_MONTH', purchaseToken: 'some_token_12345' }
    }, env);
    assert.equal(unauthVerify.status, 401);

    // User 1 purchases Pro
    const verifyRes = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt1}` },
      body: { productId: 'BUY_MONTH', purchaseToken: 'audit_user1_token_abc' }
    }, env);
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.json.isPro, true);

    // User 2 status remains isolated FREE
    const user2Status = await sendRequest('/api/subscription/status', {
      method: 'GET',
      headers: { Authorization: `Bearer ${jwt2}` }
    }, env);
    assert.equal(user2Status.status, 200);
    assert.equal(user2Status.json.isPro, false);
    assert.equal(user2Status.json.isPremium, false);
    assert.equal(user2Status.json.plan, 'FREE');

    // Delete User 1 account
    sqlite.prepare('DELETE FROM users WHERE id = 1').run();
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);

    const pay = sqlite.prepare('SELECT user_id, original_user_id, status FROM payments').get();
    const sub = sqlite.prepare('SELECT user_id, original_user_id, status FROM subscriptions').get();
    const idemp = sqlite.prepare('SELECT user_id, original_user_id, status FROM purchase_idempotency_keys').get();
    assert.equal(pay.user_id, null);
    assert.equal(pay.original_user_id, 1);
    assert.equal(pay.status, 'VERIFIED');
    assert.equal(sub.user_id, null);
    assert.equal(sub.original_user_id, 1);
    assert.equal(idemp.user_id, null);
    assert.equal(idemp.original_user_id, 1);
  });

  // =========================================================================
  // 38-40. API Compatibility & Future-Only Verify Response
  // =========================================================================

  it('38 & 39 & 40. Preserves Android status/verify response fields and never sets isPro=true for future-only verify outcomes', async () => {
    mockMyketFetch({ status: 200, orderIdPrefix: 'ord_api_compat', body: { purchaseState: 0 } });
    const jwt1 = await issueSessionToken(sqlite, { id: 1, name: 'Ali', email: 'ali@example.com' }, env.JWT_SECRET);

    // Initial Free status
    const freeStatus = await sendRequest('/api/subscription/status', {
      method: 'GET',
      headers: { Authorization: `Bearer ${jwt1}` }
    }, env);
    assert.equal(freeStatus.status, 200);
    assert.equal(freeStatus.json.plan, 'FREE');
    assert.equal(freeStatus.json.isPro, false);
    assert.equal(freeStatus.json.isPremium, false);
    assert.equal(freeStatus.json.expireDate, null);
    assert.equal(freeStatus.json.chatRemaining, 100);
    assert.equal(freeStatus.json.chat_remaining, 100);
    assert.equal(freeStatus.json.imageAnalysisRemaining, 8);
    assert.equal(freeStatus.json.imageGenerationRemaining, 8);
    assert.equal(freeStatus.json.imageRemaining, 8);

    // S1 purchase -> Pro active
    const v1 = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt1}` },
      body: { productId: 'BUY_MONTH', purchaseToken: 'compat_tok_s1_12345' }
    }, env);
    assert.equal(v1.status, 200);
    assert.equal(v1.json.success, true);
    assert.equal(v1.json.verified, true);
    assert.equal(v1.json.restored, false);
    assert.equal(v1.json.isPro, true);
    assert.equal(v1.json.isPremium, true);
    assert.equal(v1.json.plan, 'BUY_MONTH');
    assert.ok(v1.json.expireDate);
    assert.equal(v1.json.subscription.plan, 'BUY_MONTH');
    assert.equal(v1.json.subscription.status, 'ACTIVE');
    assert.equal(v1.json.chatRemaining, 999999);
    assert.equal(v1.json.imageAnalysisRemaining, 999999);
    assert.equal(v1.json.imageGenerationRemaining, 999999);
    assert.equal(v1.json.imageRemaining, 999999);

    // S2 purchase stacked on S1
    const v2 = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt1}` },
      body: { productId: 'BUY_YEARS', purchaseToken: 'compat_tok_s2_67890' }
    }, env);
    assert.equal(v2.status, 200);

    // Refund S1 so only future-dated S2 remains (gap until S2.startDate)
    await applyRefundOrRevocation(db, {
      purchaseTokenHash: await hashPurchaseToken('compat_tok_s1_12345'),
      targetStatus: 'REFUNDED',
      reason: 'refund S1 before S2 starts'
    });

    // Purchase S3 via HTTP while only future-dated S2 remains!
    const v3 = await sendRequest('/api/subscription/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt1}` },
      body: { sku: 'BUY_MONTH', purchase_token: 'compat_tok_s3_future_only' }
    }, env);
    assert.equal(v3.status, 200);
    assert.equal(v3.json.success, true);
    assert.equal(v3.json.verified, true);
    assert.equal(v3.json.restored, false);
    // CRITICAL: Must NOT falsely report Pro while only future segments exist!
    assert.equal(v3.json.isPro, false);
    assert.equal(v3.json.isPremium, false);
    assert.equal(v3.json.plan, 'FREE');
    assert.equal(v3.json.expireDate, null);
    assert.equal(v3.json.activeSubscription, null);
    assert.equal(v3.json.purchasedProductId, 'BUY_MONTH');
    assert.equal(v3.json.subscription.startDate, v2.json.subscription.expireDate);
    assert.equal(v3.json.chainHead.id, v3.json.subscription.id);
    assert.equal(v3.json.remainingSubscriptions.length, 2);
    assert.equal(v3.json.chatRemaining, 100);
    assert.equal(v3.json.imageRemaining, 8);

    // Subsequent GET /api/subscription/status agrees authoritatively
    const afterStatus = await sendRequest('/api/subscription/status', {
      method: 'GET',
      headers: { Authorization: `Bearer ${jwt1}` }
    }, env);
    assert.equal(afterStatus.status, 200);
    assert.equal(afterStatus.json.isPro, false);
    assert.equal(afterStatus.json.isPremium, false);
    assert.equal(afterStatus.json.plan, 'FREE');
    assert.equal(afterStatus.json.expireDate, null);
    assert.equal(afterStatus.json.remainingSubscriptions.length, 2);
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  });
});
