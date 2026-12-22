import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.js';
import { generateToken, hashToken, hashPassword, DEFAULT_SESSION_TTL_SECONDS } from '../src/services/auth.js';
import { assertQuotaAvailable, commitUsageEvent, cancelUsageReservation, releaseExpiredReservations } from '../src/services/quota.js';
import { runScheduledCleanup } from '../src/services/cleanup.js';
import { toSqliteUtc, parseSqliteUtcMs } from '../src/services/subscription.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_ROOT = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(WORKER_ROOT, 'migrations');

const SQL_0001 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
const SQL_0002 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0002_d1_staging_schema.sql'), 'utf8');
const SQL_0003 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0003_subscription_ledger_alignment.sql'), 'utf8');
const SQL_0004 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0004_usage_event_reservation_identity.sql'), 'utf8');
const SQL_0005 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0005_user_registration_state.sql'), 'utf8');
const SQL_0006 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0006_quota_reservation_status_guard.sql'), 'utf8');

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
  sqlite.exec('BEGIN;');
  sqlite.exec(SQL_0006);
  sqlite.exec('COMMIT;');
  return { sqlite, db: createSqliteD1(sqlite) };
}

function createBaseEnv(db, overrides = {}) {
  return {
    DB: db,
    ENVIRONMENT: 'staging',
    JWT_SECRET: 'p6b1c_jwt_secret_a1b2c3d4e5f6g7h8i9j0',
    ADMIN_SECRET: 'p6b1c_admin_secret_z9y8x7w6v5u4t3s2',
    GROQ_API_KEY: 'gsk_p6b1c_test_key_1234567890abcdef',
    MYKET_ACCESS_TOKEN: 'p6b1c_myket_token_abc123',
    MYKET_PACKAGE_NAME: 'com.bigigpt.chr',
    ...overrides
  };
}

