import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migrations');

const SQL_0001 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
const SQL_0002 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0002_d1_staging_schema.sql'), 'utf8');
const SQL_0003 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0003_subscription_ledger_alignment.sql'), 'utf8');

function sha256Hex(label) {
  return crypto.createHash('sha256').update(label).digest('hex');
}

function createMigratedDb({ populateLegacyBefore0003 = false, useTransaction = true } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(SQL_0001);
  db.exec(SQL_0002);

  if (populateLegacyBefore0003) {
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash) VALUES (1, 'Legacy User', 'legacy@example.com', 'pbkdf2:aa:bb')`
    ).run();
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash) VALUES (2, 'Second User', 'second@example.com', 'pbkdf2:cc:dd')`
    ).run();
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, plan_id, plan_type, product_id, status, purchase_token, start_date, expire_date)
       VALUES (10, 1, 'BUY_MONTH', 'MONTHLY', 'BUY_MONTH', 'ACTIVE', 'legacy-opaque-col-value-1', '2026-01-01 00:00:00', '2026-01-31 00:00:00')`
    ).run();
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, plan_id, plan_type, product_id, status, purchase_token, start_date, expire_date)
       VALUES (11, 1, 'BUY_YEARS', 'YEARLY', 'BUY_YEARS', 'ACTIVE', 'legacy-opaque-col-value-2', '2026-01-31 00:00:00', '2027-01-31 00:00:00')`
    ).run();
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, plan_id, plan_type, product_id, status, purchase_token, start_date, expire_date)
       VALUES (12, 2, 'BUY_MONTH', 'MONTHLY', 'BUY_MONTH', 'ACTIVE', 'legacy-opaque-col-value-3', '2026-02-01 00:00:00', '2026-03-03 00:00:00')`
    ).run();
    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, subscription_id, product_id, myket_transaction_id, amount, currency, status)
       VALUES (20, 1, 1, 10, 'BUY_MONTH', 'tx_legacy_20', 0, 'IRR', 'VERIFIED')`
    ).run();
    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, subscription_id, product_id, myket_transaction_id, amount, currency, status)
       VALUES (21, 1, 1, 11, 'BUY_YEARS', 'tx_legacy_21', 500000, 'IRR', 'VERIFIED')`
    ).run();
    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, subscription_id, product_id, myket_transaction_id, amount, currency, status)
       VALUES (22, 2, 2, 12, 'BUY_MONTH', 'tx_legacy_22', 0, 'IRR', 'VERIFIED')`
    ).run();
  }

  if (useTransaction) {
    db.exec('BEGIN;');
    try {
      db.exec(SQL_0003);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  } else {
    db.exec(SQL_0003);
  }
  return db;
}

