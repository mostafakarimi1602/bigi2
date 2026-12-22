-- BIGI GPT D1 SQLite Schema Migration: 0005_user_registration_state.sql
-- Target Database: bigi-gpt-staging-db (d7d36e0d-95c3-48b8-8c36-ca834be4c117), Binding: DB
-- LOCAL-ONLY ADDITIVE MIGRATION (DO NOT APPLY REMOTELY WITHOUT EXPLICIT APPROVAL)
--
-- Objectives:
--   1. Add explicit `registration_state` ('PENDING' | 'ACTIVE', default 'ACTIVE')
--      and `registration_expires_at` to `users` so partially completed registrations
--      can NEVER authenticate or access protected routes, even during double DB outages.
--   2. Preserve all existing historical accounts automatically as `registration_state = 'ACTIVE'`.
--   3. Add a partial index targeting only `PENDING` accounts for fast, bounded cleanup
--      without scanning active accounts.
--   4. No explicit BEGIN/COMMIT/ROLLBACK statements (compatible with D1 implicit migration tx).
--   5. No destructive changes: no tables, columns, indexes, or existing rows are dropped.

-- ============================================================================
-- 0. Reapplication Guard (zero-op if 0005 absent; UNIQUE error immediately if present)
-- ============================================================================
INSERT INTO migrations (name)
SELECT name
FROM migrations
WHERE name = '0005_user_registration_state.sql';

-- ============================================================================
-- 1. Additive registration-state columns on `users`
-- ============================================================================
ALTER TABLE users
    ADD COLUMN registration_state TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (registration_state IN ('PENDING', 'ACTIVE'));

ALTER TABLE users
    ADD COLUMN registration_expires_at TEXT DEFAULT NULL;

-- Partial index so scheduled cleanup only scans abandoned PENDING registrations.
CREATE INDEX IF NOT EXISTS idx_users_pending_registration
    ON users(registration_expires_at, id)
    WHERE registration_state = 'PENDING';

-- ============================================================================
-- 2. Completion Marker (inserted only after all additive DDL steps succeed)
-- ============================================================================
INSERT INTO migrations (name) VALUES ('0005_user_registration_state.sql');
