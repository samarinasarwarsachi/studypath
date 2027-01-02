-- =====================================================================
-- StudyPath - Supabase PostgreSQL schema
-- Uses Supabase Auth (auth.users) for identity; Express backend uses service-role key only.
-- RLS is enabled on application tables; direct client table access is intentionally blocked.
-- 31 application tables. Run on a NEW/empty Supabase project. Review deployment notes at the end.
-- =====================================================================
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------- ENUMS ----------
CREATE TYPE user_role      AS ENUM ('student','admin');
CREATE TYPE account_status AS ENUM ('active','suspended');
CREATE TYPE theme_pref     AS ENUM ('light','dark');
CREATE TYPE resource_type  AS ENUM ('book','paper');
CREATE TYPE request_status AS ENUM ('pending','accepted','sent','fulfilled','rejected','cancelled');
CREATE TYPE rating_value   AS ENUM ('right','wrong');
CREATE TYPE report_status  AS ENUM ('open','removed','actioned','dismissed');
CREATE TYPE sanction_type  AS ENUM ('warn','suspend');
CREATE TYPE paper_type     AS ENUM ('plain','grid','graph');
CREATE TYPE ai_role        AS ENUM ('user','assistant');
CREATE TYPE file_status    AS ENUM ('ready','quarantined');
CREATE TYPE notif_type     AS ENUM ('resource_request','request_accepted','request_rejected',
                                    'resource_received','new_message','new_answer',
                                    'todo_reset_reminder','report_outcome');

-- ---------- ACCOUNTS ----------
CREATE TABLE membership_tiers (
  id         SMALLINT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  min_points INT  NOT NULL CHECK (min_points >= 0)
);
INSERT INTO membership_tiers VALUES (1,'Bronze',0),(2,'Silver',50),(3,'Golden',150);

