-- BIGI GPT D1 SQLite Schema Migration: 0006_quota_reservation_status_guard.sql
-- Target Database: bigi-gpt-staging-db (d7d36e0d-95c3-48b8-8c36-ca834be4c117), Binding: DB
-- LOCAL-ONLY ADDITIVE MIGRATION (DO NOT APPLY REMOTELY WITHOUT EXPLICIT APPROVAL)
--
-- Objectives:
--   1. Enforce the reservation state machine at the database level so that ONLY
--      `PENDING -> COMMITTED` may transition a `quota_reservations` row to `COMMITTED`.
--   2. Reject `CANCELLED -> COMMITTED`, `EXPIRED -> COMMITTED`, and redundant
--      `COMMITTED -> COMMITTED` status updates with `INVALID_RESERVATION_STATUS_TRANSITION`.
--   3. Complement `trg_quota_reservations_commit_guard` (from migration 0004), which
--      continues to guard `PENDING -> COMMITTED` by requiring an exact matching
--      `usage_events` row.
--   4. Preserve all legitimate transitions:
--      - `PENDING -> COMMITTED` (with matching `usage_events` row)
--      - `PENDING -> CANCELLED`
--      - `PENDING -> EXPIRED`
--      - `CANCELLED | EXPIRED -> PENDING` (idempotent retry reopen)
--   5. No explicit BEGIN/COMMIT/ROLLBACK statements (compatible with D1 implicit migration tx).
--   6. No destructive changes: migrations 0001–0005, tables, columns, indexes, existing
--      triggers, and historical rows are untouched.

-- ============================================================================
-- 0. Reapplication Guard (zero-op if 0006 absent; UNIQUE error immediately if present)
-- ============================================================================
INSERT INTO migrations (name)
SELECT name
FROM migrations
WHERE name = '0006_quota_reservation_status_guard.sql';

-- ============================================================================
-- 1. Database-enforced guard against invalid transitions into COMMITTED
-- ============================================================================
CREATE TRIGGER IF NOT EXISTS trg_quota_reservations_commit_state_guard
BEFORE UPDATE OF status ON quota_reservations
WHEN NEW.status = 'COMMITTED' AND OLD.status != 'PENDING'
BEGIN
    SELECT RAISE(ABORT, 'INVALID_RESERVATION_STATUS_TRANSITION');
END;

-- ============================================================================
-- 2. Completion Marker (inserted only after trigger creation succeeds)
-- ============================================================================
INSERT INTO migrations (name) VALUES ('0006_quota_reservation_status_guard.sql');
