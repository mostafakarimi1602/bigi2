-- BIGI GPT D1 SQLite Schema Migration: 0003_subscription_ledger_alignment.sql
-- Target Database: bigi-gpt-staging-db (d7d36e0d-95c3-48b8-8c36-ca834be4c117), Binding: DB
-- Compatible with Cloudflare D1 (SQLite)
--
-- Phase B2.1 D1 Compatibility & Rebuild Safety Notes:
--   1. D1 enforces foreign keys by default and prohibits toggling `PRAGMA foreign_keys`
--      inside its implicit migration transaction. This migration uses the documented
--      D1 mechanism: `PRAGMA defer_foreign_keys = ON;` (automatically resets on commit).
--   2. No explicit `BEGIN`, `COMMIT`, or `ROLLBACK` statements are included.
--   3. Reapplication guard & completion marker:
--      - Step 0 checks `migrations` with zero writes if 0003 is absent, and immediately
--        fails with a UNIQUE constraint violation on `migrations.name` if 0003 is already
--        recorded (before touching any schema object).
--      - Step 4 inserts the 0003 completion marker ONLY at the end of the migration so a
--        mid-migration failure never leaves a misleading completed 0003 marker.
--   4. Safe child-link preservation across `DROP TABLE`:
--      - In SQLite/D1, `PRAGMA defer_foreign_keys = ON` does NOT suppress `ON DELETE SET NULL`
--        or `ON DELETE CASCADE` actions when dropping a parent table.
--      - Because `payments.subscription_id` references `subscriptions(id) ON DELETE SET NULL`,
--        dropping `subscriptions` fires `SET NULL` on `payments.subscription_id`.
--      - To guarantee zero relationship loss, `payments` rows (including `subscription_id`)
--        are staged in `payments_backup` before rebuilding `payments` and `subscriptions`,
--        and `payments.subscription_id` is restored from `payments_backup` immediately after
--        `subscriptions` is renamed into place.

-- ============================================================================
-- 0. Reapplication Guard (zero-op if 0003 not yet applied; fails immediately if present)
-- ============================================================================
INSERT INTO migrations (name)
SELECT name
FROM migrations
WHERE name = '0003_subscription_ledger_alignment.sql';

-- Defer foreign-key constraint checks until the end of the implicit D1 migration transaction.
PRAGMA defer_foreign_keys = ON;

-- ============================================================================
-- 1. Snapshot & Rebuild `payments` ledger
--    - Stage existing payments in `payments_backup` (no FKs) so subscription_id
--      links cannot be lost when `subscriptions` is rebuilt in Step 2.
--    - Adds `purchase_token_hash` (64 lowercase hex chars when non-null)
--    - Makes `amount`, `currency`, `myket_transaction_id`, and `paid_at` nullable
--    - Adds verification, refund, revocation, and idempotency metadata columns
--    - Preserves `user_id ON DELETE SET NULL` + `original_user_id` audit trail
-- ============================================================================
CREATE TABLE payments_backup (
    id INTEGER PRIMARY KEY,
    user_id INTEGER DEFAULT NULL,
    original_user_id INTEGER NOT NULL,
    subscription_id INTEGER DEFAULT NULL,
    product_id TEXT NOT NULL,
    myket_transaction_id TEXT DEFAULT NULL,
    amount INTEGER DEFAULT NULL,
    currency TEXT DEFAULT NULL,
    status TEXT NOT NULL,
    paid_at TEXT DEFAULT NULL,
    created_at TEXT DEFAULT NULL,
    updated_at TEXT DEFAULT NULL
);

INSERT INTO payments_backup (
    id,
    user_id,
    original_user_id,
    subscription_id,
    product_id,
    myket_transaction_id,
    amount,
    currency,
    status,
    paid_at,
    created_at,
    updated_at
)
SELECT
    id,
    user_id,
    original_user_id,
    subscription_id,
    product_id,
    myket_transaction_id,
    amount,
    currency,
    status,
    paid_at,
    created_at,
    updated_at
FROM payments;

