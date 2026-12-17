-- BIGI GPT D1 SQLite Schema Migration: 0001_initial_schema.sql
-- Compatible with Cloudflare D1 (SQLite) and Cloudflare Workers runtime

PRAGMA foreign_keys = ON;

-- 1. Users Table (Core account data: never auto-deleted)
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- 2. Conversations Table (7-day inactivity auto-expiry policy)
CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT DEFAULT 'New Conversation',
    last_accessed_at TEXT DEFAULT (datetime('now')),
    last_activity_at TEXT DEFAULT (datetime('now')), -- Updated whenever a new message is posted; 7-day cutoff applies to this
    deleted_at TEXT DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_conversations_user_id ON conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_conversations_last_activity_at ON conversations(last_activity_at);
CREATE INDEX IF NOT EXISTS idx_conversations_deleted_at ON conversations(deleted_at);

-- 2b. Backward compatibility view for legacy chat routes
CREATE VIEW IF NOT EXISTS chats AS 
SELECT * FROM conversations WHERE deleted_at IS NULL;

-- 3. Messages Table (Cascades deletion with conversation)
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
    chat_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL,
    image_url TEXT DEFAULT NULL,
    deleted_at TEXT DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id);
CREATE INDEX IF NOT EXISTS idx_messages_user_id ON messages(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);

-- 4. Images Metadata Table (R2 object pointers with strict 24-hour auto-expiry)
CREATE TABLE IF NOT EXISTS images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    chat_id INTEGER DEFAULT NULL,
    r2_key TEXT NOT NULL,
    mime_type TEXT DEFAULT 'image/jpeg',
    size_bytes INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT DEFAULT (datetime('now', '+24 hours'))
);

CREATE INDEX IF NOT EXISTS idx_images_user_id ON images(user_id);
CREATE INDEX IF NOT EXISTS idx_images_r2_key ON images(r2_key);
CREATE INDEX IF NOT EXISTS idx_images_expires_at ON images(expires_at);
CREATE INDEX IF NOT EXISTS idx_images_conversation_id ON images(conversation_id);

-- 4b. Image Requests Audit Table
CREATE TABLE IF NOT EXISTS image_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action_type TEXT NOT NULL CHECK (action_type IN ('analyze', 'generate', 'edit')),
    prompt TEXT DEFAULT NULL,
    input_image_key TEXT DEFAULT NULL,
    result_image_key TEXT DEFAULT NULL,
    result_text TEXT DEFAULT NULL,
    status TEXT DEFAULT 'completed',
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_image_requests_user_id ON image_requests(user_id);

-- 5. User Usage Summary Table (Daily quotas)
CREATE TABLE IF NOT EXISTS user_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    chat_count INTEGER DEFAULT 0,
    image_analysis_count INTEGER DEFAULT 0,
    image_generation_count INTEGER DEFAULT 0,
    last_reset_date TEXT DEFAULT (date('now')),
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_usage_user_id ON user_usage(user_id);

-- 6. Subscriptions Table (PRO subscription status & Myket purchase tokens: permanent)
CREATE TABLE IF NOT EXISTS subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id TEXT NOT NULL, -- FREE, BUY_MONTH, BUY_YEARS
    status TEXT NOT NULL DEFAULT 'ACTIVE', -- ACTIVE, EXPIRED, CANCELLED
    purchase_token TEXT DEFAULT NULL,
    start_date TEXT DEFAULT (datetime('now')),
    expire_date TEXT DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_token ON subscriptions(purchase_token);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions(status);

-- 7. Usage Events Table (Precise rolling 24-hour window committed quotas)
CREATE TABLE IF NOT EXISTS usage_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN ('chat', 'image', 'image_analysis', 'image_generation')),
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_usage_events_user_type_time ON usage_events(user_id, event_type, created_at DESC);

-- 7b. Quota Reservations Table (Atomic concurrency reservations with unique ID, status, and expiration)
CREATE TABLE IF NOT EXISTS quota_reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reservation_token TEXT UNIQUE NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action_type TEXT NOT NULL CHECK (action_type IN ('chat', 'image_analysis', 'image_generation')),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMMITTED', 'CANCELLED', 'EXPIRED')),
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT DEFAULT (datetime('now', '+3 minutes'))
);

CREATE INDEX IF NOT EXISTS idx_quota_reservations_user_action ON quota_reservations(user_id, action_type, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_quota_reservations_token ON quota_reservations(reservation_token);

-- 8. Persistent Distributed Rate Limits Table (Multi-worker consistent rate limiting)
CREATE TABLE IF NOT EXISTS rate_limits (
    rate_key TEXT PRIMARY KEY,
    request_count INTEGER DEFAULT 1,
    window_start_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start_ms);

-- 9. Migrations tracking table
CREATE TABLE IF NOT EXISTS migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    applied_at TEXT DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO migrations (name) VALUES ('0001_initial_schema.sql');
