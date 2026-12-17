-- BIGI GPT D1 SQLite Schema Migration: 0002_d1_staging_schema.sql
-- Target Database: bigi-gpt-staging-db (d7d36e0d-95c3-48b8-8c36-ca834be4c117), Binding: DB
-- Compatible with Cloudflare D1 (SQLite)
--
-- Deduplication & Backward-Compatibility Notes:
--   - `users`, `conversations` (+ `chats` VIEW), `messages`, and `subscriptions` already exist
--     from `0001_initial_schema.sql`. This migration extends them safely without creating duplicates.
--   - Adds missing tables: `sessions`, `payments`, `daily_usage`, `settings`.
--   - All timestamps are stored in UTC via SQLite `datetime('now')` / `date('now')`.
--   - No image binaries or Base64 image payloads are stored in D1.
--   - Legal/financial payment records in `payments` survive user deletion (`ON DELETE SET NULL` + `original_user_id`).

PRAGMA foreign_keys = ON;

-- 1. Extend `users` for safe account deletion / anonymization without touching payment audit trails
ALTER TABLE users ADD COLUMN deleted_at TEXT DEFAULT NULL;
CREATE INDEX IF NOT EXISTS idx_users_deleted_at ON users(deleted_at);

-- 2. Sessions Table (New: hashed session tokens only, never plaintext)
CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    revoked_at TEXT DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- 3. Chats / Conversations Alignment (Avoids duplicate table; `conversations` is canonical, `chats` is a VIEW)
-- Ensures fast per-user listing and 7-day inactivity expiration queries (`last_activity_at >= datetime('now', '-7 days')`)
CREATE INDEX IF NOT EXISTS idx_conversations_user_activity
    ON conversations(user_id, last_activity_at DESC);

DROP VIEW IF EXISTS chats;
CREATE VIEW chats AS
SELECT
    id,
    user_id,
    title,
    created_at,
    last_activity_at,
    datetime(last_activity_at, '+7 days') AS expires_at,
    updated_at
FROM conversations
WHERE deleted_at IS NULL
  AND last_activity_at >= datetime('now', '-7 days');

-- 4. Messages Indexing Optimization (Table `messages` already exists from 0001_initial_schema.sql)
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
    ON messages(conversation_id, created_at ASC);

-- 5. Extend `subscriptions` with explicit `plan_type` and Myket `product_id` while preserving existing `plan_id`
-- Product rules: BUY_MONTH, BUY_YEARS (unlimited quotas); FREE (100 chat, 8 analysis, 8 generation / 24h)
ALTER TABLE subscriptions ADD COLUMN plan_type TEXT DEFAULT 'PRO';
ALTER TABLE subscriptions ADD COLUMN product_id TEXT DEFAULT NULL;

UPDATE subscriptions
SET product_id = CASE
        WHEN plan_id IN ('BUY_MONTH', 'BUY_YEARS') THEN plan_id
        ELSE product_id
    END,
    plan_type = CASE
        WHEN plan_id = 'BUY_MONTH' THEN 'MONTHLY'
        WHEN plan_id = 'BUY_YEARS' THEN 'YEARLY'
        ELSE COALESCE(plan_type, 'FREE')
    END
WHERE product_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_status_expire
    ON subscriptions(user_id, status, expire_date);
CREATE INDEX IF NOT EXISTS idx_subscriptions_product_id
    ON subscriptions(product_id);

-- 6. Payments Table (New: permanent financial/Myket audit log preserved even after user deletion or subscription expiry)
CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    original_user_id INTEGER NOT NULL,
    subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
    product_id TEXT NOT NULL CHECK (product_id IN ('BUY_MONTH', 'BUY_YEARS')),
    myket_transaction_id TEXT UNIQUE NOT NULL,
    amount INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
    currency TEXT NOT NULL DEFAULT 'IRR',
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'VERIFIED', 'FAILED', 'REFUNDED', 'CANCELLED')),
    paid_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_payments_user_id ON payments(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_original_user_id ON payments(original_user_id);
CREATE INDEX IF NOT EXISTS idx_payments_subscription_id ON payments(subscription_id);
CREATE INDEX IF NOT EXISTS idx_payments_product_id ON payments(product_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON payments(paid_at);

-- 7. Daily Usage Table (New: normalized per-user per-UTC-date counters)
-- Free daily limits: 100 chat, 8 image_analysis, 8 image_generation; Pro: unlimited
CREATE TABLE IF NOT EXISTS daily_usage (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    usage_date TEXT NOT NULL DEFAULT (date('now')),
    chat_count INTEGER NOT NULL DEFAULT 0 CHECK (chat_count >= 0),
    image_analysis_count INTEGER NOT NULL DEFAULT 0 CHECK (image_analysis_count >= 0),
    image_generation_count INTEGER NOT NULL DEFAULT 0 CHECK (image_generation_count >= 0),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_usage_usage_date ON daily_usage(usage_date);

-- 8. Settings Table (New: per-user account settings)
CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    account_settings TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Track migration in custom migrations table as well
INSERT OR IGNORE INTO migrations (name) VALUES ('0002_d1_staging_schema.sql');