CREATE TABLE payments_v3 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    original_user_id INTEGER NOT NULL,
    subscription_id INTEGER DEFAULT NULL REFERENCES subscriptions(id) ON DELETE SET NULL,
    product_id TEXT NOT NULL CHECK (product_id IN ('BUY_MONTH', 'BUY_YEARS')),
    purchase_token_hash TEXT DEFAULT NULL CHECK (
        purchase_token_hash IS NULL
        OR (length(purchase_token_hash) = 64 AND purchase_token_hash NOT GLOB '*[^0-9a-f]*')
    ),
    myket_transaction_id TEXT DEFAULT NULL,
    idempotency_key TEXT DEFAULT NULL,
    amount INTEGER DEFAULT NULL CHECK (amount IS NULL OR amount >= 0),
    currency TEXT DEFAULT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
        status IN ('PENDING', 'VERIFIED', 'REJECTED', 'FAILED', 'REFUNDED', 'CANCELLED', 'REVOKED')
    ),
    purchase_state INTEGER DEFAULT NULL CHECK (purchase_state IS NULL OR purchase_state IN (0, 1, 2)),
    consumption_state INTEGER DEFAULT NULL CHECK (consumption_state IS NULL OR consumption_state IN (0, 1)),
    purchase_time_ms INTEGER DEFAULT NULL CHECK (purchase_time_ms IS NULL OR purchase_time_ms >= 0),
    verification_payload TEXT DEFAULT NULL,
    paid_at TEXT DEFAULT NULL,
    verified_at TEXT DEFAULT NULL,
    refunded_at TEXT DEFAULT NULL,
    revoked_at TEXT DEFAULT NULL,
    revocation_reason TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO payments_v3 (
    id,
    user_id,
    original_user_id,
    subscription_id,
    product_id,
    purchase_token_hash,
    myket_transaction_id,
    idempotency_key,
    amount,
    currency,
    status,
    paid_at,
    verified_at,
    refunded_at,
    created_at,
    updated_at
)
SELECT
    id,
    user_id,
    original_user_id,
    subscription_id,
    product_id,
    NULL,
    myket_transaction_id,
    NULL,
    amount,
    currency,
    CASE
        WHEN status IN ('PENDING', 'VERIFIED', 'REJECTED', 'FAILED', 'REFUNDED', 'CANCELLED', 'REVOKED')
            THEN status
        ELSE 'FAILED'
    END,
    paid_at,
    CASE WHEN status = 'VERIFIED' THEN COALESCE(paid_at, updated_at, created_at) ELSE NULL END,
    CASE WHEN status = 'REFUNDED' THEN COALESCE(updated_at, created_at) ELSE NULL END,
    created_at,
    updated_at
FROM payments_backup;

-- No child table references `payments` at this point in the migration, so DROP TABLE is lossless.
DROP TABLE payments;
ALTER TABLE payments_v3 RENAME TO payments;

-- ============================================================================
-- 2. Rebuild `subscriptions` segments table & restore payment <-> subscription links
--    - Drops raw `purchase_token` column completely (never copied or retained)
--    - Changes `user_id` FK from ON DELETE CASCADE to ON DELETE SET NULL
--    - Adds `original_user_id`, `payment_id` (ON DELETE RESTRICT), `purchase_token_hash`,
--      `is_chain_head`, and refund/revocation audit columns
--    - Enforces at most one `is_chain_head = 1` per non-null `user_id`
-- ============================================================================
CREATE TABLE subscriptions_v3 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    original_user_id INTEGER NOT NULL,
    payment_id INTEGER DEFAULT NULL REFERENCES payments(id) ON DELETE RESTRICT,
    plan_id TEXT DEFAULT NULL CHECK (plan_id IS NULL OR plan_id IN ('FREE', 'BUY_MONTH', 'BUY_YEARS')),
    product_id TEXT DEFAULT NULL CHECK (product_id IS NULL OR product_id IN ('BUY_MONTH', 'BUY_YEARS')),
    plan_type TEXT NOT NULL DEFAULT 'PRO' CHECK (plan_type IN ('FREE', 'PRO', 'MONTHLY', 'YEARLY')),
    purchase_token_hash TEXT DEFAULT NULL CHECK (
        purchase_token_hash IS NULL
        OR (length(purchase_token_hash) = 64 AND purchase_token_hash NOT GLOB '*[^0-9a-f]*')
    ),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (
        status IN ('ACTIVE', 'EXPIRED', 'CANCELLED', 'REFUNDED', 'REVOKED')
    ),
    is_chain_head INTEGER NOT NULL DEFAULT 0 CHECK (is_chain_head IN (0, 1)),
    start_date TEXT NOT NULL DEFAULT (datetime('now')),
    expire_date TEXT DEFAULT NULL,
    refunded_at TEXT DEFAULT NULL,
    revoked_at TEXT DEFAULT NULL,
    revocation_reason TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Copy non-secret columns only; raw `subscriptions.purchase_token` is intentionally omitted.
