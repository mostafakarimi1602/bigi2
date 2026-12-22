-- BIGI GPT D1 SQLite Schema Migration: 0004_usage_event_reservation_identity.sql
-- Target Database: bigi-gpt-staging-db (d7d36e0d-95c3-48b8-8c36-ca834be4c117), Binding: DB
-- LOCAL-ONLY ADDITIVE MIGRATION (DO NOT APPLY REMOTELY WITHOUT EXPLICIT APPROVAL)
--
-- Objectives:
--   1. Establish an exact, durable 1:1 identity between `quota_reservations.reservation_token`
--      and `usage_events.reservation_token` (eliminating same-second timestamp ambiguity).
--   2. Preserve all existing historical `usage_events` rows with `reservation_token = NULL`
--      (no fabricated reservation tokens are assigned to historical data).
--   3. Keep direct/legacy inserts (`reservation_token IS NULL`) fully valid.
--   4. Enforce database-level invariants via triggers and a partial UNIQUE index:
--      - At most one `usage_events` row per non-null `reservation_token`.
--      - Any reserved `usage_events` insert must match an existing `PENDING` reservation
--        with the same `user_id` and `action_type`.
--      - Every inserted `usage_events` row atomically updates `user_usage` inside the
--        same SQLite statement/transaction (eliminating separate JS-driven aggregate drift
--        and double-counting on duplicate/retried commits).
--      - No `quota_reservations` row may transition from `PENDING` to `COMMITTED` without
--        its exact matching `usage_events` row already present in the transaction.
--   5. No explicit BEGIN/COMMIT/ROLLBACK statements (compatible with D1 implicit migration tx).
--   6. No destructive changes: no tables, columns, indexes, or historical rows are dropped.

-- ============================================================================
-- 0. Reapplication Guard (zero-op if 0004 absent; UNIQUE error immediately if present)
-- ============================================================================
INSERT INTO migrations (name)
SELECT name
FROM migrations
WHERE name = '0004_usage_event_reservation_identity.sql';

-- ============================================================================
-- 1. Additive column on `usage_events` (historical rows remain NULL)
-- ============================================================================
ALTER TABLE usage_events ADD COLUMN reservation_token TEXT DEFAULT NULL;

-- Partial unique index: rejects duplicate events for the same reservation token
-- while allowing unlimited legacy/direct records with reservation_token IS NULL.
CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_events_reservation_token_unique
    ON usage_events(reservation_token)
    WHERE reservation_token IS NOT NULL;

-- Supporting lookup index for reservation-scoped checks & reconciliation
CREATE INDEX IF NOT EXISTS idx_usage_events_user_reservation
    ON usage_events(user_id, reservation_token)
    WHERE reservation_token IS NOT NULL;

-- ============================================================================
-- 2. Database-enforced reservation identity & aggregate sync triggers
-- ============================================================================

-- Guard A: Reserved usage events MUST reference an existing PENDING reservation
-- matching the exact same user_id and action_type.
CREATE TRIGGER IF NOT EXISTS trg_usage_events_reservation_check
BEFORE INSERT ON usage_events
WHEN NEW.reservation_token IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'INVALID_RESERVATION_FOR_USAGE_EVENT')
    WHERE NOT EXISTS (
        SELECT 1
        FROM quota_reservations AS r
        WHERE r.reservation_token = NEW.reservation_token
          AND r.user_id = NEW.user_id
          AND r.action_type = NEW.event_type
          AND r.status = 'PENDING'
    );
END;

-- Guard B: Aggregate `user_usage` summary is updated atomically inside the exact
-- same statement as `usage_events` insertion. Because duplicate `reservation_token`
-- inserts are rejected by `idx_usage_events_reservation_token_unique`, retries can
-- never double-increment `user_usage`.
CREATE TRIGGER IF NOT EXISTS trg_usage_events_sync_user_usage
AFTER INSERT ON usage_events
BEGIN
    INSERT INTO user_usage (
        user_id,
        chat_count,
        image_analysis_count,
        image_generation_count,
        last_reset_date,
        updated_at
    )
    VALUES (
        NEW.user_id,
        CASE WHEN NEW.event_type = 'chat' THEN 1 ELSE 0 END,
        CASE WHEN NEW.event_type IN ('image', 'image_analysis') THEN 1 ELSE 0 END,
        CASE WHEN NEW.event_type = 'image_generation' THEN 1 ELSE 0 END,
        substr(COALESCE(NEW.created_at, datetime('now')), 1, 10),
        COALESCE(NEW.created_at, datetime('now'))
    )
    ON CONFLICT(user_id) DO UPDATE SET
        chat_count = COALESCE(user_usage.chat_count, 0)
            + CASE WHEN NEW.event_type = 'chat' THEN 1 ELSE 0 END,
        image_analysis_count = COALESCE(user_usage.image_analysis_count, 0)
            + CASE WHEN NEW.event_type IN ('image', 'image_analysis') THEN 1 ELSE 0 END,
        image_generation_count = COALESCE(user_usage.image_generation_count, 0)
            + CASE WHEN NEW.event_type = 'image_generation' THEN 1 ELSE 0 END,
        updated_at = COALESCE(NEW.created_at, datetime('now'));
END;

-- Guard C: No reservation may transition from PENDING -> COMMITTED unless its exact
-- matching `usage_events` row exists in the same transaction.
CREATE TRIGGER IF NOT EXISTS trg_quota_reservations_commit_guard
BEFORE UPDATE OF status ON quota_reservations
WHEN NEW.status = 'COMMITTED' AND OLD.status = 'PENDING'
BEGIN
    SELECT RAISE(ABORT, 'MISSING_USAGE_EVENT_FOR_COMMIT')
    WHERE NOT EXISTS (
        SELECT 1
        FROM usage_events AS ue
        WHERE ue.reservation_token = NEW.reservation_token
          AND ue.user_id = NEW.user_id
          AND ue.event_type = NEW.action_type
    );
END;

-- ============================================================================
-- 3. Completion Marker (inserted only after all additive DDL steps succeed)
-- ============================================================================
INSERT INTO migrations (name) VALUES ('0004_usage_event_reservation_identity.sql');