CREATE TABLE users (
  id                 UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username           CITEXT NOT NULL UNIQUE,
  full_name          TEXT NOT NULL DEFAULT '',
  email              CITEXT NOT NULL UNIQUE,
  role               user_role NOT NULL DEFAULT 'student',
  status             account_status NOT NULL DEFAULT 'active',
  is_verified        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_profiles (
  user_id                  UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  bio                      TEXT CHECK (bio IS NULL OR
                             array_length(regexp_split_to_array(btrim(bio), '\s+'),1) <= 60),
  avatar_file_id           BIGINT,                          -- FK added after files table
  status_text              TEXT NOT NULL DEFAULT 'Open For Research',
  resource_sharing_enabled BOOLEAN NOT NULL DEFAULT FALSE,   -- FR-08
  theme                    theme_pref NOT NULL DEFAULT 'light',
  timezone                 TEXT NOT NULL DEFAULT 'Asia/Dhaka', -- todo reset at 12am
  membership_points        INT NOT NULL DEFAULT 0 CHECK (membership_points >= 0),
  tier_id                  SMALLINT NOT NULL DEFAULT 1 REFERENCES membership_tiers(id),
  streak_current           INT NOT NULL DEFAULT 0 CHECK (streak_current >= 0),
  streak_best              INT NOT NULL DEFAULT 0 CHECK (streak_best >= 0)
);

-- ---------- USER SAFETY AND ACTIVITY ----------
CREATE TABLE blocks (
  blocker_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX ix_blocks_blocked ON blocks(blocked_id);

CREATE TABLE user_activity_days (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activity_date DATE NOT NULL,
  PRIMARY KEY (user_id, activity_date)
);

CREATE TABLE auth_verification_attempts (
  email_hash        CHAR(64) PRIMARY KEY,
  failed_attempts   SMALLINT NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until      TIMESTAMPTZ,
  resend_available_at TIMESTAMPTZ
);
REVOKE ALL ON TABLE public.auth_verification_attempts FROM anon, authenticated;

CREATE TABLE auth_signup_notification_limits (
  email_hash        CHAR(64) PRIMARY KEY,
  sent_count        SMALLINT NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.auth_signup_notification_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_signup_notification_limits FROM anon, authenticated;

-- ---------- COURSES ----------
CREATE TABLE creators (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  channel_url TEXT CHECK (channel_url IS NULL OR channel_url ~* '^https?://')
);

CREATE TABLE courses (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title        TEXT NOT NULL,
  slug         TEXT NOT NULL UNIQUE,
  description  TEXT,
  category     TEXT,
  is_popular   BOOLEAN NOT NULL DEFAULT FALSE,
  popular_rank SMALLINT,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_courses_title_trgm ON courses USING gin (title gin_trgm_ops);
CREATE INDEX ix_courses_popular    ON courses(popular_rank) WHERE is_popular;

CREATE TABLE playlists (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id     BIGINT NOT NULL REFERENCES courses(id)  ON DELETE CASCADE,
  creator_id    BIGINT NOT NULL REFERENCES creators(id) ON DELETE RESTRICT,
  title         TEXT NOT NULL,
  url           TEXT NOT NULL CHECK (url ~* '^https?://'),
  thumbnail_url TEXT CHECK (thumbnail_url IS NULL OR thumbnail_url ~* '^https?://'),
  lesson_count  INT CHECK (lesson_count IS NULL OR lesson_count >= 0),
  UNIQUE (course_id, url)
);
CREATE INDEX ix_playlists_course ON playlists(course_id);
CREATE INDEX ix_playlists_title_trgm ON playlists USING gin (title gin_trgm_ops);

CREATE TABLE course_topics (            -- "related topics"
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id  BIGINT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  UNIQUE (course_id, name)
);

CREATE TABLE user_courses (             -- My Courses
  user_id   UUID NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  course_id BIGINT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  added_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, course_id)
);

-- ---------- FILES (single store for every upload) ----------
CREATE TABLE files (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id      UUID REFERENCES users(id) ON DELETE SET NULL,  -- keeps files others have saved
  original_name TEXT NOT NULL,
  storage_key   TEXT NOT NULL UNIQUE,   -- random name, outside web root
  mime_type     TEXT NOT NULL,
  size_bytes    BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20*1024*1024),
  sha256        CHAR(64),
  status        file_status NOT NULL DEFAULT 'ready',  -- 'quarantined' = failed/pending AV scan
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ             -- soft delete; storage cleanup job removes the object
);
CREATE INDEX ix_files_owner ON files(owner_id);
CREATE INDEX ix_files_sha256 ON files(sha256);   -- same-content lookup / dedup

CREATE TABLE file_references (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_id        BIGINT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reference_kind TEXT NOT NULL CHECK (reference_kind IN (
    'upload','dm','library','note','avatar','question','resource_request'
  )),
  source_id      TEXT,
  display_name   TEXT,
  mime_type      TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (file_id, user_id, reference_kind, source_id)
);
CREATE INDEX ix_file_references_user ON file_references(user_id, file_id);
CREATE INDEX ix_file_references_file ON file_references(file_id);

CREATE UNIQUE INDEX ux_files_global_ready_sha256
  ON files(sha256, size_bytes)
  WHERE sha256 IS NOT NULL
    AND status = 'ready'
    AND deleted_at IS NULL;

ALTER TABLE user_profiles
  ADD CONSTRAINT fk_profile_avatar
  FOREIGN KEY (avatar_file_id) REFERENCES files(id) ON DELETE SET NULL;

-- ---------- SUPABASE AUTH PROFILE SYNC ----------
-- Supabase Auth owns passwords, verification, password resets and sessions.
-- A signup creates the matching public.users and user_profiles rows automatically.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  base_username TEXT;
  full_name TEXT;
BEGIN
  full_name := COALESCE(
    NULLIF(NEW.raw_user_meta_data ->> 'full_name', ''),
    NULLIF(NEW.raw_user_meta_data ->> 'name', ''),
    ''
  );
  base_username := COALESCE(
    NULLIF(NEW.raw_user_meta_data ->> 'username', ''),
    NULLIF(full_name, ''),
    split_part(COALESCE(NEW.email, 'student'), '@', 1)
  );
  base_username := regexp_replace(lower(base_username), '[^a-z0-9_.-]', '_', 'g');
  base_username := left(COALESCE(NULLIF(base_username, ''), 'student'), 40)
                   || '_' || left(replace(NEW.id::text, '-', ''), 8);

  INSERT INTO public.users (id, username, full_name, email, is_verified)
  VALUES (NEW.id, base_username, full_name, NEW.email, NEW.email_confirmed_at IS NOT NULL)
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = COALESCE(NULLIF(public.users.full_name, ''), NULLIF(EXCLUDED.full_name, ''), public.users.full_name),
        is_verified = EXCLUDED.is_verified,
        updated_at = now();

  INSERT INTO public.user_profiles (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();
CREATE TRIGGER on_auth_user_updated
AFTER UPDATE OF email, email_confirmed_at ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- Keep updated_at current for tables that expose it.
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------- PLAYLIST Q&A ----------
CREATE TABLE questions (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  playlist_id        BIGINT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  author_id          UUID NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  attachment_file_id BIGINT REFERENCES files(id) ON DELETE SET NULL,
  title              VARCHAR(200) NOT NULL CHECK (btrim(title) <> ''),
  body               TEXT NOT NULL CHECK (btrim(body) <> ''),
  answer_count       INT NOT NULL DEFAULT 0,          -- maintained by trigger
  is_removed         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  search_vector      TSVECTOR GENERATED ALWAYS AS (
      setweight(to_tsvector('english', coalesce(title,'')), 'A') ||
      setweight(to_tsvector('english', coalesce(body ,'')), 'B')) STORED
);
CREATE INDEX ix_questions_fts      ON questions USING gin (search_vector);
CREATE INDEX ix_questions_playlist ON questions(playlist_id, created_at DESC) WHERE NOT is_removed;
CREATE INDEX ix_questions_author   ON questions(author_id);
CREATE TRIGGER questions_set_updated_at BEFORE UPDATE ON questions
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE answers (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  question_id BIGINT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  author_id   UUID NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  body        TEXT NOT NULL CHECK (btrim(body) <> ''),
  is_removed  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_answers_question ON answers(question_id, created_at);
CREATE TRIGGER answers_set_updated_at BEFORE UPDATE ON answers
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION trg_answer_count() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.is_removed THEN
      UPDATE questions SET answer_count = answer_count + 1 WHERE id = NEW.question_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF NOT OLD.is_removed THEN
      UPDATE questions SET answer_count = GREATEST(0, answer_count - 1) WHERE id = OLD.question_id;
    END IF;
    RETURN OLD;
  ELSE -- UPDATE: handle soft removal and question reassignment safely
    IF OLD.question_id = NEW.question_id THEN
      IF OLD.is_removed AND NOT NEW.is_removed THEN
        UPDATE questions SET answer_count = answer_count + 1 WHERE id = NEW.question_id;
      ELSIF NOT OLD.is_removed AND NEW.is_removed THEN
        UPDATE questions SET answer_count = GREATEST(0, answer_count - 1) WHERE id = NEW.question_id;
      END IF;
    ELSE
      IF NOT OLD.is_removed THEN
        UPDATE questions SET answer_count = GREATEST(0, answer_count - 1) WHERE id = OLD.question_id;
      END IF;
      IF NOT NEW.is_removed THEN
        UPDATE questions SET answer_count = answer_count + 1 WHERE id = NEW.question_id;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
END $$;
CREATE TRIGGER answers_count
AFTER INSERT OR UPDATE OR DELETE ON answers
FOR EACH ROW EXECUTE FUNCTION trg_answer_count();

-- ---------- AI ASSISTANT ----------
CREATE TABLE ai_conversations (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT '',
  encrypted_title          BYTEA,
  title_nonce              BYTEA CONSTRAINT ai_conversations_title_nonce_length CHECK (title_nonce IS NULL OR octet_length(title_nonce) = 12),
  title_authentication_tag BYTEA CONSTRAINT ai_conversations_title_tag_length CHECK (title_authentication_tag IS NULL OR octet_length(title_authentication_tag) = 16),
  title_encryption_version TEXT,
  title_aad_version        SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE ai_messages (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id     BIGINT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role                ai_role NOT NULL,
  encrypted_content   BYTEA NOT NULL,
  nonce               BYTEA NOT NULL CONSTRAINT ai_messages_nonce_length CHECK (octet_length(nonce) = 12),
  authentication_tag  BYTEA NOT NULL CONSTRAINT ai_messages_authentication_tag_length CHECK (octet_length(authentication_tag) = 16),
  encryption_version  TEXT NOT NULL,
  aad_version         SMALLINT NOT NULL DEFAULT 0,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_ai_messages_conv ON ai_messages(conversation_id, created_at);
CREATE INDEX ix_ai_conversations_owner_updated ON ai_conversations(user_id, updated_at DESC);

CREATE TABLE ai_usage_daily (
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  usage_date    DATE   NOT NULL,
  request_count INT    NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (user_id, usage_date)
);
CREATE TABLE ai_requests (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         UUID   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  usage_date      DATE   NOT NULL,
  state           TEXT   NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','completed','refunded')),
  reserved_micros BIGINT NOT NULL CHECK (reserved_micros >= 0),
  cost_micros     BIGINT CHECK (cost_micros IS NULL OR cost_micros >= 0),
  input_tokens    INT,
  output_tokens   INT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at      TIMESTAMPTZ
);
CREATE INDEX ix_ai_requests_stale ON ai_requests(created_at) WHERE state = 'reserved';
CREATE TABLE ai_spend_daily (
  usage_date      DATE PRIMARY KEY,
  reserved_micros BIGINT NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  spent_micros    BIGINT NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
  request_count   BIGINT NOT NULL DEFAULT 0 CHECK (request_count >= 0)
);
CREATE TABLE rate_limit_hits (
  key          TEXT        NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  hits         INT         NOT NULL DEFAULT 1,
  PRIMARY KEY (key, window_start)
);
ALTER TABLE ai_requests     ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_spend_daily  ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limit_hits ENABLE ROW LEVEL SECURITY;

-- ---------- MESSAGING ----------
CREATE TABLE conversations (            -- 1-to-1 only; low < high => unique pair
  id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_low_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_high_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_message_at        TIMESTAMPTZ,
  last_read_low_at       TIMESTAMPTZ,
  last_read_high_at      TIMESTAMPTZ,
  last_delivered_low_at  TIMESTAMPTZ,
  last_delivered_high_at TIMESTAMPTZ,
  theme_id               TEXT NOT NULL DEFAULT 'default',
  quick_emoji            TEXT,
  nickname_low           TEXT,
  nickname_high          TEXT,
  muted_until_low        TIMESTAMPTZ,
  muted_until_high       TIMESTAMPTZ,
  allow_sharing          BOOLEAN NOT NULL DEFAULT TRUE,
  disappearing_seconds   INTEGER,
  read_receipts_low      BOOLEAN NOT NULL DEFAULT TRUE,
  read_receipts_high     BOOLEAN NOT NULL DEFAULT TRUE,
  restricted_low         BOOLEAN NOT NULL DEFAULT FALSE,
  restricted_high        BOOLEAN NOT NULL DEFAULT FALSE,
  e2ee_verified_low_at   TIMESTAMPTZ,
  e2ee_verified_high_at  TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (user_low_id < user_high_id),
  UNIQUE (user_low_id, user_high_id)
);
CREATE INDEX ix_conv_low  ON conversations(user_low_id,  last_message_at DESC);
CREATE INDEX ix_conv_high ON conversations(user_high_id, last_message_at DESC);

CREATE TABLE disconnected_connections (
  user_low_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_high_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  disconnected_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  disconnected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (user_low_id < user_high_id),
  PRIMARY KEY (user_low_id, user_high_id)
);
ALTER TABLE disconnected_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.disconnected_connections FROM anon, authenticated;

CREATE TABLE messages (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body            TEXT,
  file_id         BIGINT REFERENCES files(id) ON DELETE SET NULL,
  is_removed      BOOLEAN NOT NULL DEFAULT FALSE,
  share_kind      TEXT CHECK (share_kind IS NULL OR share_kind IN ('book','note','paper')),  -- shared PDF / text note (see migration 004)
  reply_to_id     BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  pinned_at       TIMESTAMPTZ,
  pinned_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  edited_at       TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (body IS NOT NULL OR file_id IS NOT NULL)
);
CREATE INDEX ix_messages_conv ON messages(conversation_id, created_at DESC);
CREATE INDEX ix_messages_pinned ON messages(conversation_id, pinned_at DESC) WHERE pinned_at IS NOT NULL AND NOT is_removed;
CREATE INDEX ix_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE message_reactions (
  message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX ix_message_reactions_msg ON message_reactions(message_id);

-- ---------- BOOKS / PAPERS / REQUESTS ----------
CREATE TABLE research_fields (
  id   SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL UNIQUE               -- AI/ML, Cyber Security, ...
);

CREATE TABLE resources (                -- shared catalogue (no duplicate titles)
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type             resource_type NOT NULL,
  title            TEXT NOT NULL,
  author           TEXT,
  field_id         SMALLINT REFERENCES research_fields(id),   -- papers only
  publication_name TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (type = 'paper' OR field_id IS NULL)
);
CREATE UNIQUE INDEX ux_resources_identity
  ON resources (type, lower(title), lower(coalesce(author,'')));
CREATE INDEX ix_resources_title_trgm  ON resources USING gin (title  gin_trgm_ops);
CREATE INDEX ix_resources_author_trgm ON resources USING gin (author gin_trgm_ops);

CREATE TABLE user_resources (           -- My Books / My Research Papers
  user_id           UUID NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  resource_id       BIGINT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  file_id           BIGINT REFERENCES files(id) ON DELETE SET NULL,
  source_request_id BIGINT,               -- FK added below (circular)
  added_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, resource_id)
);
CREATE INDEX ix_user_resources_res ON user_resources(resource_id, user_id);  -- "who holds it?"

CREATE TABLE resource_requests (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requester_id         UUID NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  owner_id             UUID NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  resource_id          BIGINT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  status               request_status NOT NULL DEFAULT 'pending',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  responded_at         TIMESTAMPTZ,       -- accept / reject time
  cancelled_at         TIMESTAMPTZ,       -- cancel time (requester)
  sent_at              TIMESTAMPTZ,       -- file sent time (speed = sent - responded)
  delivered_message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  rating               rating_value,
  rated_at             TIMESTAMPTZ,
  CHECK (requester_id <> owner_id),
  CHECK (rating IS NULL OR status IN ('sent','fulfilled')),
  CHECK (status <> 'fulfilled' OR rating IS NOT NULL)
);
-- no duplicate open request for the same item and owner
CREATE UNIQUE INDEX ux_request_open
  ON resource_requests(requester_id, owner_id, resource_id)
  WHERE status IN ('pending','accepted','sent');
CREATE INDEX ix_req_owner     ON resource_requests(owner_id,     status, created_at DESC); -- To Me
CREATE INDEX ix_req_requester ON resource_requests(requester_id, status, created_at DESC); -- From Me

ALTER TABLE user_resources
  ADD CONSTRAINT fk_user_resources_request
  FOREIGN KEY (source_request_id) REFERENCES resource_requests(id) ON DELETE SET NULL;

CREATE TABLE membership_events (        -- score ledger; one per rated request
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id       BIGINT NOT NULL UNIQUE REFERENCES resource_requests(id) ON DELETE CASCADE,
  accuracy         rating_value NOT NULL,
  response_seconds INT NOT NULL CHECK (response_seconds >= 0),
  accuracy_points  INT NOT NULL,          -- +10 / -10
  speed_bonus      INT NOT NULL DEFAULT 0,-- +5 / +2 / 0 (right only)
  points_delta     INT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (points_delta = accuracy_points + speed_bonus)
);
CREATE INDEX ix_membership_owner ON membership_events(owner_id, created_at DESC);

-- keep cached points + tier in sync with the ledger
CREATE OR REPLACE FUNCTION trg_apply_membership() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  new_points INT;
  new_tier SMALLINT;
BEGIN
  UPDATE user_profiles p
     SET membership_points = GREATEST(0, p.membership_points + NEW.points_delta)
   WHERE p.user_id = NEW.owner_id
   RETURNING membership_points INTO new_points;

  IF new_points IS NOT NULL THEN
    SELECT id INTO new_tier
      FROM membership_tiers
     WHERE min_points <= new_points
     ORDER BY min_points DESC
     LIMIT 1;
    UPDATE user_profiles SET tier_id = COALESCE(new_tier, 1) WHERE user_id = NEW.owner_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER membership_apply AFTER INSERT ON membership_events
FOR EACH ROW EXECUTE FUNCTION trg_apply_membership();

-- ---------- NOTIFICATIONS ----------
CREATE TABLE notifications (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  type          notif_type NOT NULL,
  message       TEXT NOT NULL,
  request_id    BIGINT REFERENCES resource_requests(id) ON DELETE CASCADE,
  message_id    BIGINT REFERENCES messages(id)  ON DELETE CASCADE,
  question_id   BIGINT REFERENCES questions(id) ON DELETE CASCADE,
  answer_id     BIGINT REFERENCES answers(id)   ON DELETE CASCADE,
  is_read       BOOLEAN NOT NULL DEFAULT FALSE,   -- New vs Old
  email_sent_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_notif_user   ON notifications(user_id, created_at DESC);
CREATE INDEX ix_notif_unread ON notifications(user_id) WHERE NOT is_read;   -- bell badge

-- ---------- STUDY TOOLKIT ----------
CREATE TABLE note_collections (         -- CSE 3109, STAT 3107 ...
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code TEXT NOT NULL,
  title       TEXT,
  UNIQUE (user_id, course_code)
);
CREATE TABLE notes (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  collection_id BIGINT NOT NULL REFERENCES note_collections(id) ON DELETE CASCADE,
  file_id       BIGINT REFERENCES files(id) ON DELETE SET NULL,   -- uploaded note
  title         TEXT NOT NULL,
  lecture_no    INT,
  paper         paper_type NOT NULL DEFAULT 'plain',
  paper_color   TEXT NOT NULL DEFAULT '#FFFFFF',
  content       TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (content IS NOT NULL OR file_id IS NOT NULL)
);
CREATE INDEX ix_notes_collection ON notes(collection_id, lecture_no);
CREATE INDEX ix_notes_title_trgm ON notes USING gin (title gin_trgm_ops);
CREATE TRIGGER notes_set_updated_at BEFORE UPDATE ON notes
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE todo_tasks (               -- "reset at 12am" = query WHERE task_date = today (user tz)
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_text TEXT NOT NULL CHECK (btrim(task_text) <> ''),
  task_date DATE NOT NULL,
  is_done   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_todo_user_day ON todo_tasks(user_id, task_date);

-- ---------- MODERATION ----------
CREATE TABLE reports (                  -- exactly ONE target, FK-enforced
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reporter_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id      BIGINT REFERENCES questions(id) ON DELETE CASCADE,
  answer_id        BIGINT REFERENCES answers(id)   ON DELETE CASCADE,
  message_id       BIGINT REFERENCES messages(id)  ON DELETE CASCADE,
  reported_user_id UUID REFERENCES users(id)     ON DELETE CASCADE,
  reason           TEXT NOT NULL,
  status           report_status NOT NULL DEFAULT 'open',
  handled_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  admin_note       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  handled_at       TIMESTAMPTZ,
  CHECK (num_nonnulls(question_id, answer_id, message_id, reported_user_id) = 1)
);
CREATE INDEX ix_reports_queue ON reports(created_at) WHERE status = 'open';

CREATE TABLE user_sanctions (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admin_id  UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  report_id BIGINT REFERENCES reports(id) ON DELETE SET NULL,
  type      sanction_type NOT NULL,
  reason    TEXT,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at   TIMESTAMPTZ
);
CREATE INDEX ix_sanctions_user ON user_sanctions(user_id);

CREATE TABLE audit_logs (               -- no FK on target: history must outlive it
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id    UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   BIGINT,
  details     JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_audit_time ON audit_logs(created_at DESC);

-- ---------- ADDITIONAL FOREIGN-KEY INDEXES ----------
CREATE INDEX ix_messages_sender ON messages(sender_id);
CREATE INDEX ix_files_owner_live ON files(owner_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_questions_attachment ON questions(attachment_file_id);
CREATE INDEX ix_answers_author ON answers(author_id);
CREATE INDEX ix_resources_field ON resources(field_id);
CREATE INDEX ix_user_resources_file ON user_resources(file_id);
CREATE INDEX ix_resource_requests_resource ON resource_requests(resource_id);
CREATE INDEX ix_resource_requests_message ON resource_requests(delivered_message_id);
CREATE INDEX ix_membership_events_request ON membership_events(request_id);
CREATE INDEX ix_notifications_actor ON notifications(actor_id);
CREATE INDEX ix_notifications_request ON notifications(request_id);
CREATE INDEX ix_notifications_message ON notifications(message_id);
CREATE INDEX ix_notifications_question ON notifications(question_id);
CREATE INDEX ix_notifications_answer ON notifications(answer_id);
CREATE INDEX ix_reports_reporter ON reports(reporter_id);
CREATE INDEX ix_reports_handled_by ON reports(handled_by);
CREATE INDEX ix_sanctions_admin ON user_sanctions(admin_id);
CREATE INDEX ix_sanctions_report ON user_sanctions(report_id);
CREATE INDEX ix_audit_admin ON audit_logs(admin_id);
CREATE INDEX ix_notes_file ON notes(file_id);
CREATE INDEX ix_profiles_avatar ON user_profiles(avatar_file_id);

-- Prevent a sender from inserting a message into a conversation they do not belong to.
CREATE OR REPLACE FUNCTION enforce_conversation_sender()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM conversations c
     WHERE c.id = NEW.conversation_id
       AND NEW.sender_id IN (c.user_low_id, c.user_high_id)
  ) THEN
    RAISE EXCEPTION 'Message sender must be a participant in the conversation'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_sender_participant
BEFORE INSERT OR UPDATE ON messages
FOR EACH ROW EXECUTE FUNCTION enforce_conversation_sender();

-- ---------- USEFUL VIEWS ----------
-- Who can share a given item (FR-25/26): sharing ON, not blocked either way
CREATE VIEW v_sharers WITH (security_invoker = true) AS
SELECT ur.resource_id, ur.user_id AS owner_id, u.username, t.name AS tier
FROM user_resources ur
JOIN users u          ON u.id = ur.user_id AND u.status = 'active'
JOIN user_profiles p  ON p.user_id = u.id AND p.resource_sharing_enabled
JOIN membership_tiers t ON t.id = p.tier_id;
-- (service adds: AND NOT EXISTS (SELECT 1 FROM blocks WHERE (blocker_id,blocked_id) IN ((me,owner),(owner,me))))

-- My Connections (FR-53): people with an accepted/completed request between them
CREATE VIEW v_connections WITH (security_invoker = true) AS
SELECT requester_id AS user_id, owner_id AS peer_id FROM resource_requests
 WHERE status IN ('accepted','sent','fulfilled')
UNION
SELECT owner_id, requester_id FROM resource_requests
 WHERE status IN ('accepted','sent','fulfilled');

-- Orphans: files no row references any more (cleanup job deletes these + the stored object)
CREATE VIEW v_orphan_files WITH (security_invoker = true) AS
SELECT f.* FROM files f
WHERE f.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM messages         m WHERE m.file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM notes            n WHERE n.file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM questions        q WHERE q.attachment_file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM user_resources  ur WHERE ur.file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM user_profiles    p WHERE p.avatar_file_id = f.id);


-- Views are also restricted; do not expose them directly through the browser API.
REVOKE ALL ON TABLE public.v_sharers, public.v_connections, public.v_orphan_files FROM anon, authenticated;

-- YouTube course discovery, lecture cache and progress. Safe to run more than once.
ALTER TABLE public.playlists
  ADD COLUMN IF NOT EXISTS youtube_playlist_id TEXT,
  ADD COLUMN IF NOT EXISTS description         TEXT,
  ADD COLUMN IF NOT EXISTS fetched_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS videos_fetched_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unavailable         BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS ux_playlists_youtube ON public.playlists(course_id, youtube_playlist_id);

CREATE TABLE IF NOT EXISTS public.playlist_videos (
  playlist_id BIGINT NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  video_id    TEXT NOT NULL,
  title       TEXT NOT NULL,
  position    INT NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (playlist_id, video_id)
);

-- Deliberately no foreign key to playlist_videos: progress survives cache refreshes.
CREATE TABLE IF NOT EXISTS public.video_progress (
  user_id          UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  playlist_id      BIGINT NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  video_id         TEXT NOT NULL,
  completed        BOOLEAN NOT NULL DEFAULT FALSE,
  position_seconds INT NOT NULL DEFAULT 0 CHECK (position_seconds >= 0),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, playlist_id, video_id)
);

CREATE TABLE IF NOT EXISTS public.subject_searches (
  subject   TEXT PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.youtube_search_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_youtube_search_log ON public.youtube_search_log(user_id, created_at);

ALTER TABLE public.playlist_videos    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.video_progress     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subject_searches   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.youtube_search_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.playlist_videos, public.video_progress,
  public.subject_searches, public.youtube_search_log FROM anon, authenticated;

-- View counts, StudyPath video comments and book-to-subject cache. Safe to run more than once.
ALTER TABLE public.playlists
  ADD COLUMN IF NOT EXISTS view_count BIGINT,
  ADD COLUMN IF NOT EXISTS views_at   TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.video_comments (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  video_id   TEXT NOT NULL,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_video_comments ON public.video_comments(video_id, id DESC);

CREATE TABLE IF NOT EXISTS public.book_subjects (
  book_title TEXT PRIMARY KEY,
  subject    TEXT NOT NULL          -- empty: not a study book
);

ALTER TABLE public.video_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.book_subjects  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.video_comments, public.book_subjects FROM anon, authenticated;

-- Q&A under each lecture, answer ratings and comment editing. Safe to run more than once.
ALTER TABLE public.questions
  ADD COLUMN IF NOT EXISTS video_id       TEXT,
  ADD COLUMN IF NOT EXISTS awaiting_check BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS ix_questions_video ON public.questions(playlist_id, video_id);

ALTER TABLE public.video_comments ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.answer_ratings (
  answer_id BIGINT NOT NULL REFERENCES public.answers(id) ON DELETE CASCADE,
  user_id   UUID   NOT NULL REFERENCES public.users(id)   ON DELETE CASCADE,
  rating    SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 3),
  PRIMARY KEY (answer_id, user_id)
);
ALTER TABLE public.answer_ratings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.answer_ratings FROM anon, authenticated;

-- Replies to StudyPath comments. Safe to run more than once.
ALTER TABLE public.video_comments
  ADD COLUMN IF NOT EXISTS parent_id BIGINT REFERENCES public.video_comments(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS ix_video_comments_parent ON public.video_comments(parent_id);

-- How many playlists a course was last searched for. Safe to run more than once.
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS playlist_depth SMALLINT NOT NULL DEFAULT 0;

-- Topic searches live inside their main course. Safe to run more than once.
ALTER TABLE public.playlists        ADD COLUMN IF NOT EXISTS is_main  BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.subject_searches ADD COLUMN IF NOT EXISTS is_topic BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.topic_playlists (
  topic       TEXT NOT NULL,
  playlist_id BIGINT NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  PRIMARY KEY (topic, playlist_id)
);
ALTER TABLE public.topic_playlists ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.topic_playlists FROM anon, authenticated;

-- ---------- ROW LEVEL SECURITY ----------
-- This project uses the Express API for database access. Enable RLS and create no
-- anon/authenticated table policies by default: browser clients cannot read/write
-- application tables directly. The backend must use the Supabase service-role key
-- stored only in server environment variables. Never put it in Vite/frontend env.
DO $$
DECLARE t RECORD;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;

-- ---------- DEPLOYMENT NOTES ----------
-- 1. Run this file once in the SQL Editor of a NEW/empty Supabase project.
-- 2. In Supabase Auth settings, configure email confirmation and redirect URLs.
-- 3. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY only in the Express backend.
-- 4. Use Supabase Auth client for sign-up/sign-in; do not store passwords yourself.
-- 5. Upload files to a private Supabase Storage bucket and store the object key in files.storage_key.
-- 6. This schema does not automatically configure Storage bucket policies or app-specific API authorization.
-- 7. `role` must only be changed by trusted backend/admin code; never trust a role from client input.

-- Replies under Q&A answers, and thumbs up/down on questions. Safe to run more than once.
CREATE TABLE IF NOT EXISTS public.answer_replies (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  answer_id  BIGINT NOT NULL REFERENCES public.answers(id) ON DELETE CASCADE,
  parent_id  BIGINT REFERENCES public.answer_replies(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_answer_replies_answer ON public.answer_replies(answer_id);

CREATE TABLE IF NOT EXISTS public.question_votes (
  question_id BIGINT NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  vote        SMALLINT NOT NULL CHECK (vote IN (-1, 1)),
  PRIMARY KEY (question_id, user_id)
);

ALTER TABLE public.answer_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.answer_replies, public.question_votes FROM anon, authenticated;

-- Favourite playlists inside a collection folder. Safe to run more than once.
ALTER TABLE public.playlist_folder_items ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT false;