INSERT INTO subscriptions_v3 (
    id,
    user_id,
    original_user_id,
    payment_id,
    plan_id,
    product_id,
    plan_type,
    purchase_token_hash,
    status,
    is_chain_head,
    start_date,
    expire_date,
    refunded_at,
    created_at,
    updated_at
)
SELECT
    s.id,
    s.user_id,
    s.user_id,
    (
        SELECT pb.id
        FROM payments_backup AS pb
        WHERE pb.subscription_id = s.id
        ORDER BY pb.id DESC
        LIMIT 1
    ),
    CASE
        WHEN s.plan_id IN ('FREE', 'BUY_MONTH', 'BUY_YEARS') THEN s.plan_id
        ELSE 'FREE'
    END,
    CASE
        WHEN s.product_id IN ('BUY_MONTH', 'BUY_YEARS') THEN s.product_id
        WHEN s.plan_id IN ('BUY_MONTH', 'BUY_YEARS') THEN s.plan_id
        ELSE NULL
    END,
    CASE
        WHEN COALESCE(s.product_id, s.plan_id) = 'BUY_MONTH' THEN 'MONTHLY'
        WHEN COALESCE(s.product_id, s.plan_id) = 'BUY_YEARS' THEN 'YEARLY'
        WHEN s.plan_type IN ('FREE', 'PRO', 'MONTHLY', 'YEARLY') THEN s.plan_type
        ELSE 'FREE'
    END,
    NULL,
    CASE
        WHEN s.status IN ('ACTIVE', 'EXPIRED', 'CANCELLED', 'REFUNDED', 'REVOKED') THEN s.status
        ELSE 'EXPIRED'
    END,
    CASE
        WHEN s.id = (
            SELECT s2.id
            FROM subscriptions AS s2
            WHERE s2.user_id = s.user_id
              AND s2.status = 'ACTIVE'
              AND COALESCE(s2.product_id, s2.plan_id) IN ('BUY_MONTH', 'BUY_YEARS')
            ORDER BY COALESCE(s2.expire_date, '') DESC, s2.id DESC
            LIMIT 1
        ) THEN 1
        ELSE 0
    END,
    COALESCE(s.start_date, s.created_at, datetime('now')),
    s.expire_date,
    CASE WHEN s.status = 'REFUNDED' THEN COALESCE(s.updated_at, s.created_at) ELSE NULL END,
    COALESCE(s.created_at, datetime('now')),
    COALESCE(s.updated_at, s.created_at, datetime('now'))
FROM subscriptions AS s;

-- Dropping old `subscriptions` fires `ON DELETE SET NULL` on `payments.subscription_id`.
DROP TABLE subscriptions;
ALTER TABLE subscriptions_v3 RENAME TO subscriptions;

-- Restore every pre-existing `payments.subscription_id` link from `payments_backup` before dropping staging table.
UPDATE payments
SET subscription_id = (
    SELECT pb.subscription_id
    FROM payments_backup AS pb
    WHERE pb.id = payments.id
      AND pb.subscription_id IN (SELECT s.id FROM subscriptions AS s)
)
WHERE id IN (
    SELECT pb.id
    FROM payments_backup AS pb
    WHERE pb.subscription_id IS NOT NULL
);

