-- StudyPath: admin "reset a rank" (risk R13). Idempotent: safe to run more than once.
-- The ledger (membership_events) is never deleted. A reset only moves a cut-off date:
-- points, accuracy and history are counted from rank_reset_at onwards.
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS rank_reset_at TIMESTAMPTZ;