describe('Phase B2 Migration 0003 Validation Suite (Local SQLite Only)', () => {
  let db;

  beforeEach(() => {
    db = createMigratedDb();
  });

  afterEach(() => {
    if (db) db.close();
  });

  it('1 & 2. Applies 0001 -> 0002 -> 0003 cleanly and passes PRAGMA foreign_key_check', () => {
    const applied = db.prepare('SELECT name FROM migrations ORDER BY id ASC').all().map((r) => r.name);
    assert.deepEqual(applied, [
      '0001_initial_schema.sql',
      '0002_d1_staging_schema.sql',
      '0003_subscription_ledger_alignment.sql'
    ]);

    const fkErrors = db.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, []);

    // Applying 0002 twice on the baseline must fail (legacy non-idempotent ALTER safety check)
    const baselineOnly = new DatabaseSync(':memory:');
    baselineOnly.exec(SQL_0001);
    baselineOnly.exec(SQL_0002);
    assert.throws(() => baselineOnly.exec(SQL_0002), /duplicate column name/i);
    baselineOnly.close();
  });

  it('3 & 19. Verifies required columns, nullable financial fields, and complete removal of raw purchase_token column', () => {
    const paymentCols = db.prepare('PRAGMA table_info(payments)').all();
    const paymentColNames = paymentCols.map((c) => c.name);
    for (const required of [
      'id', 'user_id', 'original_user_id', 'subscription_id', 'product_id',
      'purchase_token_hash', 'myket_transaction_id', 'idempotency_key',
      'amount', 'currency', 'status', 'purchase_state', 'consumption_state',
      'purchase_time_ms', 'verification_payload', 'paid_at', 'verified_at',
      'refunded_at', 'revoked_at', 'revocation_reason', 'created_at', 'updated_at'
    ]) {
      assert.ok(paymentColNames.includes(required), `payments missing ${required}`);
    }
    assert.equal(paymentColNames.includes('purchase_token'), false);

    // amount and currency must remain nullable with NULL defaults
    const amountCol = paymentCols.find((c) => c.name === 'amount');
    const currencyCol = paymentCols.find((c) => c.name === 'currency');
    assert.equal(amountCol.notnull, 0);
    assert.equal(currencyCol.notnull, 0);

    const subCols = db.prepare('PRAGMA table_info(subscriptions)').all();
    const subColNames = subCols.map((c) => c.name);
    for (const required of [
      'id', 'user_id', 'original_user_id', 'payment_id', 'plan_id', 'product_id',
      'plan_type', 'purchase_token_hash', 'status', 'is_chain_head',
      'start_date', 'expire_date', 'refunded_at', 'revoked_at',
      'revocation_reason', 'created_at', 'updated_at'
    ]) {
      assert.ok(subColNames.includes(required), `subscriptions missing ${required}`);
    }
    // Raw purchase_token column must NOT exist anywhere in final tables
    assert.equal(subColNames.includes('purchase_token'), false);

    const idempCols = db.prepare('PRAGMA table_info(purchase_idempotency_keys)').all().map((c) => c.name);
    assert.equal(idempCols.includes('purchase_token'), false);
    assert.ok(idempCols.includes('purchase_token_hash'));
    assert.ok(idempCols.includes('idempotency_key'));
    assert.ok(idempCols.includes('original_user_id'));

    // Also verify pre-populated legacy rows preserve non-secret data and links without retaining raw tokens
    const populated = createMigratedDb({ populateLegacyBefore0003: true });
    const migratedSub = populated.prepare('SELECT * FROM subscriptions WHERE id = 10').get();
    assert.equal(migratedSub.user_id, 1);
    assert.equal(migratedSub.original_user_id, 1);
    assert.equal(migratedSub.payment_id, 20);
    assert.equal(migratedSub.product_id, 'BUY_MONTH');
    assert.equal(migratedSub.plan_type, 'MONTHLY');
    assert.equal(migratedSub.is_chain_head, 0);
    assert.equal(migratedSub.purchase_token_hash, null);
    assert.equal(Object.hasOwn(migratedSub, 'purchase_token'), false);
    const migratedHeadSub = populated.prepare('SELECT * FROM subscriptions WHERE id = 11').get();
    assert.equal(migratedHeadSub.is_chain_head, 1);
    assert.equal(migratedHeadSub.payment_id, 21);
    populated.close();
  });

  it('4 & 5. Accepts valid lowercase 64-char hex hashes and rejects invalid hash formats', () => {
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U1', 'u1@example.com', 'h')`).run();

    const validHash = sha256Hex('valid-digest-input-1');
    const validHash2 = sha256Hex('valid-digest-input-2');
    const validHash3 = sha256Hex('valid-digest-input-3');

    // Valid payment statuses including PENDING, VERIFIED, REJECTED, REFUNDED, nullable amount/currency
    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 1, 1, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(validHash);

    const storedPayment = db.prepare('SELECT amount, currency, purchase_token_hash, status FROM payments WHERE id = 1').get();
    assert.equal(storedPayment.amount, null);
    assert.equal(storedPayment.currency, null);
    assert.equal(storedPayment.purchase_token_hash, validHash);
    assert.equal(storedPayment.status, 'VERIFIED');

    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (2, 1, 1, 'BUY_YEARS', ?, 'REJECTED')`
    ).run(validHash2);

    db.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, product_id, plan_id, plan_type, purchase_token_hash, status, is_chain_head)
       VALUES (1, 1, 1, 1, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', ?, 'ACTIVE', 1)`
    ).run(validHash3);

    // Invalid hash formats must be rejected by CHECK constraint across payments and subscriptions
    const invalidHashes = [
      '',
      'abc123',
      'A'.repeat(64), // uppercase hex
      '0123456789abcdef'.repeat(3) + '0123456789abcdeF', // single uppercase char
      'g'.repeat(64), // non-hex lowercase
      'a'.repeat(63), // too short
      'a'.repeat(65), // too long
      'not-a-sha256-digest-format'
    ];

    for (const bad of invalidHashes) {
      assert.throws(() => {
        db.prepare(
          `INSERT INTO payments (user_id, original_user_id, product_id, purchase_token_hash, status)
           VALUES (1, 1, 'BUY_MONTH', ?, 'PENDING')`
        ).run(bad);
      }, /CHECK constraint failed/i);

      assert.throws(() => {
        db.prepare(
          `INSERT INTO subscriptions (user_id, original_user_id, product_id, purchase_token_hash, status, is_chain_head)
           VALUES (1, 1, 'BUY_MONTH', ?, 'ACTIVE', 0)`
        ).run(bad);
      }, /CHECK constraint failed/i);
    }

    // Invalid payment status rejected
    assert.throws(() => {
      db.prepare(
        `INSERT INTO payments (user_id, original_user_id, product_id, status) VALUES (1, 1, 'BUY_MONTH', 'UNKNOWN')`
      ).run();
    }, /CHECK constraint failed/i);
  });

  it('6. Rejects duplicate purchase_token_hash across payments and subscriptions', () => {
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U1', 'u1@example.com', 'h')`).run();
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (2, 'U2', 'u2@example.com', 'h')`).run();

    const sharedHash = sha256Hex('duplicate-token-digest');

    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 1, 1, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(sharedHash);

    assert.throws(() => {
      db.prepare(
        `INSERT INTO payments (user_id, original_user_id, product_id, purchase_token_hash, status)
         VALUES (2, 2, 'BUY_MONTH', ?, 'VERIFIED')`
      ).run(sharedHash);
    }, /UNIQUE constraint failed/i);

    db.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, product_id, purchase_token_hash, status, is_chain_head)
       VALUES (1, 1, 1, 1, 'BUY_MONTH', ?, 'ACTIVE', 1)`
    ).run(sharedHash);

    assert.throws(() => {
      db.prepare(
        `INSERT INTO subscriptions (user_id, original_user_id, product_id, purchase_token_hash, status, is_chain_head)
         VALUES (2, 2, 'BUY_MONTH', ?, 'ACTIVE', 1)`
      ).run(sharedHash);
    }, /UNIQUE constraint failed/i);
  });

  it('7, 8, 9 & 13. Allows sequential stacked segments, enforces single chain head per user, allows separate users heads, and enforces payment linkage', () => {
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U1', 'u1@example.com', 'h')`).run();
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (2, 'U2', 'u2@example.com', 'h')`).run();

    const p1Hash = sha256Hex('p1');
    const p2Hash = sha256Hex('p2');
    const p3Hash = sha256Hex('p3');

    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (101, 1, 1, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(p1Hash);
    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (102, 1, 1, 'BUY_YEARS', ?, 'VERIFIED')`
    ).run(p2Hash);
    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (201, 2, 2, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(p3Hash);

    // Sequential stacked segments for User 1: segment 1 (non-head) + segment 2 (chain head)
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, product_id, plan_id, plan_type, purchase_token_hash, status, is_chain_head, start_date, expire_date)
       VALUES (1, 1, 1, 101, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', ?, 'ACTIVE', 0, '2026-01-01 00:00:00', '2026-01-31 00:00:00')`
    ).run(p1Hash);

    db.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, product_id, plan_id, plan_type, purchase_token_hash, status, is_chain_head, start_date, expire_date)
       VALUES (2, 1, 1, 102, 'BUY_YEARS', 'BUY_YEARS', 'YEARLY', ?, 'ACTIVE', 1, '2026-01-31 00:00:00', '2027-01-31 00:00:00')`
    ).run(p2Hash);

    // Link payments back to subscriptions cleanly
    db.prepare(`UPDATE payments SET subscription_id = 1 WHERE id = 101`).run();
    db.prepare(`UPDATE payments SET subscription_id = 2 WHERE id = 102`).run();

    // A second chain head for the same user MUST be rejected
    assert.throws(() => {
      db.prepare(
        `INSERT INTO subscriptions (user_id, original_user_id, product_id, status, is_chain_head, start_date, expire_date)
         VALUES (1, 1, 'BUY_MONTH', 'ACTIVE', 1, '2027-01-31 00:00:00', '2027-03-02 00:00:00')`
      ).run();
    }, /UNIQUE constraint failed/i);

    // Duplicate payment_id across two subscription segments MUST be rejected
    assert.throws(() => {
      db.prepare(
        `INSERT INTO subscriptions (user_id, original_user_id, payment_id, product_id, status, is_chain_head)
         VALUES (1, 1, 101, 'BUY_MONTH', 'ACTIVE', 0)`
      ).run();
    }, /UNIQUE constraint failed/i);

    // Deleting a referenced payment must fail (ON DELETE RESTRICT preserves payment ledger)
    assert.throws(() => {
      db.prepare('DELETE FROM payments WHERE id = 101').run();
    }, /FOREIGN KEY constraint failed/i);

    // A different user CAN have their own chain head
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, product_id, plan_id, plan_type, purchase_token_hash, status, is_chain_head, start_date, expire_date)
       VALUES (3, 2, 2, 201, 'BUY_MONTH', 'BUY_MONTH', 'MONTHLY', ?, 'ACTIVE', 1, '2026-02-01 00:00:00', '2026-03-03 00:00:00')`
    ).run(p3Hash);

    const heads = db.prepare('SELECT id, user_id FROM subscriptions WHERE is_chain_head = 1 ORDER BY user_id').all();
    assert.deepEqual(
      heads.map((h) => ({ id: h.id, user_id: h.user_id })),
      [{ id: 2, user_id: 1 }, { id: 3, user_id: 2 }]
    );

    const linked = db.prepare(
      `SELECT s.id AS sub_id, p.id AS pay_id, p.subscription_id AS back_ref
       FROM subscriptions s JOIN payments p ON s.payment_id = p.id
       WHERE s.user_id = 1 ORDER BY s.start_date ASC`
    ).all();
    assert.deepEqual(
      linked.map((r) => ({ sub_id: r.sub_id, pay_id: r.pay_id, back_ref: r.back_ref })),
      [
        { sub_id: 1, pay_id: 101, back_ref: 1 },
        { sub_id: 2, pay_id: 102, back_ref: 2 }
      ]
    );
  });

  it('10, 11 & 12. Preserves payments, subscriptions, and idempotency audit records with nullable user_id and original_user_id after account deletion', () => {
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'Alice', 'alice@example.com', 'h')`).run();
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (2, 'Bob', 'bob@example.com', 'h')`).run();

    // Non-audit user data should cascade delete
    db.prepare(`INSERT INTO conversations (id, user_id, title) VALUES (10, 1, 'Chat 1')`).run();
    db.prepare(`INSERT INTO messages (conversation_id, user_id, sender, content) VALUES (10, 1, 'user', 'Hello')`).run();
    db.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (1, ?, '2027-01-01 00:00:00')`).run(sha256Hex('sess-1'));

    const h1 = sha256Hex('audit-hash-1');
    const h2 = sha256Hex('audit-hash-2');

    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 1, 1, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(h1);
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, product_id, purchase_token_hash, status, is_chain_head)
       VALUES (1, 1, 1, 1, 'BUY_MONTH', ?, 'ACTIVE', 1)`
    ).run(h1);
    db.prepare(
      `INSERT INTO purchase_idempotency_keys (idempotency_key, user_id, original_user_id, product_id, purchase_token_hash, payment_id, subscription_id, status)
       VALUES ('op-1', 1, 1, 'BUY_MONTH', ?, 1, 1, 'COMPLETED')`
    ).run(h1);

    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (2, 2, 2, 'BUY_YEARS', ?, 'VERIFIED')`
    ).run(h2);
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, original_user_id, payment_id, product_id, purchase_token_hash, status, is_chain_head)
       VALUES (2, 2, 2, 2, 'BUY_YEARS', ?, 'ACTIVE', 1)`
    ).run(h2);

    // Delete both user accounts
    db.prepare('DELETE FROM users WHERE id IN (1, 2)').run();

    // Non-audit records cascade deleted
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM conversations').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM messages').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM sessions').get().c, 0);

    // Audit records survive with user_id = NULL and original_user_id preserved
    const subsAfter = db.prepare('SELECT id, user_id, original_user_id, is_chain_head, payment_id FROM subscriptions ORDER BY id').all();
    assert.deepEqual(
      subsAfter.map((r) => ({ id: r.id, user_id: r.user_id, original_user_id: r.original_user_id, is_chain_head: r.is_chain_head, payment_id: r.payment_id })),
      [
        { id: 1, user_id: null, original_user_id: 1, is_chain_head: 1, payment_id: 1 },
        { id: 2, user_id: null, original_user_id: 2, is_chain_head: 1, payment_id: 2 }
      ]
    );

    const paymentsAfter = db.prepare('SELECT id, user_id, original_user_id, purchase_token_hash FROM payments ORDER BY id').all();
    assert.deepEqual(
      paymentsAfter.map((r) => ({ id: r.id, user_id: r.user_id, original_user_id: r.original_user_id, hash: r.purchase_token_hash })),
      [
        { id: 1, user_id: null, original_user_id: 1, hash: h1 },
        { id: 2, user_id: null, original_user_id: 2, hash: h2 }
      ]
    );

    const idempAfter = db.prepare('SELECT user_id, original_user_id, payment_id, subscription_id FROM purchase_idempotency_keys').get();
    assert.deepEqual(
      { user_id: idempAfter.user_id, original_user_id: idempAfter.original_user_id, payment_id: idempAfter.payment_id, subscription_id: idempAfter.subscription_id },
      { user_id: null, original_user_id: 1, payment_id: 1, subscription_id: 1 }
    );

    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });

  it('14. Enforces idempotency uniqueness per owner while keeping different owners isolated', () => {
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U1', 'u1@example.com', 'h')`).run();
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (2, 'U2', 'u2@example.com', 'h')`).run();

    const h1 = sha256Hex('idemp-1');
    const h2 = sha256Hex('idemp-2');

    db.prepare(
      `INSERT INTO purchase_idempotency_keys (idempotency_key, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES ('verify-req-123', 1, 1, 'BUY_MONTH', ?, 'COMPLETED')`
    ).run(h1);

    // Same user + same idempotency_key MUST fail
    assert.throws(() => {
      db.prepare(
        `INSERT INTO purchase_idempotency_keys (idempotency_key, user_id, original_user_id, product_id, purchase_token_hash, status)
         VALUES ('verify-req-123', 1, 1, 'BUY_MONTH', ?, 'IN_PROGRESS')`
      ).run(h2);
    }, /UNIQUE constraint failed/i);

    // Different user using same client key string is allowed (scoped per original_user_id)
    db.prepare(
      `INSERT INTO purchase_idempotency_keys (idempotency_key, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES ('verify-req-123', 2, 2, 'BUY_YEARS', ?, 'COMPLETED')`
    ).run(h2);

    // Payment ledger also enforces per-owner idempotency_key uniqueness when set
    db.prepare(
      `INSERT INTO payments (user_id, original_user_id, product_id, purchase_token_hash, idempotency_key, status)
       VALUES (1, 1, 'BUY_MONTH', ?, 'pay-op-1', 'VERIFIED')`
    ).run(h1);
    assert.throws(() => {
      db.prepare(
        `INSERT INTO payments (user_id, original_user_id, product_id, purchase_token_hash, idempotency_key, status)
         VALUES (1, 1, 'BUY_MONTH', ?, 'pay-op-1', 'PENDING')`
      ).run(h2);
    }, /UNIQUE constraint failed/i);
  });

  it('15, 16 & 17. Preserves integer conversation/message FKs, quota_reservations, views, and required indexes', () => {
    const convCols = db.prepare('PRAGMA table_info(conversations)').all();
    const convIdCol = convCols.find((c) => c.name === 'id');
    assert.equal(convIdCol.type, 'INTEGER');
    assert.equal(convIdCol.pk, 1);

    const msgFks = db.prepare('PRAGMA foreign_key_list(messages)').all();
    assert.ok(msgFks.some((fk) => fk.table === 'conversations' && fk.from === 'conversation_id' && fk.to === 'id'));

    const quotaCols = db.prepare('PRAGMA table_info(quota_reservations)').all();
    assert.ok(quotaCols.some((c) => c.name === 'reservation_token'));
    const quotaIdx = db.prepare('PRAGMA index_list(quota_reservations)').all();
    assert.ok(quotaIdx.some((i) => i.unique === 1));

    // Verify integer conversation/message workflow still works end to end
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U', 'u@example.com', 'h')`).run();
    const cInfo = db.prepare(`INSERT INTO conversations (user_id, title) VALUES (1, 'T')`).run();
    const convId = Number(cInfo.lastInsertRowid);
    assert.equal(Number.isInteger(convId), true);
    db.prepare(`INSERT INTO messages (conversation_id, user_id, sender, content) VALUES (?, 1, 'user', 'hi')`).run(convId);

    const chatsView = db.prepare(`SELECT name, type FROM sqlite_master WHERE type = 'view' AND name = 'chats'`).get();
    assert.equal(chatsView?.name, 'chats');

    // Inspect indexes on subscriptions and payments via PRAGMA index_list / index_info
    const subIndexes = db.prepare('PRAGMA index_list(subscriptions)').all();
    const subIdxMap = new Map(subIndexes.map((idx) => [idx.name, idx]));
    assert.equal(subIdxMap.get('idx_subscriptions_single_chain_head')?.unique, 1);
    assert.equal(subIdxMap.get('idx_subscriptions_single_chain_head')?.partial, 1);
    assert.equal(subIdxMap.get('idx_subscriptions_token_hash_unique')?.unique, 1);
    assert.equal(subIdxMap.get('idx_subscriptions_payment_id_unique')?.unique, 1);
    assert.ok(subIdxMap.has('idx_subscriptions_user_chronological'));
    assert.ok(subIdxMap.has('idx_subscriptions_user_active_window'));

    const headCols = db.prepare('PRAGMA index_info(idx_subscriptions_single_chain_head)').all().map((c) => c.name);
    assert.deepEqual(headCols, ['user_id']);

    const payIndexes = db.prepare('PRAGMA index_list(payments)').all().map((i) => i.name);
    assert.ok(payIndexes.includes('idx_payments_token_hash_unique'));
    assert.ok(payIndexes.includes('idx_payments_subscription_id'));
    assert.ok(payIndexes.includes('idx_payments_original_user_id'));

    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });

  it('18. Explicitly rejects reapplying migration 0003 without duplicating schema objects or corrupting rows', () => {
    db.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U', 'u@example.com', 'h')`).run();
    const hash = sha256Hex('keep-me');
    db.prepare(
      `INSERT INTO payments (id, user_id, original_user_id, product_id, purchase_token_hash, status)
       VALUES (1, 1, 1, 'BUY_MONTH', ?, 'VERIFIED')`
    ).run(hash);

    const objectsBefore = db.prepare("SELECT name, type FROM sqlite_master ORDER BY type, name").all();

    assert.throws(
      () => db.exec(SQL_0003),
      /UNIQUE constraint failed: migrations\.name/i
    );

    const objectsAfter = db.prepare("SELECT name, type FROM sqlite_master ORDER BY type, name").all();
    assert.deepEqual(objectsAfter, objectsBefore);
    assert.equal(db.prepare('SELECT purchase_token_hash FROM payments WHERE id = 1').get().purchase_token_hash, hash);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM migrations WHERE name = '0003_subscription_ledger_alignment.sql'").get().c, 1);
  });

  it('B2.1-1. Uses D1-compatible PRAGMA defer_foreign_keys = ON without PRAGMA foreign_keys = OFF/ON or explicit transactions', () => {
    const strippedSql = SQL_0003
      .replace(/--.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');

    assert.equal(/PRAGMA\s+foreign_keys\s*=\s*(?:OFF|ON|0|1)/i.test(strippedSql), false);
    assert.equal(/\b(?:BEGIN|COMMIT|ROLLBACK)\b/i.test(strippedSql), false);

    const deferMatch = strippedSql.match(/PRAGMA\s+defer_foreign_keys\s*=\s*ON\s*;/i);
    assert.ok(deferMatch, 'Expected PRAGMA defer_foreign_keys = ON;');

    const deferIdx = deferMatch.index;
    const firstRebuildIdx = strippedSql.search(/CREATE\s+TABLE\s+payments_backup|DROP\s+TABLE/i);
    assert.ok(firstRebuildIdx > deferIdx, 'PRAGMA defer_foreign_keys = ON must appear before rebuild operations');

    // Foreign-key enforcement must still be active (1) on the migrated DB
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  });

  it('B2.1-2. Preserves all pre-existing payments, subscriptions, payment->subscription links, subscription->payment links, and user ownership across rebuild', () => {
    const populated = createMigratedDb({ populateLegacyBefore0003: true, useTransaction: true });
    try {
      assert.deepEqual(populated.prepare('PRAGMA foreign_key_check').all(), []);

      const payments = populated.prepare(
        `SELECT id, user_id, original_user_id, subscription_id, product_id, myket_transaction_id, amount, currency, status
         FROM payments ORDER BY id ASC`
      ).all();
      assert.deepEqual(
        payments.map((p) => ({
          id: p.id,
          user_id: p.user_id,
          original_user_id: p.original_user_id,
          subscription_id: p.subscription_id,
          product_id: p.product_id,
          tx: p.myket_transaction_id,
          amount: p.amount,
          currency: p.currency,
          status: p.status
        })),
        [
          { id: 20, user_id: 1, original_user_id: 1, subscription_id: 10, product_id: 'BUY_MONTH', tx: 'tx_legacy_20', amount: 0, currency: 'IRR', status: 'VERIFIED' },
          { id: 21, user_id: 1, original_user_id: 1, subscription_id: 11, product_id: 'BUY_YEARS', tx: 'tx_legacy_21', amount: 500000, currency: 'IRR', status: 'VERIFIED' },
          { id: 22, user_id: 2, original_user_id: 2, subscription_id: 12, product_id: 'BUY_MONTH', tx: 'tx_legacy_22', amount: 0, currency: 'IRR', status: 'VERIFIED' }
        ]
      );

      const subs = populated.prepare(
        `SELECT id, user_id, original_user_id, payment_id, product_id, plan_type, status, is_chain_head, purchase_token_hash
         FROM subscriptions ORDER BY id ASC`
      ).all();
      assert.deepEqual(
        subs.map((s) => ({
          id: s.id,
          user_id: s.user_id,
          original_user_id: s.original_user_id,
          payment_id: s.payment_id,
          product_id: s.product_id,
          plan_type: s.plan_type,
          status: s.status,
          is_chain_head: s.is_chain_head,
          hash: s.purchase_token_hash
        })),
        [
          { id: 10, user_id: 1, original_user_id: 1, payment_id: 20, product_id: 'BUY_MONTH', plan_type: 'MONTHLY', status: 'ACTIVE', is_chain_head: 0, hash: null },
          { id: 11, user_id: 1, original_user_id: 1, payment_id: 21, product_id: 'BUY_YEARS', plan_type: 'YEARLY', status: 'ACTIVE', is_chain_head: 1, hash: null },
          { id: 12, user_id: 2, original_user_id: 2, payment_id: 22, product_id: 'BUY_MONTH', plan_type: 'MONTHLY', status: 'ACTIVE', is_chain_head: 1, hash: null }
        ]
      );

      // Account deletion after migration preserves all migrated records & links
      populated.prepare('DELETE FROM users WHERE id = 1').run();
      assert.deepEqual(populated.prepare('PRAGMA foreign_key_check').all(), []);

      const deletedUserSubs = populated.prepare(
        'SELECT id, user_id, original_user_id, payment_id FROM subscriptions WHERE original_user_id = 1 ORDER BY id'
      ).all();
      assert.deepEqual(
        deletedUserSubs.map((r) => ({ id: r.id, user_id: r.user_id, original_user_id: r.original_user_id, payment_id: r.payment_id })),
        [
          { id: 10, user_id: null, original_user_id: 1, payment_id: 20 },
          { id: 11, user_id: null, original_user_id: 1, payment_id: 21 }
        ]
      );

      const deletedUserPays = populated.prepare(
        'SELECT id, user_id, original_user_id, subscription_id FROM payments WHERE original_user_id = 1 ORDER BY id'
      ).all();
      assert.deepEqual(
        deletedUserPays.map((r) => ({ id: r.id, user_id: r.user_id, original_user_id: r.original_user_id, subscription_id: r.subscription_id })),
        [
          { id: 20, user_id: null, original_user_id: 1, subscription_id: 10 },
          { id: 21, user_id: null, original_user_id: 1, subscription_id: 11 }
        ]
      );
    } finally {
      populated.close();
    }
  });

  it('B2.1-3. Rolled-back migration failure leaves no 0003 marker and permits clean retry', () => {
    const testDb = new DatabaseSync(':memory:');
    try {
      testDb.exec(SQL_0001);
      testDb.exec(SQL_0002);
      testDb.prepare(`INSERT INTO users (id, name, email, password_hash) VALUES (1, 'U1', 'u1@example.com', 'h')`).run();
      testDb.prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, plan_type, product_id, status, purchase_token)
         VALUES (10, 1, 'BUY_MONTH', 'MONTHLY', 'BUY_MONTH', 'ACTIVE', 'legacy-opaque')`
      ).run();
      testDb.prepare(
        `INSERT INTO payments (id, user_id, original_user_id, subscription_id, product_id, myket_transaction_id, status)
         VALUES (20, 1, 1, 10, 'BUY_MONTH', 'tx_20', 'VERIFIED')`
      ).run();

      // Simulate mid-migration failure inside a transaction (modeling D1 implicit transaction rollback)
      const failingMigrationSql = SQL_0003.replace(
        "INSERT INTO migrations (name) VALUES ('0003_subscription_ledger_alignment.sql');",
        "INSERT INTO non_existent_table_boom VALUES (1);\nINSERT INTO migrations (name) VALUES ('0003_subscription_ledger_alignment.sql');"
      );

      testDb.exec('BEGIN;');
      assert.throws(() => {
        try {
          testDb.exec(failingMigrationSql);
        } catch (err) {
          testDb.exec('ROLLBACK;');
          throw err;
        }
      }, /no such table: non_existent_table_boom/i);

      // Marker must NOT be present, temporary tables must not exist, and original rows must be untouched
      assert.equal(
        testDb.prepare("SELECT COUNT(*) AS c FROM migrations WHERE name = '0003_subscription_ledger_alignment.sql'").get().c,
        0
      );
      assert.equal(
        testDb.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name = 'payments_backup'").get().c,
        0
      );
      assert.equal(testDb.prepare('SELECT subscription_id FROM payments WHERE id = 20').get().subscription_id, 10);

      // Retrying the valid 0003 migration succeeds cleanly after rollback
      testDb.exec('BEGIN;');
      testDb.exec(SQL_0003);
      testDb.exec('COMMIT;');

      assert.equal(
        testDb.prepare("SELECT COUNT(*) AS c FROM migrations WHERE name = '0003_subscription_ledger_alignment.sql'").get().c,
        1
      );
      assert.equal(testDb.prepare('SELECT subscription_id FROM payments WHERE id = 20').get().subscription_id, 10);
      assert.equal(testDb.prepare('SELECT payment_id FROM subscriptions WHERE id = 10').get().payment_id, 20);
      assert.deepEqual(testDb.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      testDb.close();
    }
  });
});