DROP TABLE payments_backup;

-- Indexes for `payments`
CREATE UNIQUE INDEX idx_payments_token_hash_unique
    ON payments(purchase_token_hash)
    WHERE purchase_token_hash IS NOT NULL;
CREATE UNIQUE INDEX idx_payments_myket_tx_unique
    ON payments(myket_transaction_id)
    WHERE myket_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX idx_payments_owner_idempotency_unique
    ON payments(original_user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_payments_user_id ON payments(user_id);
CREATE INDEX idx_payments_original_user_id ON payments(original_user_id);
CREATE INDEX idx_payments_subscription_id ON payments(subscription_id);
CREATE INDEX idx_payments_product_id ON payments(product_id);
CREATE INDEX idx_payments_status ON payments(status);
CREATE INDEX idx_payments_paid_at ON payments(paid_at);
CREATE INDEX idx_payments_verified_at ON payments(verified_at);

-- Indexes for `subscriptions`
CREATE UNIQUE INDEX idx_subscriptions_single_chain_head
    ON subscriptions(user_id)
    WHERE is_chain_head = 1 AND user_id IS NOT NULL;
CREATE UNIQUE INDEX idx_subscriptions_token_hash_unique
    ON subscriptions(purchase_token_hash)
    WHERE purchase_token_hash IS NOT NULL;
CREATE UNIQUE INDEX idx_subscriptions_payment_id_unique
    ON subscriptions(payment_id)
    WHERE payment_id IS NOT NULL;
CREATE INDEX idx_subscriptions_user_chronological
    ON subscriptions(user_id, start_date ASC, expire_date ASC, id ASC);
CREATE INDEX idx_subscriptions_user_active_window
    ON subscriptions(user_id, status, start_date, expire_date);
CREATE INDEX idx_subscriptions_original_user_id ON subscriptions(original_user_id);
CREATE INDEX idx_subscriptions_product_id ON subscriptions(product_id);
CREATE INDEX idx_subscriptions_status ON subscriptions(status);

-- ============================================================================
-- 3. Purchase verification idempotency table
--    - Separate from `quota_reservations.reservation_token`
--    - Scoped per account (`original_user_id` + nullable `user_id` ON DELETE SET NULL)
--    - Stores SHA-256 `purchase_token_hash` only (64 lowercase hex chars)
-- ============================================================================
CREATE TABLE IF NOT EXISTS purchase_idempotency_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
    user_id INTEGER DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    original_user_id INTEGER NOT NULL,
    product_id TEXT NOT NULL CHECK (product_id IN ('BUY_MONTH', 'BUY_YEARS')),
    purchase_token_hash TEXT NOT NULL CHECK (
        length(purchase_token_hash) = 64 AND purchase_token_hash NOT GLOB '*[^0-9a-f]*'
    ),
    payment_id INTEGER DEFAULT NULL REFERENCES payments(id) ON DELETE SET NULL,
    subscription_id INTEGER DEFAULT NULL REFERENCES subscriptions(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')),
    response_status INTEGER DEFAULT NULL,
    response_body TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT DEFAULT (datetime('now', '+24 hours'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_idempotency_owner_key
    ON purchase_idempotency_keys(original_user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_purchase_idempotency_user_id
    ON purchase_idempotency_keys(user_id);
CREATE INDEX IF NOT EXISTS idx_purchase_idempotency_token_hash
    ON purchase_idempotency_keys(purchase_token_hash);
CREATE INDEX IF NOT EXISTS idx_purchase_idempotency_payment_id
    ON purchase_idempotency_keys(payment_id);
CREATE INDEX IF NOT EXISTS idx_purchase_idempotency_subscription_id
    ON purchase_idempotency_keys(subscription_id);

-- ============================================================================
-- 4. Completion Marker (recorded only after all schema and backfill steps succeed)
-- ============================================================================
INSERT INTO migrations (name) VALUES ('0003_subscription_ledger_alignment.sql');