async function sendRequest(pathname, options = {}, env) {
  const req = new Request(`https://staging-test.local${pathname}`, {
    method: options.method || 'GET',
    headers: {
      'CF-Connecting-IP': options.ip || '198.51.100.77',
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

describe('BIGI GPT Phase 6B-1C — Additive Migrations 0004/0005, Reservation Identity & Registration Recovery (Local SQLite Only)', () => {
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

  it('MIG-0004 & MIG-0005: Preserves populated historical data, enforces reapplication guards, and leaves legacy NULL reservation tokens valid', () => {
    const pop = new DatabaseSync(':memory:');
    try {
      pop.exec(SQL_0001);
      pop.exec(SQL_0002);
      pop.exec('BEGIN;');
      pop.exec(SQL_0003);
      pop.exec('COMMIT;');

      // Seed representative historical records BEFORE applying 0004 & 0005
      pop.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'HistUser', 'hist@example.com', 'pbkdf2:salt:hash')`).run();
      pop.prepare(`INSERT INTO usage_events (user_id, event_type, created_at) VALUES (1, 'chat', '2026-10-01 08:00:00')`).run();
      pop.prepare(`INSERT INTO usage_events (user_id, event_type, created_at) VALUES (1, 'image_analysis', '2026-10-01 08:01:00')`).run();
      pop.prepare(`INSERT INTO user_usage (user_id, chat_count, image_analysis_count, image_generation_count, last_reset_date) VALUES (1, 12, 3, 2, '2026-10-01')`).run();

      // Apply 0004 & 0005 cleanly inside transactions matching D1 implicit migration tx
      pop.exec('BEGIN;');
      pop.exec(SQL_0004);
      pop.exec('COMMIT;');
      pop.exec('BEGIN;');
      pop.exec(SQL_0005);
      pop.exec('COMMIT;');

      // Historical usage_events remain intact with NULL reservation_token (no fabricated tokens)
      const histEvents = pop.prepare('SELECT event_type, reservation_token FROM usage_events ORDER BY id ASC').all();
      assert.equal(histEvents.length, 2);
      assert.equal(histEvents[0].reservation_token, null);
      assert.equal(histEvents[1].reservation_token, null);

      // Historical user_usage aggregate values preserved verbatim
      const histSummary = pop.prepare('SELECT chat_count, image_analysis_count, image_generation_count FROM user_usage WHERE user_id = 1').get();
      assert.deepEqual(
        { chat_count: histSummary.chat_count, image_analysis_count: histSummary.image_analysis_count, image_generation_count: histSummary.image_generation_count },
        { chat_count: 12, image_analysis_count: 3, image_generation_count: 2 }
      );

      // Historical users default to ACTIVE with NULL registration_expires_at
      const histUser = pop.prepare('SELECT registration_state, registration_expires_at FROM users WHERE id = 1').get();
      assert.equal(histUser.registration_state, 'ACTIVE');
      assert.equal(histUser.registration_expires_at, null);

      // Multiple legacy NULL reservation tokens remain allowed
      pop.prepare(`INSERT INTO usage_events (user_id, event_type, created_at, reservation_token) VALUES (1, 'chat', '2026-10-01 09:00:00', NULL)`).run();
      pop.prepare(`INSERT INTO usage_events (user_id, event_type, created_at, reservation_token) VALUES (1, 'chat', '2026-10-01 09:01:00', NULL)`).run();
      assert.equal(pop.prepare('SELECT chat_count FROM user_usage WHERE user_id = 1').get().chat_count, 14);

      // Verify required indexes & triggers exist
      const objects = pop.prepare(`SELECT type, name FROM sqlite_master WHERE name LIKE '%reservation%' OR name LIKE '%registration%' OR name LIKE '%sync_user_usage%'`).all();
      const names = new Set(objects.map((o) => o.name));
      assert.ok(names.has('idx_usage_events_reservation_token_unique'));
      assert.ok(names.has('trg_usage_events_reservation_check'));
      assert.ok(names.has('trg_usage_events_sync_user_usage'));
      assert.ok(names.has('trg_quota_reservations_commit_guard'));
      assert.ok(names.has('idx_users_pending_registration'));

      // Reapplying 0004 or 0005 MUST fail immediately via migration guard
      assert.throws(() => {
        pop.exec('BEGIN;');
        try { pop.exec(SQL_0004); pop.exec('COMMIT;'); } catch (e) { pop.exec('ROLLBACK;'); throw e; }
      });
      assert.throws(() => {
        pop.exec('BEGIN;');
        try { pop.exec(SQL_0005); pop.exec('COMMIT;'); } catch (e) { pop.exec('ROLLBACK;'); throw e; }
      });

      // Migration tracking table records 0001..0005 exactly once each
      const migrationNames = pop.prepare('SELECT name FROM migrations ORDER BY id ASC').all().map((r) => r.name);
      assert.deepEqual(migrationNames, [
        '0001_initial_schema.sql',
        '0002_d1_staging_schema.sql',
        '0003_subscription_ledger_alignment.sql',
        '0004_usage_event_reservation_identity.sql',
        '0005_user_registration_state.sql'
      ]);

      // Foreign key check passes cleanly
      assert.equal(pop.prepare('PRAGMA foreign_key_check').all().length, 0);
    } finally {
      pop.close();
    }
  });

  it('MIG-0004 Failure Rollback: Rolled-back migration leaves no 0004 marker or partial column', () => {
    const temp = new DatabaseSync(':memory:');
    try {
      temp.exec(SQL_0001);
      temp.exec(SQL_0002);
      temp.exec('BEGIN;');
      temp.exec(SQL_0003);
      temp.exec('COMMIT;');

      // Inject failure mid-transaction before completion marker
      assert.throws(() => {
        temp.exec('BEGIN;');
        try {
          temp.exec(SQL_0004.replace("INSERT INTO migrations (name) VALUES ('0004_usage_event_reservation_identity.sql');", 'SELECT * FROM nonexistent_table_boom;'));
          temp.exec('COMMIT;');
        } catch (err) {
          temp.exec('ROLLBACK;');
          throw err;
        }
      });

      assert.equal(temp.prepare(`SELECT COUNT(*) AS c FROM migrations WHERE name = '0004_usage_event_reservation_identity.sql'`).get().c, 0);
      const cols = temp.prepare(`PRAGMA table_info('usage_events')`).all().map((c) => c.name);
      assert.equal(cols.includes('reservation_token'), false);
    } finally {
      temp.close();
    }
  });

  it('QUOTA-01 Exact Identity: Rejects duplicate tokens, wrong user/action, direct COMMITTED without event, and separates same-second reservations', async () => {
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U1', 'u1@example.com', 'pbkdf2:salt:hash')`).run();
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (2, 'U2', 'u2@example.com', 'pbkdf2:salt:hash')`).run();

    const sameSecond = '2026-12-01 12:00:00';
    const r1 = await assertQuotaAvailable(db, 1, 'chat', env, { now: sameSecond });
    const r2 = await assertQuotaAvailable(db, 1, 'chat', env, { now: sameSecond });
    assert.notEqual(r1.reservationId, r2.reservationId);

    // 1. Direct SQL transition PENDING -> COMMITTED without matching usage_events row MUST abort!
    assert.throws(
      () => sqlite.prepare(`UPDATE quota_reservations SET status = 'COMMITTED' WHERE reservation_token = ?`).run(r1.reservationId),
      /MISSING_USAGE_EVENT_FOR_COMMIT/
    );

    // 2. Direct SQL usage_events insert with wrong user_id or wrong event_type MUST abort!
    assert.throws(
      () => sqlite.prepare(`INSERT INTO usage_events (user_id, event_type, created_at, reservation_token) VALUES (2, 'chat', ?, ?)`).run(sameSecond, r1.reservationId),
      /INVALID_RESERVATION_FOR_USAGE_EVENT/
    );
    assert.throws(
      () => sqlite.prepare(`INSERT INTO usage_events (user_id, event_type, created_at, reservation_token) VALUES (1, 'image_analysis', ?, ?)`).run(sameSecond, r1.reservationId),
      /INVALID_RESERVATION_FOR_USAGE_EVENT/
    );

    // 3. Commit r1 at sameSecond -> exact event linked to r1, user_usage=1
    await commitUsageEvent(db, 1, r1.reservationId, 'chat', false, env, { now: sameSecond });
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(r1.reservationId).status, 'COMMITTED');
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(r2.reservationId).status, 'PENDING');
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);

    // 4. Duplicate usage_events row for r1 rejected at DB level (UNIQUE constraint / reservation trigger)
    assert.throws(() => {
      sqlite.prepare(`INSERT INTO usage_events (user_id, event_type, created_at, reservation_token) VALUES (1, 'chat', ?, ?)`).run(sameSecond, r1.reservationId);
    });
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);

    // 5. Same-second fault on r2 (silent skip of stmt 0): even though r1's event exists at the EXACT SAME UTC SECOND,
    //    r2 MUST STILL ABORT and roll back because identity is matched strictly on reservation_token!
    const skipFirstStmtDb = {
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
    await assert.rejects(
      () => commitUsageEvent(skipFirstStmtDb, 1, r2.reservationId, 'chat', false, env, { now: sameSecond }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_COMMIT_FAILED'
    );
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(r2.reservationId).status, 'PENDING');
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);

    // 6. Real commit of r2 in the exact same UTC second succeeds independently -> usage_events=2, user_usage=2
    const afterR2 = await commitUsageEvent(db, 1, r2.reservationId, 'chat', false, env, { now: sameSecond });
    assert.equal(afterR2.chatUsed, 2);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 2);
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 2);
  });

  it('AUTH-01 Registration State Machine: PENDING isolation, no email takeover, double-outage safety, concurrent register, response interruption, financial preservation & cron cleanup', async () => {
    const nowMs = Math.floor(Date.now() / 1000) * 1000;
    const pastUtc = toSqliteUtc(new Date(nowMs - 20 * 60 * 1000));
    const futureUtc = toSqliteUtc(new Date(nowMs + 20 * 60 * 1000));
    const pwHash = await hashPassword('Password123');

    // 1. Seed a PENDING account (simulating double DB outage where compensating DELETE also failed)
    sqlite.prepare(
      `INSERT INTO users (id, name, email, password_hash, registration_state, registration_expires_at)
       VALUES (10, 'PendingUser', 'pending@example.com', ?, 'PENDING', ?)`
    ).run(pwHash, pastUtc);

    // PENDING account CANNOT login (returns generic 401)
    const pendingLogin = await sendRequest('/api/auth/login', {
      method: 'POST',
      body: { email: 'pending@example.com', password: 'Password123' }
    }, env);
    assert.equal(pendingLogin.status, 401);

    // PENDING account with a valid JWT + session row CANNOT access protected routes
    const pendingToken = await generateToken({ id: 10, email: 'pending@example.com', name: 'PendingUser' }, env.JWT_SECRET, DEFAULT_SESSION_TTL_SECONDS, { nowMs });
    sqlite.prepare(
      `INSERT INTO sessions (user_id, token_hash, created_at, expires_at, revoked_at)
       VALUES (10, ?, ?, ?, NULL)`
    ).run(await hashToken(pendingToken), toSqliteUtc(new Date(nowMs)), toSqliteUtc(new Date(nowMs + DEFAULT_SESSION_TTL_SECONDS * 1000)));
    const pendingMe = await sendRequest('/api/auth/me', {
      headers: { Authorization: `Bearer ${pendingToken}` }
    }, env);
    assert.equal(pendingMe.status, 401);

    // Remove the synthetic session so we can test unauthenticated claim & cleanup behavior
    sqlite.prepare('DELETE FROM sessions WHERE user_id = 10').run();

    // Unauthenticated user CANNOT claim PENDING account using email alone (returns 409)
    const claimAttempt = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Attacker', email: 'pending@example.com', password: 'DifferentPassword1' }
    }, env);
    assert.equal(claimAttempt.status, 409);

    // 2. Seed a non-expired PENDING user (must NOT be purged) + a PENDING user with payment history (MUST NEVER be deleted!)
    sqlite.prepare(
      `INSERT INTO users (id, name, email, password_hash, registration_state, registration_expires_at)
       VALUES (11, 'FreshPending', 'fresh@example.com', ?, 'PENDING', ?)`
    ).run(pwHash, futureUtc);

    sqlite.prepare(
      `INSERT INTO users (id, name, email, password_hash, registration_state, registration_expires_at)
       VALUES (12, 'PaidPending', 'paid@example.com', ?, 'PENDING', ?)`
    ).run(pwHash, pastUtc);
    sqlite.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 12, 12, 'BUY_MONTH', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'VERIFIED')`
    ).run();

    // Run scheduled cleanup: ONLY expired abandoned PENDING user #10 (zero sessions/payments/subscriptions) is deleted!
    const report = await runScheduledCleanup(env, { now: new Date(nowMs) });
    assert.equal(report.pendingRegistrationsDeleted, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM users WHERE id = 10').get().c, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM users WHERE id = 11').get().c, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM users WHERE id = 12').get().c, 1);

    // After cleanup, legitimate retry with pending@example.com succeeds cleanly with 201 + aligned JWT/session!
    const retryOk = await sendRequest('/api/auth/register', {
      method: 'POST',
      body: { name: 'Recovered', email: 'pending@example.com', password: 'Password123' }
    }, env);
    assert.equal(retryOk.status, 201);
    const activeRow = sqlite.prepare('SELECT id, registration_state, registration_expires_at FROM users WHERE email = ?').get('pending@example.com');
    assert.equal(activeRow.registration_state, 'ACTIVE');
    assert.equal(activeRow.registration_expires_at, null);

    // 3. Concurrent duplicate registration requests -> exactly one succeeds (201) and one gets 409!
    const [c1, c2] = await Promise.all([
      sendRequest('/api/auth/register', {
        method: 'POST',
        ip: '198.51.100.88',
        body: { name: 'Race1', email: 'race@example.com', password: 'Password123' }
      }, env),
      sendRequest('/api/auth/register', {
        method: 'POST',
        ip: '198.51.100.89',
        body: { name: 'Race2', email: 'race@example.com', password: 'Password123' }
      }, env)
    ]);
    assert.deepEqual([c1.status, c2.status].sort(), [201, 409]);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM users WHERE email = 'race@example.com'`).get().c, 1);

    // 4. Simulated HTTP response interruption after activation succeeded -> user IS ACTIVE and logs in cleanly; re-register returns 409
    const droppedResponse = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '198.51.100.90',
      body: { name: 'Interrupted', email: 'interrupted@example.com', password: 'Password123' }
    }, env);
    assert.equal(droppedResponse.status, 201); // commit completed before simulated client drop
    const reReg = await sendRequest('/api/auth/register', {
      method: 'POST',
      ip: '198.51.100.90',
      body: { name: 'Interrupted', email: 'interrupted@example.com', password: 'Password123' }
    }, env);
    assert.equal(reReg.status, 409);

    const recoverLogin = await sendRequest('/api/auth/login', {
      method: 'POST',
      ip: '198.51.100.90',
      body: { email: 'interrupted@example.com', password: 'Password123' }
    }, env);
    assert.equal(recoverLogin.status, 200);
    const loginSession = sqlite.prepare('SELECT created_at, expires_at FROM sessions WHERE token_hash = ?').get(await hashToken(recoverLogin.json.token));
    assert.ok(parseSqliteUtcMs(loginSession.expires_at) > parseSqliteUtcMs(loginSession.created_at));
  });

  it('QUOTA-01 Defect B (Phase 6B-1D-A): Rejects expired/cancelled/missing/zero-row/duplicate commits and prevents HTTP 200 on /api/chat and /api/images/*', async () => {
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'Q1B', 'q1b@example.com', 'pbkdf2:salt:hash')`).run();
    const fixedNow = '2026-12-10 10:00:00';
    const afterTtl = '2026-12-10 10:05:00';

    // 1. Valid PENDING -> COMMITTED succeeds and increments usage exactly once
    const validResv = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow });
    const okQuota = await commitUsageEvent(db, 1, validResv.reservationId, 'chat', false, env, { now: fixedNow });
    assert.equal(okQuota.chatUsed, 1);
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(validResv.reservationId).status, 'COMMITTED');
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);

    // 2. Repeated commit after COMMITTED rejects safely and does not double-charge
    await assert.rejects(
      () => commitUsageEvent(db, 1, validResv.reservationId, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_ALREADY_COMMITTED' && !e.message.includes(validResv.reservationId)
    );
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);

    // 3. Existing cancellation behavior remains valid (PENDING -> CANCELLED); commit after CANCELLED is rejected
    const cancelResv = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow });
    await cancelUsageReservation(db, 1, cancelResv.reservationId);
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(cancelResv.reservationId).status, 'CANCELLED');
    await assert.rejects(
      () => commitUsageEvent(db, 1, cancelResv.reservationId, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_CANCELLED' && !e.message.includes(cancelResv.reservationId)
    );
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(cancelResv.reservationId).status, 'CANCELLED');

    // 4. Existing expiration behavior remains valid (PENDING -> EXPIRED); commit after EXPIRED is rejected
    const expResv = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow });
    const expiredCount = await releaseExpiredReservations(db, { userId: 1, now: afterTtl });
    assert.equal(expiredCount, 1);
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(expResv.reservationId).status, 'EXPIRED');
    await assert.rejects(
      () => commitUsageEvent(db, 1, expResv.reservationId, 'chat', false, env, { now: afterTtl }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_EXPIRED' && !e.message.includes(expResv.reservationId)
    );
    assert.equal(sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(expResv.reservationId).status, 'EXPIRED');

    // 5. Missing reservation cannot produce a success-shaped result
    await assert.rejects(
      () => commitUsageEvent(db, 1, 'missing_resv_token', 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_NOT_FOUND' && !e.message.includes('missing_resv_token')
    );

    // 6. Zero-row batch result cannot produce a success-shaped result even if quota query would succeed
    const zeroBatchDb = {
      prepare: db.prepare.bind(db),
      async batch() {
        return [
          { success: true, results: [], meta: { changes: 0 } },
          { success: true, results: [], meta: { changes: 0 } }
        ];
      }
    };
    const pendingResv = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow });
    await assert.rejects(
      () => commitUsageEvent(zeroBatchDb, 1, pendingResv.reservationId, 'chat', false, env, { now: fixedNow }),
      (e) => e.statusCode === 503 && e.code === 'QUOTA_RESERVATION_NOT_COMMITTABLE' && !e.message.includes(pendingResv.reservationId)
    );

    // No extra usage event was added by any rejected commit
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 1);
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);

    // 7. Callers (/api/chat, /api/images/analyze, /api/images/generate) MUST NOT return HTTP 200
    //    when reservation expires mid-AI before commitUsageEvent executes.
    const nowMs = Math.floor(Date.now() / 1000) * 1000;
    const token = await generateToken({ id: 1, email: 'q1b@example.com', name: 'Q1B' }, env.JWT_SECRET, DEFAULT_SESSION_TTL_SECONDS, { nowMs });
    sqlite.prepare(
      `INSERT INTO sessions (user_id, token_hash, created_at, expires_at, revoked_at)
       VALUES (1, ?, ?, ?, NULL)`
    ).run(await hashToken(token), toSqliteUtc(new Date(nowMs)), toSqliteUtc(new Date(nowMs + DEFAULT_SESSION_TTL_SECONDS * 1000)));

    const originalFetch = globalThis.fetch;
    try {
      const expireAllPending = () => {
        sqlite.prepare(`UPDATE quota_reservations SET status = 'EXPIRED' WHERE user_id = 1 AND status = 'PENDING'`).run();
      };

      globalThis.fetch = async (url) => {
        if (String(url).includes('api.groq.com')) {
          expireAllPending();
          return new Response(JSON.stringify({ choices: [{ message: { content: 'AI reply' } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      const callerEnv = createBaseEnv(db, {
        AI: {
          async run() {
            expireAllPending();
            return new Uint8Array(128).fill(3).buffer;
          }
        }
      });

      const chatRes = await sendRequest('/api/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: { message: 'سلام تست انقضا' }
      }, callerEnv);
      assert.equal(chatRes.status, 503);
      assert.equal(chatRes.json.success, false);
      assert.equal(chatRes.json.code, 'QUOTA_RESERVATION_EXPIRED');
      assert.equal(chatRes.text.includes('resv_'), false);

      const analyzeRes = await sendRequest('/api/images/analyze', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          mime_type: 'image/png',
          prompt: 'توصیف تصویر'
        }
      }, callerEnv);
      assert.equal(analyzeRes.status, 503);
      assert.equal(analyzeRes.json.success, false);
      assert.equal(analyzeRes.json.code, 'QUOTA_RESERVATION_EXPIRED');
      assert.equal(analyzeRes.text.includes('resv_'), false);

      const genRes = await sendRequest('/api/images/generate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: { prompt: 'draw a blue cat in a garden' }
      }, callerEnv);
      assert.equal(genRes.status, 503);
      assert.equal(genRes.json.success, false);
      assert.equal(genRes.json.code, 'QUOTA_RESERVATION_EXPIRED');
      assert.equal(genRes.text.includes('resv_'), false);

      // Still only the single valid commit from step 1
      assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 1);
      assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('MIG-0006 (Phase 6B-1D-A2): Enforces PENDING-only transitions to COMMITTED at DB level without breaking valid transitions or migration 0004 guard', async () => {
    // 1. Trigger exists and reapplying 0006 fails immediately via migration guard
    const triggerRow = sqlite.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_quota_reservations_commit_state_guard'`
    ).get();
    assert.ok(triggerRow);

    const migrationNames = sqlite.prepare('SELECT name FROM migrations ORDER BY id ASC').all().map((r) => r.name);
    assert.deepEqual(migrationNames, [
      '0001_initial_schema.sql',
      '0002_d1_staging_schema.sql',
      '0003_subscription_ledger_alignment.sql',
      '0004_usage_event_reservation_identity.sql',
      '0005_user_registration_state.sql',
      '0006_quota_reservation_status_guard.sql'
    ]);

    assert.throws(() => {
      sqlite.exec('BEGIN;');
      try {
        sqlite.exec(SQL_0006);
        sqlite.exec('COMMIT;');
      } catch (err) {
        sqlite.exec('ROLLBACK;');
        throw err;
      }
    });

    // 2. Rolled-back 0006 leaves no marker or trigger
    const temp = new DatabaseSync(':memory:');
    try {
      temp.exec(SQL_0001);
      temp.exec(SQL_0002);
      temp.exec('BEGIN;');
      temp.exec(SQL_0003);
      temp.exec('COMMIT;');
      temp.exec('BEGIN;');
      temp.exec(SQL_0004);
      temp.exec('COMMIT;');
      temp.exec('BEGIN;');
      temp.exec(SQL_0005);
      temp.exec('COMMIT;');

      assert.throws(() => {
        temp.exec('BEGIN;');
        try {
          temp.exec(
            SQL_0006.replace(
              "INSERT INTO migrations (name) VALUES ('0006_quota_reservation_status_guard.sql');",
              'SELECT * FROM nonexistent_table_boom;'
            )
          );
          temp.exec('COMMIT;');
        } catch (err) {
          temp.exec('ROLLBACK;');
          throw err;
        }
      });

      assert.equal(
        temp.prepare(`SELECT COUNT(*) AS c FROM migrations WHERE name = '0006_quota_reservation_status_guard.sql'`).get().c,
        0
      );
      assert.equal(
        temp.prepare(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_quota_reservations_commit_state_guard'`).get().c,
        0
      );
    } finally {
      temp.close();
    }

    // 3. Seed user & reservations to verify every transition under BOTH 0004 & 0006 triggers
    sqlite.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'GuardU', 'guard@example.com', 'pbkdf2:salt:hash')`).run();
    const fixedNow = '2026-12-15 10:00:00';
    const afterTtl = '2026-12-15 10:05:00';

    // 3a. PENDING -> COMMITTED without matching usage_events row MUST abort via 0004 trigger
    const rCommit = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow });
    assert.throws(
      () => sqlite.prepare(`UPDATE quota_reservations SET status = 'COMMITTED' WHERE reservation_token = ?`).run(rCommit.reservationId),
      /MISSING_USAGE_EVENT_FOR_COMMIT/
    );
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rCommit.reservationId).status,
      'PENDING'
    );

    // 3b. PENDING -> COMMITTED WITH matching usage_events row succeeds (via both commitUsageEvent and trigger coexistence)
    await commitUsageEvent(db, 1, rCommit.reservationId, 'chat', false, env, { now: fixedNow });
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rCommit.reservationId).status,
      'COMMITTED'
    );

    // 3c. COMMITTED -> COMMITTED direct status update MUST abort via 0006 trigger
    assert.throws(
      () => sqlite.prepare(`UPDATE quota_reservations SET status = 'COMMITTED' WHERE reservation_token = ?`).run(rCommit.reservationId),
      /INVALID_RESERVATION_STATUS_TRANSITION/
    );
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rCommit.reservationId).status,
      'COMMITTED'
    );

    // 3d. PENDING -> CANCELLED remains valid; CANCELLED -> COMMITTED MUST abort via 0006 trigger
    const rCancel = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow });
    await cancelUsageReservation(db, 1, rCancel.reservationId);
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rCancel.reservationId).status,
      'CANCELLED'
    );
    assert.throws(
      () => sqlite.prepare(`UPDATE quota_reservations SET status = 'COMMITTED' WHERE reservation_token = ?`).run(rCancel.reservationId),
      /INVALID_RESERVATION_STATUS_TRANSITION/
    );
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rCancel.reservationId).status,
      'CANCELLED'
    );

    // 3e. PENDING -> EXPIRED remains valid; EXPIRED -> COMMITTED MUST abort via 0006 trigger
    const rExpire = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow });
    const released = await releaseExpiredReservations(db, { userId: 1, now: afterTtl });
    assert.equal(released, 1);
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rExpire.reservationId).status,
      'EXPIRED'
    );
    assert.throws(
      () => sqlite.prepare(`UPDATE quota_reservations SET status = 'COMMITTED' WHERE reservation_token = ?`).run(rExpire.reservationId),
      /INVALID_RESERVATION_STATUS_TRANSITION/
    );
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rExpire.reservationId).status,
      'EXPIRED'
    );

    // 3f. Existing idempotent reopen transition CANCELLED/EXPIRED -> PENDING remains valid,
    //     and then committing with matching usage_events succeeds via 0004 + 0006 together
    const rIdem = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow, idempotencyKey: 'reopen_key_0006' });
    await cancelUsageReservation(db, 1, rIdem.reservationId);
    const rReopened = await assertQuotaAvailable(db, 1, 'chat', env, { now: fixedNow, idempotencyKey: 'reopen_key_0006' });
    assert.equal(rReopened.reservationId, rIdem.reservationId);
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rIdem.reservationId).status,
      'PENDING'
    );
    await commitUsageEvent(db, 1, rReopened.reservationId, 'chat', false, env, { now: fixedNow });
    assert.equal(
      sqlite.prepare(`SELECT status FROM quota_reservations WHERE reservation_token = ?`).get(rIdem.reservationId).status,
      'COMMITTED'
    );

    // Confirm foreign key integrity and exact usage count (rCommit + rReopened = 2)
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE user_id = 1`).get().c, 2);
    assert.equal(sqlite.prepare(`SELECT chat_count FROM user_usage WHERE user_id = 1`).get().chat_count, 2);
    assert.equal(sqlite.prepare('PRAGMA foreign_key_check').all().length, 0);
  });
});
