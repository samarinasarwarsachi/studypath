


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE TYPE "public"."account_status" AS ENUM (
    'active',
    'suspended'
);


ALTER TYPE "public"."account_status" OWNER TO "postgres";


CREATE TYPE "public"."ai_role" AS ENUM (
    'user',
    'assistant'
);


ALTER TYPE "public"."ai_role" OWNER TO "postgres";


CREATE TYPE "public"."file_status" AS ENUM (
    'ready',
    'quarantined'
);


ALTER TYPE "public"."file_status" OWNER TO "postgres";


CREATE TYPE "public"."notif_type" AS ENUM (
    'resource_request',
    'request_accepted',
    'request_rejected',
    'resource_received',
    'new_message',
    'new_answer',
    'todo_reset_reminder',
    'report_outcome'
);


ALTER TYPE "public"."notif_type" OWNER TO "postgres";


CREATE TYPE "public"."paper_type" AS ENUM (
    'plain',
    'grid',
    'graph'
);


ALTER TYPE "public"."paper_type" OWNER TO "postgres";


CREATE TYPE "public"."rating_value" AS ENUM (
    'right',
    'wrong'
);


ALTER TYPE "public"."rating_value" OWNER TO "postgres";


CREATE TYPE "public"."reading_status" AS ENUM (
    'to_read',
    'reading',
    'read'
);


ALTER TYPE "public"."reading_status" OWNER TO "postgres";


CREATE TYPE "public"."report_status" AS ENUM (
    'open',
    'removed',
    'actioned',
    'dismissed'
);


ALTER TYPE "public"."report_status" OWNER TO "postgres";


CREATE TYPE "public"."request_status" AS ENUM (
    'pending',
    'accepted',
    'sent',
    'fulfilled',
    'rejected',
    'cancelled'
);


ALTER TYPE "public"."request_status" OWNER TO "postgres";


CREATE TYPE "public"."resource_type" AS ENUM (
    'book',
    'paper'
);


ALTER TYPE "public"."resource_type" OWNER TO "postgres";


CREATE TYPE "public"."sanction_type" AS ENUM (
    'warn',
    'suspend'
);


ALTER TYPE "public"."sanction_type" OWNER TO "postgres";


CREATE TYPE "public"."theme_pref" AS ENUM (
    'light',
    'dark'
);


ALTER TYPE "public"."theme_pref" OWNER TO "postgres";


CREATE TYPE "public"."user_role" AS ENUM (
    'student',
    'admin'
);


ALTER TYPE "public"."user_role" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."can_write_studypath_upload_intent"("target_bucket" "text", "target_name" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT target_bucket = 'studypath-files'
     AND EXISTS (
       SELECT 1
         FROM public.storage_upload_intents i
        WHERE i.owner_id = auth.uid()
          AND i.storage_key = target_name
          AND i.status = 'pending'
          AND i.expires_at > now()
     );
$$;


ALTER FUNCTION "public"."can_write_studypath_upload_intent"("target_bucket" "text", "target_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."enforce_conversation_sender"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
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


ALTER FUNCTION "public"."enforce_conversation_sender"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_auth_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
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


ALTER FUNCTION "public"."handle_new_auth_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_file_storage_cleanup_reference"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(21332, 20041);
  IF EXISTS (
    SELECT 1 FROM public.storage_cleanup_queue q
     WHERE q.storage_key = NEW.storage_key
  ) THEN
    RAISE EXCEPTION 'Storage key is pending cleanup and cannot be referenced: %', NEW.storage_key
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."prevent_file_storage_cleanup_reference"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trg_answer_count"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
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


ALTER FUNCTION "public"."trg_answer_count"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trg_apply_membership"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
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


ALTER FUNCTION "public"."trg_apply_membership"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."ai_conversations" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "title" "text" DEFAULT ''::"text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "encrypted_title" "bytea",
    "title_nonce" "bytea",
    "title_authentication_tag" "bytea",
    "title_encryption_version" "text",
    "title_aad_version" smallint DEFAULT 0 NOT NULL,
    "teaching_mode" "text" DEFAULT 'learn'::"text" NOT NULL,
    "session_anchor_id" bigint,
    "session_turns" integer DEFAULT 0 NOT NULL,
    "summary_through_id" bigint DEFAULT 0 NOT NULL,
    "encrypted_summary" "bytea",
    "summary_nonce" "bytea",
    "summary_authentication_tag" "bytea",
    "summary_encryption_version" "text",
    "summary_aad_version" smallint DEFAULT 0 NOT NULL,
    CONSTRAINT "ai_conversations_summary_nonce_length" CHECK ((("summary_nonce" IS NULL) OR ("octet_length"("summary_nonce") = 12))),
    CONSTRAINT "ai_conversations_summary_tag_length" CHECK ((("summary_authentication_tag" IS NULL) OR ("octet_length"("summary_authentication_tag") = 16))),
    CONSTRAINT "ai_conversations_teaching_mode_check" CHECK (("teaching_mode" = ANY (ARRAY['learn'::"text", 'hint'::"text", 'code'::"text", 'practice'::"text"]))),
    CONSTRAINT "ai_conversations_title_nonce_length" CHECK ((("title_nonce" IS NULL) OR ("octet_length"("title_nonce") = 12))),
    CONSTRAINT "ai_conversations_title_tag_length" CHECK ((("title_authentication_tag" IS NULL) OR ("octet_length"("title_authentication_tag") = 16)))
);


ALTER TABLE "public"."ai_conversations" OWNER TO "postgres";


ALTER TABLE "public"."ai_conversations" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."ai_conversations_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."ai_messages" (
    "id" bigint NOT NULL,
    "conversation_id" bigint NOT NULL,
    "role" "public"."ai_role" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "encrypted_content" "bytea" NOT NULL,
    "nonce" "bytea" NOT NULL,
    "authentication_tag" "bytea" NOT NULL,
    "encryption_version" "text" NOT NULL,
    "aad_version" smallint DEFAULT 0 NOT NULL,
    CONSTRAINT "ai_messages_authentication_tag_length" CHECK (("octet_length"("authentication_tag") = 16)),
    CONSTRAINT "ai_messages_nonce_length" CHECK (("octet_length"("nonce") = 12))
);


ALTER TABLE "public"."ai_messages" OWNER TO "postgres";


ALTER TABLE "public"."ai_messages" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."ai_messages_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."ai_preferences" (
    "user_id" "uuid" NOT NULL,
    "explanation_level" "text" DEFAULT 'intermediate'::"text" NOT NULL,
    "response_style" "text" DEFAULT 'step_by_step'::"text" NOT NULL,
    "preferred_language" "text" DEFAULT 'Auto'::"text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ai_preferences_explanation_level_check" CHECK (("explanation_level" = ANY (ARRAY['beginner'::"text", 'intermediate'::"text", 'advanced'::"text"]))),
    CONSTRAINT "ai_preferences_preferred_language_check" CHECK (("preferred_language" = ANY (ARRAY['English'::"text", 'Bangla'::"text", 'Auto'::"text"]))),
    CONSTRAINT "ai_preferences_response_style_check" CHECK (("response_style" = ANY (ARRAY['step_by_step'::"text", 'examples'::"text", 'concise'::"text"])))
);


ALTER TABLE "public"."ai_preferences" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_request_idempotency" (
    "user_id" "uuid" NOT NULL,
    "request_id" "text" NOT NULL,
    "request_fingerprint" "bytea" NOT NULL,
    "fingerprint_nonce" "bytea" NOT NULL,
    "fingerprint_authentication_tag" "bytea" NOT NULL,
    "fingerprint_encryption_version" "text" NOT NULL,
    "fingerprint_aad_version" smallint DEFAULT 1 NOT NULL,
    "state" "text" NOT NULL,
    "lease_token" "uuid",
    "lease_expires_at" timestamp with time zone,
    "response_content" "bytea",
    "response_nonce" "bytea",
    "response_authentication_tag" "bytea",
    "response_encryption_version" "text",
    "response_aad_version" smallint,
    "conversation_id" bigint,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone,
    CONSTRAINT "ai_request_idempotency_check" CHECK (((("state" = 'processing'::"text") AND ("lease_token" IS NOT NULL) AND ("lease_expires_at" IS NOT NULL) AND ("response_content" IS NULL) AND ("expires_at" IS NULL)) OR (("state" = 'retryable'::"text") AND ("lease_token" IS NULL) AND ("lease_expires_at" IS NULL) AND ("response_content" IS NULL) AND ("expires_at" IS NOT NULL)) OR (("state" = 'completed'::"text") AND ("lease_token" IS NULL) AND ("lease_expires_at" IS NULL) AND ("response_content" IS NOT NULL) AND ("response_nonce" IS NOT NULL) AND ("octet_length"("response_nonce") = 12) AND ("response_authentication_tag" IS NOT NULL) AND ("octet_length"("response_authentication_tag") = 16) AND ("response_encryption_version" IS NOT NULL) AND ("response_aad_version" IS NOT NULL) AND ("conversation_id" IS NOT NULL) AND ("expires_at" IS NOT NULL)))),
    CONSTRAINT "ai_request_idempotency_fingerprint_authentication_tag_check" CHECK (("octet_length"("fingerprint_authentication_tag") = 16)),
    CONSTRAINT "ai_request_idempotency_fingerprint_nonce_check" CHECK (("octet_length"("fingerprint_nonce") = 12)),
    CONSTRAINT "ai_request_idempotency_request_id_check" CHECK (("request_id" ~ '^[A-Za-z0-9._-]{1,100}$'::"text")),
    CONSTRAINT "ai_request_idempotency_state_check" CHECK (("state" = ANY (ARRAY['processing'::"text", 'retryable'::"text", 'completed'::"text"])))
);


ALTER TABLE "public"."ai_request_idempotency" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_requests" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "usage_date" "date" NOT NULL,
    "state" "text" DEFAULT 'reserved'::"text" NOT NULL,
    "reserved_micros" bigint NOT NULL,
    "cost_micros" bigint,
    "input_tokens" integer,
    "output_tokens" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "settled_at" timestamp with time zone,
    CONSTRAINT "ai_requests_cost_micros_check" CHECK ((("cost_micros" IS NULL) OR ("cost_micros" >= 0))),
    CONSTRAINT "ai_requests_reserved_micros_check" CHECK (("reserved_micros" >= 0)),
    CONSTRAINT "ai_requests_state_check" CHECK (("state" = ANY (ARRAY['reserved'::"text", 'completed'::"text", 'refunded'::"text"])))
);


ALTER TABLE "public"."ai_requests" OWNER TO "postgres";


ALTER TABLE "public"."ai_requests" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."ai_requests_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."ai_spend_daily" (
    "usage_date" "date" NOT NULL,
    "reserved_micros" bigint DEFAULT 0 NOT NULL,
    "spent_micros" bigint DEFAULT 0 NOT NULL,
    "request_count" bigint DEFAULT 0 NOT NULL,
    CONSTRAINT "ai_spend_daily_request_count_check" CHECK (("request_count" >= 0)),
    CONSTRAINT "ai_spend_daily_reserved_micros_check" CHECK (("reserved_micros" >= 0)),
    CONSTRAINT "ai_spend_daily_spent_micros_check" CHECK (("spent_micros" >= 0))
);


ALTER TABLE "public"."ai_spend_daily" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_usage_daily" (
    "user_id" "uuid" NOT NULL,
    "usage_date" "date" NOT NULL,
    "request_count" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "ai_usage_daily_request_count_check" CHECK (("request_count" >= 0))
);


ALTER TABLE "public"."ai_usage_daily" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."answers" (
    "id" bigint NOT NULL,
    "question_id" bigint NOT NULL,
    "author_id" "uuid" NOT NULL,
    "body" "text" NOT NULL,
    "is_removed" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "answers_body_check" CHECK (("btrim"("body") <> ''::"text"))
);


ALTER TABLE "public"."answers" OWNER TO "postgres";


ALTER TABLE "public"."answers" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."answers_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."audit_logs" (
    "id" bigint NOT NULL,
    "admin_id" "uuid" NOT NULL,
    "action" "text" NOT NULL,
    "target_type" "text" NOT NULL,
    "target_id" bigint,
    "details" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."audit_logs" OWNER TO "postgres";


ALTER TABLE "public"."audit_logs" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."audit_logs_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."auth_signup_notification_limits" (
    "email_hash" character(64) NOT NULL,
    "sent_count" smallint DEFAULT 0 NOT NULL,
    "window_started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "auth_signup_notification_limits_sent_count_check" CHECK (("sent_count" >= 0))
);


ALTER TABLE "public"."auth_signup_notification_limits" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."auth_verification_attempts" (
    "email_hash" character(64) NOT NULL,
    "failed_attempts" smallint DEFAULT 0 NOT NULL,
    "window_started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "locked_until" timestamp with time zone,
    "resend_available_at" timestamp with time zone,
    CONSTRAINT "auth_verification_attempts_failed_attempts_check" CHECK (("failed_attempts" >= 0))
);


ALTER TABLE "public"."auth_verification_attempts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."blocks" (
    "blocker_id" "uuid" NOT NULL,
    "blocked_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "blocks_check" CHECK (("blocker_id" <> "blocked_id"))
);


ALTER TABLE "public"."blocks" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."conversations" (
    "id" bigint NOT NULL,
    "user_low_id" "uuid" NOT NULL,
    "user_high_id" "uuid" NOT NULL,
    "last_message_at" timestamp with time zone,
    "last_read_low_at" timestamp with time zone,
    "last_read_high_at" timestamp with time zone,
    "last_delivered_low_at" timestamp with time zone,
    "last_delivered_high_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "status" "text" DEFAULT 'accepted'::"text" NOT NULL,
    "initiated_by" "uuid",
    CONSTRAINT "conversations_check" CHECK (("user_low_id" < "user_high_id")),
    CONSTRAINT "conversations_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'accepted'::"text", 'declined'::"text"])))
);


ALTER TABLE "public"."conversations" OWNER TO "postgres";


ALTER TABLE "public"."conversations" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."conversations_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."course_topics" (
    "id" bigint NOT NULL,
    "course_id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "sort_order" smallint DEFAULT 0 NOT NULL
);


ALTER TABLE "public"."course_topics" OWNER TO "postgres";


ALTER TABLE "public"."course_topics" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."course_topics_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."courses" (
    "id" bigint NOT NULL,
    "title" "text" NOT NULL,
    "slug" "text" NOT NULL,
    "description" "text",
    "category" "text",
    "is_popular" boolean DEFAULT false NOT NULL,
    "popular_rank" smallint,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."courses" OWNER TO "postgres";


ALTER TABLE "public"."courses" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."courses_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."creators" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "channel_url" "text",
    CONSTRAINT "creators_channel_url_check" CHECK ((("channel_url" IS NULL) OR ("channel_url" ~* '^https?://'::"text")))
);


ALTER TABLE "public"."creators" OWNER TO "postgres";


ALTER TABLE "public"."creators" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."creators_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."files" (
    "id" bigint NOT NULL,
    "owner_id" "uuid",
    "original_name" "text" NOT NULL,
    "storage_key" "text" NOT NULL,
    "mime_type" "text" NOT NULL,
    "size_bytes" bigint NOT NULL,
    "sha256" character(64),
    "status" "public"."file_status" DEFAULT 'ready'::"public"."file_status" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "deleted_at" timestamp with time zone,
    CONSTRAINT "files_size_bytes_check" CHECK ((("size_bytes" > 0) AND ("size_bytes" <= 50000000)))
);


ALTER TABLE "public"."files" OWNER TO "postgres";


ALTER TABLE "public"."files" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."files_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."library_folders" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "kind" "public"."resource_type" NOT NULL,
    "parent_id" bigint,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "library_folders_name_check" CHECK ((("char_length"("name") >= 1) AND ("char_length"("name") <= 80)))
);


ALTER TABLE "public"."library_folders" OWNER TO "postgres";


ALTER TABLE "public"."library_folders" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."library_folders_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."membership_events" (
    "id" bigint NOT NULL,
    "owner_id" "uuid" NOT NULL,
    "request_id" bigint NOT NULL,
    "accuracy" "public"."rating_value" NOT NULL,
    "response_seconds" integer NOT NULL,
    "accuracy_points" integer NOT NULL,
    "speed_bonus" integer DEFAULT 0 NOT NULL,
    "points_delta" integer NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "membership_events_check" CHECK (("points_delta" = ("accuracy_points" + "speed_bonus"))),
    CONSTRAINT "membership_events_response_seconds_check" CHECK (("response_seconds" >= 0))
);


ALTER TABLE "public"."membership_events" OWNER TO "postgres";


ALTER TABLE "public"."membership_events" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."membership_events_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."membership_tiers" (
    "id" smallint NOT NULL,
    "name" "text" NOT NULL,
    "min_points" integer NOT NULL,
    CONSTRAINT "membership_tiers_min_points_check" CHECK (("min_points" >= 0))
);


ALTER TABLE "public"."membership_tiers" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."messages" (
    "id" bigint NOT NULL,
    "conversation_id" bigint NOT NULL,
    "sender_id" "uuid" NOT NULL,
    "body" "text",
    "file_id" bigint,
    "is_removed" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "share_kind" "text",
    "link_url" "text",
    CONSTRAINT "messages_content_check" CHECK ((("body" IS NOT NULL) OR ("file_id" IS NOT NULL) OR ("link_url" IS NOT NULL))),
    CONSTRAINT "messages_link_url_check" CHECK ((("link_url" IS NULL) OR (("char_length"("link_url") <= 2048) AND ("link_url" ~* '^https://[^[:space:]]+$'::"text") AND ("file_id" IS NULL)))),
    CONSTRAINT "messages_share_kind_check" CHECK ((("share_kind" IS NULL) OR ("share_kind" = ANY (ARRAY['book'::"text", 'note'::"text", 'paper'::"text"]))))
);


ALTER TABLE "public"."messages" OWNER TO "postgres";


ALTER TABLE "public"."messages" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."messages_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."note_collections" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "course_code" "text" NOT NULL,
    "title" "text"
);


ALTER TABLE "public"."note_collections" OWNER TO "postgres";


ALTER TABLE "public"."note_collections" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."note_collections_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."note_inline_image_refs" (
    "note_id" bigint NOT NULL,
    "file_id" bigint NOT NULL
);


ALTER TABLE "public"."note_inline_image_refs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."notes" (
    "id" bigint NOT NULL,
    "collection_id" bigint NOT NULL,
    "file_id" bigint,
    "title" "text" NOT NULL,
    "lecture_no" integer,
    "paper" "public"."paper_type" DEFAULT 'plain'::"public"."paper_type" NOT NULL,
    "paper_color" "text" DEFAULT '#FFFFFF'::"text" NOT NULL,
    "content" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "notes_check" CHECK ((("content" IS NOT NULL) OR ("file_id" IS NOT NULL)))
);


ALTER TABLE "public"."notes" OWNER TO "postgres";


ALTER TABLE "public"."notes" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."notes_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."notifications" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "actor_id" "uuid",
    "type" "public"."notif_type" NOT NULL,
    "message" "text" NOT NULL,
    "request_id" bigint,
    "message_id" bigint,
    "question_id" bigint,
    "answer_id" bigint,
    "is_read" boolean DEFAULT false NOT NULL,
    "email_sent_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."notifications" OWNER TO "postgres";


ALTER TABLE "public"."notifications" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."notifications_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."playlists" (
    "id" bigint NOT NULL,
    "course_id" bigint NOT NULL,
    "creator_id" bigint NOT NULL,
    "title" "text" NOT NULL,
    "url" "text" NOT NULL,
    "thumbnail_url" "text",
    "lesson_count" integer,
    CONSTRAINT "playlists_lesson_count_check" CHECK ((("lesson_count" IS NULL) OR ("lesson_count" >= 0))),
    CONSTRAINT "playlists_thumbnail_url_check" CHECK ((("thumbnail_url" IS NULL) OR ("thumbnail_url" ~* '^https?://'::"text"))),
    CONSTRAINT "playlists_url_check" CHECK (("url" ~* '^https?://'::"text"))
);


ALTER TABLE "public"."playlists" OWNER TO "postgres";


ALTER TABLE "public"."playlists" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."playlists_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."questions" (
    "id" bigint NOT NULL,
    "playlist_id" bigint NOT NULL,
    "author_id" "uuid" NOT NULL,
    "attachment_file_id" bigint,
    "title" character varying(200) NOT NULL,
    "body" "text" NOT NULL,
    "answer_count" integer DEFAULT 0 NOT NULL,
    "is_removed" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "search_vector" "tsvector" GENERATED ALWAYS AS (("setweight"("to_tsvector"('"english"'::"regconfig", (COALESCE("title", ''::character varying))::"text"), 'A'::"char") || "setweight"("to_tsvector"('"english"'::"regconfig", COALESCE("body", ''::"text")), 'B'::"char"))) STORED,
    CONSTRAINT "questions_body_check" CHECK (("btrim"("body") <> ''::"text")),
    CONSTRAINT "questions_title_check" CHECK (("btrim"(("title")::"text") <> ''::"text"))
);


ALTER TABLE "public"."questions" OWNER TO "postgres";


ALTER TABLE "public"."questions" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."questions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."rate_limit_hits" (
    "key" "text" NOT NULL,
    "window_start" timestamp with time zone NOT NULL,
    "hits" integer DEFAULT 1 NOT NULL
);


ALTER TABLE "public"."rate_limit_hits" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."reports" (
    "id" bigint NOT NULL,
    "reporter_id" "uuid" NOT NULL,
    "question_id" bigint,
    "answer_id" bigint,
    "message_id" bigint,
    "reported_user_id" "uuid",
    "reason" "text" NOT NULL,
    "status" "public"."report_status" DEFAULT 'open'::"public"."report_status" NOT NULL,
    "handled_by" "uuid",
    "admin_note" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "handled_at" timestamp with time zone,
    CONSTRAINT "reports_check" CHECK (("num_nonnulls"("question_id", "answer_id", "message_id", "reported_user_id") = 1))
);


ALTER TABLE "public"."reports" OWNER TO "postgres";


ALTER TABLE "public"."reports" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."reports_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."research_fields" (
    "id" smallint NOT NULL,
    "name" "text" NOT NULL
);


ALTER TABLE "public"."research_fields" OWNER TO "postgres";


ALTER TABLE "public"."research_fields" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."research_fields_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."resource_requests" (
    "id" bigint NOT NULL,
    "requester_id" "uuid" NOT NULL,
    "owner_id" "uuid" NOT NULL,
    "resource_id" bigint NOT NULL,
    "status" "public"."request_status" DEFAULT 'pending'::"public"."request_status" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "responded_at" timestamp with time zone,
    "sent_at" timestamp with time zone,
    "delivered_message_id" bigint,
    "rating" "public"."rating_value",
    "rated_at" timestamp with time zone,
    CONSTRAINT "resource_requests_check" CHECK (("requester_id" <> "owner_id")),
    CONSTRAINT "resource_requests_check1" CHECK ((("rating" IS NULL) OR ("status" = ANY (ARRAY['sent'::"public"."request_status", 'fulfilled'::"public"."request_status"])))),
    CONSTRAINT "resource_requests_check2" CHECK ((("status" <> 'fulfilled'::"public"."request_status") OR ("rating" IS NOT NULL)))
);


ALTER TABLE "public"."resource_requests" OWNER TO "postgres";


ALTER TABLE "public"."resource_requests" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."resource_requests_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."resources" (
    "id" bigint NOT NULL,
    "type" "public"."resource_type" NOT NULL,
    "title" "text" NOT NULL,
    "author" "text",
    "field_id" smallint,
    "publication_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "year" smallint,
    "doi" "text",
    CONSTRAINT "resources_check" CHECK ((("type" = 'paper'::"public"."resource_type") OR ("field_id" IS NULL))),
    CONSTRAINT "resources_doi_relaxed" CHECK ((("doi" IS NULL) OR ((("char_length"("doi") >= 3) AND ("char_length"("doi") <= 200)) AND ("doi" !~ '\s'::"text")))),
    CONSTRAINT "resources_year_check" CHECK ((("year" IS NULL) OR (("year" >= 1800) AND ("year" <= 2200))))
);


ALTER TABLE "public"."resources" OWNER TO "postgres";


ALTER TABLE "public"."resources" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."resources_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."schema_migrations" (
    "filename" "text" NOT NULL,
    "applied_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."schema_migrations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."storage_cleanup_queue" (
    "storage_key" "text" NOT NULL,
    "file_id" bigint,
    "intent_id" "uuid",
    "queued_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_attempt_at" timestamp with time zone,
    "claimed_until" timestamp with time zone,
    "claim_token" "uuid",
    "completed_at" timestamp with time zone,
    "attempts" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "storage_cleanup_queue_attempts_check" CHECK (("attempts" >= 0)),
    CONSTRAINT "storage_cleanup_queue_check" CHECK ((("file_id" IS NULL) OR ("intent_id" IS NULL)))
);


ALTER TABLE "public"."storage_cleanup_queue" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."storage_upload_intents" (
    "id" "uuid" NOT NULL,
    "owner_id" "uuid" NOT NULL,
    "storage_key" "text" NOT NULL,
    "original_name" "text" NOT NULL,
    "mime_type" "text" NOT NULL,
    "expected_size_bytes" bigint NOT NULL,
    "reserved_bytes" bigint NOT NULL,
    "status" "text" NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "file_id" bigint,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "finalized_at" timestamp with time zone,
    "staging_cleanup_at" timestamp with time zone,
    "cleanup_queued_at" timestamp with time zone,
    CONSTRAINT "storage_upload_intents_check" CHECK ((("reserved_bytes" >= "expected_size_bytes") AND ("reserved_bytes" <= 50000000))),
    CONSTRAINT "storage_upload_intents_expected_size_bytes_check" CHECK ((("expected_size_bytes" > 0) AND ("expected_size_bytes" <= 50000000))),
    CONSTRAINT "storage_upload_intents_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'verifying'::"text", 'cancelled'::"text", 'finalized'::"text"])))
);


ALTER TABLE "public"."storage_upload_intents" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."storage_usage_reconciliation" (
    "id" boolean DEFAULT true NOT NULL,
    "untracked_bytes" bigint DEFAULT 0 NOT NULL,
    "untracked_by_owner" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "reconciled_at" timestamp with time zone,
    CONSTRAINT "storage_usage_reconciliation_id_check" CHECK ("id"),
    CONSTRAINT "storage_usage_reconciliation_untracked_bytes_check" CHECK (("untracked_bytes" >= 0))
);


ALTER TABLE "public"."storage_usage_reconciliation" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."todo_tasks" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "task_text" "text" NOT NULL,
    "task_date" "date" NOT NULL,
    "is_done" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "todo_tasks_task_text_check" CHECK (("btrim"("task_text") <> ''::"text"))
);


ALTER TABLE "public"."todo_tasks" OWNER TO "postgres";


ALTER TABLE "public"."todo_tasks" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."todo_tasks_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."user_activity_days" (
    "user_id" "uuid" NOT NULL,
    "activity_date" "date" NOT NULL
);


ALTER TABLE "public"."user_activity_days" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_courses" (
    "user_id" "uuid" NOT NULL,
    "course_id" bigint NOT NULL,
    "added_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."user_courses" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_profiles" (
    "user_id" "uuid" NOT NULL,
    "bio" "text",
    "avatar_file_id" bigint,
    "status_text" "text" DEFAULT 'Open For Research'::"text" NOT NULL,
    "resource_sharing_enabled" boolean DEFAULT false NOT NULL,
    "theme" "public"."theme_pref" DEFAULT 'light'::"public"."theme_pref" NOT NULL,
    "timezone" "text" DEFAULT 'Asia/Dhaka'::"text" NOT NULL,
    "membership_points" integer DEFAULT 0 NOT NULL,
    "tier_id" smallint DEFAULT 1 NOT NULL,
    "streak_current" integer DEFAULT 0 NOT NULL,
    "streak_best" integer DEFAULT 0 NOT NULL,
    "full_name" "text",
    "rank_reset_at" timestamp with time zone,
    CONSTRAINT "user_profiles_bio_check" CHECK ((("bio" IS NULL) OR ("array_length"("regexp_split_to_array"("btrim"("bio"), '\s+'::"text"), 1) <= 60))),
    CONSTRAINT "user_profiles_full_name_check" CHECK ((("full_name" IS NULL) OR (("char_length"("btrim"("full_name")) >= 1) AND ("char_length"("btrim"("full_name")) <= 100)))),
    CONSTRAINT "user_profiles_membership_points_check" CHECK (("membership_points" >= 0)),
    CONSTRAINT "user_profiles_streak_best_check" CHECK (("streak_best" >= 0)),
    CONSTRAINT "user_profiles_streak_current_check" CHECK (("streak_current" >= 0))
);


ALTER TABLE "public"."user_profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_resources" (
    "user_id" "uuid" NOT NULL,
    "resource_id" bigint NOT NULL,
    "file_id" bigint,
    "source_request_id" bigint,
    "added_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "reading_status" "public"."reading_status" DEFAULT 'to_read'::"public"."reading_status" NOT NULL,
    "notes" "text",
    "tags" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "is_favorite" boolean DEFAULT false NOT NULL,
    "folder_id" bigint,
    "file_url" "text",
    CONSTRAINT "user_resources_file_url_check" CHECK ((("file_url" IS NULL) OR (("char_length"("file_url") <= 2048) AND ("file_url" ~* '^https://[^[:space:]]+$'::"text") AND ("file_id" IS NULL)))),
    CONSTRAINT "user_resources_notes_check" CHECK ((("notes" IS NULL) OR ("char_length"("notes") <= 4000)))
);


ALTER TABLE "public"."user_resources" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_sanctions" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "admin_id" "uuid" NOT NULL,
    "report_id" bigint,
    "type" "public"."sanction_type" NOT NULL,
    "reason" "text",
    "starts_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "ends_at" timestamp with time zone
);


ALTER TABLE "public"."user_sanctions" OWNER TO "postgres";


ALTER TABLE "public"."user_sanctions" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."user_sanctions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."users" (
    "id" "uuid" NOT NULL,
    "username" "public"."citext" NOT NULL,
    "email" "public"."citext" NOT NULL,
    "role" "public"."user_role" DEFAULT 'student'::"public"."user_role" NOT NULL,
    "status" "public"."account_status" DEFAULT 'active'::"public"."account_status" NOT NULL,
    "is_verified" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "full_name" "text" DEFAULT ''::"text" NOT NULL
);


ALTER TABLE "public"."users" OWNER TO "postgres";


CREATE OR REPLACE VIEW "public"."v_connections" WITH ("security_invoker"='true') AS
 SELECT "resource_requests"."requester_id" AS "user_id",
    "resource_requests"."owner_id" AS "peer_id"
   FROM "public"."resource_requests"
  WHERE ("resource_requests"."status" = ANY (ARRAY['accepted'::"public"."request_status", 'sent'::"public"."request_status", 'fulfilled'::"public"."request_status"]))
UNION
 SELECT "resource_requests"."owner_id" AS "user_id",
    "resource_requests"."requester_id" AS "peer_id"
   FROM "public"."resource_requests"
  WHERE ("resource_requests"."status" = ANY (ARRAY['accepted'::"public"."request_status", 'sent'::"public"."request_status", 'fulfilled'::"public"."request_status"]));


ALTER VIEW "public"."v_connections" OWNER TO "postgres";


CREATE OR REPLACE VIEW "public"."v_orphan_files" WITH ("security_invoker"='true') AS
 SELECT "id",
    "owner_id",
    "original_name",
    "storage_key",
    "mime_type",
    "size_bytes",
    "sha256",
    "status",
    "created_at",
    "deleted_at"
   FROM "public"."files" "f"
  WHERE (("deleted_at" IS NULL) AND (NOT (EXISTS ( SELECT 1
           FROM "public"."messages" "m"
          WHERE ("m"."file_id" = "f"."id")))) AND (NOT (EXISTS ( SELECT 1
           FROM "public"."notes" "n"
          WHERE ("n"."file_id" = "f"."id")))) AND (NOT (EXISTS ( SELECT 1
           FROM "public"."questions" "q"
          WHERE ("q"."attachment_file_id" = "f"."id")))) AND (NOT (EXISTS ( SELECT 1
           FROM "public"."user_resources" "ur"
          WHERE ("ur"."file_id" = "f"."id")))) AND (NOT (EXISTS ( SELECT 1
           FROM "public"."user_profiles" "p"
          WHERE ("p"."avatar_file_id" = "f"."id")))) AND (NOT (EXISTS ( SELECT 1
           FROM "public"."note_inline_image_refs" "nr"
          WHERE ("nr"."file_id" = "f"."id")))));


ALTER VIEW "public"."v_orphan_files" OWNER TO "postgres";


CREATE OR REPLACE VIEW "public"."v_sharers" WITH ("security_invoker"='true') AS
 SELECT "ur"."resource_id",
    "ur"."user_id" AS "owner_id",
    "u"."username",
    "t"."name" AS "tier"
   FROM ((("public"."user_resources" "ur"
     JOIN "public"."users" "u" ON ((("u"."id" = "ur"."user_id") AND ("u"."status" = 'active'::"public"."account_status"))))
     JOIN "public"."user_profiles" "p" ON ((("p"."user_id" = "u"."id") AND "p"."resource_sharing_enabled")))
     JOIN "public"."membership_tiers" "t" ON (("t"."id" = "p"."tier_id")));


ALTER VIEW "public"."v_sharers" OWNER TO "postgres";


ALTER TABLE ONLY "public"."ai_conversations"
    ADD CONSTRAINT "ai_conversations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_messages"
    ADD CONSTRAINT "ai_messages_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_preferences"
    ADD CONSTRAINT "ai_preferences_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."ai_request_idempotency"
    ADD CONSTRAINT "ai_request_idempotency_pkey" PRIMARY KEY ("user_id", "request_id");



ALTER TABLE ONLY "public"."ai_requests"
    ADD CONSTRAINT "ai_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_spend_daily"
    ADD CONSTRAINT "ai_spend_daily_pkey" PRIMARY KEY ("usage_date");



ALTER TABLE ONLY "public"."ai_usage_daily"
    ADD CONSTRAINT "ai_usage_daily_pkey" PRIMARY KEY ("user_id", "usage_date");



ALTER TABLE ONLY "public"."answers"
    ADD CONSTRAINT "answers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."auth_signup_notification_limits"
    ADD CONSTRAINT "auth_signup_notification_limits_pkey" PRIMARY KEY ("email_hash");



ALTER TABLE ONLY "public"."auth_verification_attempts"
    ADD CONSTRAINT "auth_verification_attempts_pkey" PRIMARY KEY ("email_hash");



ALTER TABLE ONLY "public"."blocks"
    ADD CONSTRAINT "blocks_pkey" PRIMARY KEY ("blocker_id", "blocked_id");



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_user_low_id_user_high_id_key" UNIQUE ("user_low_id", "user_high_id");



ALTER TABLE ONLY "public"."course_topics"
    ADD CONSTRAINT "course_topics_course_id_name_key" UNIQUE ("course_id", "name");



ALTER TABLE ONLY "public"."course_topics"
    ADD CONSTRAINT "course_topics_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."courses"
    ADD CONSTRAINT "courses_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."courses"
    ADD CONSTRAINT "courses_slug_key" UNIQUE ("slug");



ALTER TABLE ONLY "public"."creators"
    ADD CONSTRAINT "creators_name_key" UNIQUE ("name");



ALTER TABLE ONLY "public"."creators"
    ADD CONSTRAINT "creators_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_storage_key_key" UNIQUE ("storage_key");



ALTER TABLE ONLY "public"."library_folders"
    ADD CONSTRAINT "library_folders_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."membership_events"
    ADD CONSTRAINT "membership_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."membership_events"
    ADD CONSTRAINT "membership_events_request_id_key" UNIQUE ("request_id");



ALTER TABLE ONLY "public"."membership_tiers"
    ADD CONSTRAINT "membership_tiers_name_key" UNIQUE ("name");



ALTER TABLE ONLY "public"."membership_tiers"
    ADD CONSTRAINT "membership_tiers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."note_collections"
    ADD CONSTRAINT "note_collections_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."note_collections"
    ADD CONSTRAINT "note_collections_user_id_course_code_key" UNIQUE ("user_id", "course_code");



ALTER TABLE ONLY "public"."note_inline_image_refs"
    ADD CONSTRAINT "note_inline_image_refs_pkey" PRIMARY KEY ("note_id", "file_id");



ALTER TABLE ONLY "public"."notes"
    ADD CONSTRAINT "notes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."playlists"
    ADD CONSTRAINT "playlists_course_id_url_key" UNIQUE ("course_id", "url");



ALTER TABLE ONLY "public"."playlists"
    ADD CONSTRAINT "playlists_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."rate_limit_hits"
    ADD CONSTRAINT "rate_limit_hits_pkey" PRIMARY KEY ("key", "window_start");



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."research_fields"
    ADD CONSTRAINT "research_fields_name_key" UNIQUE ("name");



ALTER TABLE ONLY "public"."research_fields"
    ADD CONSTRAINT "research_fields_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."resource_requests"
    ADD CONSTRAINT "resource_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."resources"
    ADD CONSTRAINT "resources_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."schema_migrations"
    ADD CONSTRAINT "schema_migrations_pkey" PRIMARY KEY ("filename");



ALTER TABLE ONLY "public"."storage_cleanup_queue"
    ADD CONSTRAINT "storage_cleanup_queue_pkey" PRIMARY KEY ("storage_key");



ALTER TABLE ONLY "public"."storage_upload_intents"
    ADD CONSTRAINT "storage_upload_intents_file_id_key" UNIQUE ("file_id");



ALTER TABLE ONLY "public"."storage_upload_intents"
    ADD CONSTRAINT "storage_upload_intents_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."storage_upload_intents"
    ADD CONSTRAINT "storage_upload_intents_storage_key_key" UNIQUE ("storage_key");



ALTER TABLE ONLY "public"."storage_usage_reconciliation"
    ADD CONSTRAINT "storage_usage_reconciliation_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."todo_tasks"
    ADD CONSTRAINT "todo_tasks_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_activity_days"
    ADD CONSTRAINT "user_activity_days_pkey" PRIMARY KEY ("user_id", "activity_date");



ALTER TABLE ONLY "public"."user_courses"
    ADD CONSTRAINT "user_courses_pkey" PRIMARY KEY ("user_id", "course_id");



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."user_resources"
    ADD CONSTRAINT "user_resources_pkey" PRIMARY KEY ("user_id", "resource_id");



ALTER TABLE ONLY "public"."user_sanctions"
    ADD CONSTRAINT "user_sanctions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_email_key" UNIQUE ("email");



ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_username_key" UNIQUE ("username");



CREATE INDEX "ix_ai_conversations_owner_updated" ON "public"."ai_conversations" USING "btree" ("user_id", "updated_at" DESC);



CREATE INDEX "ix_ai_conversations_user" ON "public"."ai_conversations" USING "btree" ("user_id");



CREATE INDEX "ix_ai_messages_conv" ON "public"."ai_messages" USING "btree" ("conversation_id", "created_at");



CREATE INDEX "ix_ai_request_idempotency_expiry" ON "public"."ai_request_idempotency" USING "btree" ("expires_at") WHERE ("expires_at" IS NOT NULL);



CREATE INDEX "ix_ai_requests_stale" ON "public"."ai_requests" USING "btree" ("created_at") WHERE ("state" = 'reserved'::"text");



CREATE INDEX "ix_answers_author" ON "public"."answers" USING "btree" ("author_id");



CREATE INDEX "ix_answers_question" ON "public"."answers" USING "btree" ("question_id", "created_at");



CREATE INDEX "ix_audit_admin" ON "public"."audit_logs" USING "btree" ("admin_id");



CREATE INDEX "ix_audit_time" ON "public"."audit_logs" USING "btree" ("created_at" DESC);



CREATE INDEX "ix_blocks_blocked" ON "public"."blocks" USING "btree" ("blocked_id");



CREATE INDEX "ix_conv_high" ON "public"."conversations" USING "btree" ("user_high_id", "last_message_at" DESC);



CREATE INDEX "ix_conv_initiator" ON "public"."conversations" USING "btree" ("initiated_by", "status", "created_at");



CREATE INDEX "ix_conv_low" ON "public"."conversations" USING "btree" ("user_low_id", "last_message_at" DESC);



CREATE INDEX "ix_conv_status_high" ON "public"."conversations" USING "btree" ("user_high_id", "status");



CREATE INDEX "ix_conv_status_low" ON "public"."conversations" USING "btree" ("user_low_id", "status");



CREATE INDEX "ix_courses_popular" ON "public"."courses" USING "btree" ("popular_rank") WHERE "is_popular";



CREATE INDEX "ix_courses_title_trgm" ON "public"."courses" USING "gin" ("title" "public"."gin_trgm_ops");



CREATE INDEX "ix_files_owner" ON "public"."files" USING "btree" ("owner_id");



CREATE INDEX "ix_files_owner_live" ON "public"."files" USING "btree" ("owner_id") WHERE ("deleted_at" IS NULL);



CREATE INDEX "ix_files_sha256" ON "public"."files" USING "btree" ("sha256");



CREATE INDEX "ix_library_folders_owner" ON "public"."library_folders" USING "btree" ("user_id", "kind");



CREATE INDEX "ix_library_folders_parent" ON "public"."library_folders" USING "btree" ("parent_id");



CREATE INDEX "ix_membership_events_request" ON "public"."membership_events" USING "btree" ("request_id");



CREATE INDEX "ix_membership_owner" ON "public"."membership_events" USING "btree" ("owner_id", "created_at" DESC);



CREATE INDEX "ix_messages_conv" ON "public"."messages" USING "btree" ("conversation_id", "created_at" DESC);



CREATE INDEX "ix_messages_sender" ON "public"."messages" USING "btree" ("sender_id");



CREATE INDEX "ix_note_inline_image_refs_file" ON "public"."note_inline_image_refs" USING "btree" ("file_id");



CREATE INDEX "ix_notes_collection" ON "public"."notes" USING "btree" ("collection_id", "lecture_no");



CREATE INDEX "ix_notes_file" ON "public"."notes" USING "btree" ("file_id");



CREATE INDEX "ix_notes_title_trgm" ON "public"."notes" USING "gin" ("title" "public"."gin_trgm_ops");



CREATE INDEX "ix_notif_unread" ON "public"."notifications" USING "btree" ("user_id") WHERE (NOT "is_read");



CREATE INDEX "ix_notif_user" ON "public"."notifications" USING "btree" ("user_id", "created_at" DESC);



CREATE INDEX "ix_notifications_actor" ON "public"."notifications" USING "btree" ("actor_id");



CREATE INDEX "ix_notifications_answer" ON "public"."notifications" USING "btree" ("answer_id");



CREATE INDEX "ix_notifications_message" ON "public"."notifications" USING "btree" ("message_id");



CREATE INDEX "ix_notifications_question" ON "public"."notifications" USING "btree" ("question_id");



CREATE INDEX "ix_notifications_request" ON "public"."notifications" USING "btree" ("request_id");



CREATE INDEX "ix_playlists_course" ON "public"."playlists" USING "btree" ("course_id");



CREATE INDEX "ix_playlists_title_trgm" ON "public"."playlists" USING "gin" ("title" "public"."gin_trgm_ops");



CREATE INDEX "ix_profiles_avatar" ON "public"."user_profiles" USING "btree" ("avatar_file_id");



CREATE INDEX "ix_questions_attachment" ON "public"."questions" USING "btree" ("attachment_file_id");



CREATE INDEX "ix_questions_author" ON "public"."questions" USING "btree" ("author_id");



CREATE INDEX "ix_questions_fts" ON "public"."questions" USING "gin" ("search_vector");



CREATE INDEX "ix_questions_playlist" ON "public"."questions" USING "btree" ("playlist_id", "created_at" DESC) WHERE (NOT "is_removed");



CREATE INDEX "ix_reports_handled_by" ON "public"."reports" USING "btree" ("handled_by");



CREATE INDEX "ix_reports_queue" ON "public"."reports" USING "btree" ("created_at") WHERE ("status" = 'open'::"public"."report_status");



CREATE INDEX "ix_reports_reporter" ON "public"."reports" USING "btree" ("reporter_id");



CREATE INDEX "ix_req_owner" ON "public"."resource_requests" USING "btree" ("owner_id", "status", "created_at" DESC);



CREATE INDEX "ix_req_requester" ON "public"."resource_requests" USING "btree" ("requester_id", "status", "created_at" DESC);



CREATE INDEX "ix_resource_requests_message" ON "public"."resource_requests" USING "btree" ("delivered_message_id");



CREATE INDEX "ix_resource_requests_resource" ON "public"."resource_requests" USING "btree" ("resource_id");



CREATE INDEX "ix_resources_author_trgm" ON "public"."resources" USING "gin" ("author" "public"."gin_trgm_ops");



CREATE INDEX "ix_resources_doi" ON "public"."resources" USING "btree" ("lower"("doi")) WHERE ("doi" IS NOT NULL);



CREATE INDEX "ix_resources_field" ON "public"."resources" USING "btree" ("field_id");



CREATE INDEX "ix_resources_title_trgm" ON "public"."resources" USING "gin" ("title" "public"."gin_trgm_ops");



CREATE INDEX "ix_sanctions_admin" ON "public"."user_sanctions" USING "btree" ("admin_id");



CREATE INDEX "ix_sanctions_report" ON "public"."user_sanctions" USING "btree" ("report_id");



CREATE INDEX "ix_sanctions_user" ON "public"."user_sanctions" USING "btree" ("user_id");



CREATE INDEX "ix_storage_cleanup_queue_order" ON "public"."storage_cleanup_queue" USING "btree" (COALESCE("last_attempt_at", "queued_at"), "storage_key") WHERE ("completed_at" IS NULL);



CREATE INDEX "ix_storage_upload_intents_finalized_cleanup" ON "public"."storage_upload_intents" USING "btree" ("updated_at", "id") WHERE (("status" = 'finalized'::"text") AND ("staging_cleanup_at" IS NULL));



CREATE INDEX "ix_storage_upload_intents_owner_active" ON "public"."storage_upload_intents" USING "btree" ("owner_id", "expires_at") WHERE ("status" = ANY (ARRAY['pending'::"text", 'verifying'::"text", 'cancelled'::"text"]));



CREATE INDEX "ix_todo_user_day" ON "public"."todo_tasks" USING "btree" ("user_id", "task_date");



CREATE INDEX "ix_user_resources_file" ON "public"."user_resources" USING "btree" ("file_id");



CREATE INDEX "ix_user_resources_folder" ON "public"."user_resources" USING "btree" ("folder_id");



CREATE INDEX "ix_user_resources_res" ON "public"."user_resources" USING "btree" ("resource_id", "user_id");



CREATE UNIQUE INDEX "ux_library_folders_name" ON "public"."library_folders" USING "btree" ("user_id", "kind", COALESCE("parent_id", (0)::bigint), "lower"("name"));



CREATE UNIQUE INDEX "ux_request_open" ON "public"."resource_requests" USING "btree" ("requester_id", "owner_id", "resource_id") WHERE ("status" = ANY (ARRAY['pending'::"public"."request_status", 'accepted'::"public"."request_status", 'sent'::"public"."request_status"]));



CREATE UNIQUE INDEX "ux_resources_identity" ON "public"."resources" USING "btree" ("type", "lower"("title"), "lower"(COALESCE("author", ''::"text")));



CREATE OR REPLACE TRIGGER "answers_count" AFTER INSERT OR DELETE OR UPDATE ON "public"."answers" FOR EACH ROW EXECUTE FUNCTION "public"."trg_answer_count"();



CREATE OR REPLACE TRIGGER "answers_set_updated_at" BEFORE UPDATE ON "public"."answers" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "files_storage_cleanup_reference_guard" BEFORE INSERT OR UPDATE OF "storage_key" ON "public"."files" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_file_storage_cleanup_reference"();



CREATE OR REPLACE TRIGGER "membership_apply" AFTER INSERT ON "public"."membership_events" FOR EACH ROW EXECUTE FUNCTION "public"."trg_apply_membership"();



CREATE OR REPLACE TRIGGER "messages_sender_participant" BEFORE INSERT OR UPDATE ON "public"."messages" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_conversation_sender"();



CREATE OR REPLACE TRIGGER "notes_set_updated_at" BEFORE UPDATE ON "public"."notes" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "questions_set_updated_at" BEFORE UPDATE ON "public"."questions" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "users_set_updated_at" BEFORE UPDATE ON "public"."users" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



ALTER TABLE ONLY "public"."ai_conversations"
    ADD CONSTRAINT "ai_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_messages"
    ADD CONSTRAINT "ai_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_conversations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_preferences"
    ADD CONSTRAINT "ai_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_request_idempotency"
    ADD CONSTRAINT "ai_request_idempotency_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_conversations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_request_idempotency"
    ADD CONSTRAINT "ai_request_idempotency_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_requests"
    ADD CONSTRAINT "ai_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_usage_daily"
    ADD CONSTRAINT "ai_usage_daily_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."answers"
    ADD CONSTRAINT "answers_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."answers"
    ADD CONSTRAINT "answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "public"."questions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."blocks"
    ADD CONSTRAINT "blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."blocks"
    ADD CONSTRAINT "blocks_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_initiated_by_fkey" FOREIGN KEY ("initiated_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_user_high_id_fkey" FOREIGN KEY ("user_high_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_user_low_id_fkey" FOREIGN KEY ("user_low_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."course_topics"
    ADD CONSTRAINT "course_topics_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."courses"
    ADD CONSTRAINT "courses_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."files"
    ADD CONSTRAINT "files_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "fk_profile_avatar" FOREIGN KEY ("avatar_file_id") REFERENCES "public"."files"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_resources"
    ADD CONSTRAINT "fk_user_resources_request" FOREIGN KEY ("source_request_id") REFERENCES "public"."resource_requests"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."library_folders"
    ADD CONSTRAINT "library_folders_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."library_folders"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."library_folders"
    ADD CONSTRAINT "library_folders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."membership_events"
    ADD CONSTRAINT "membership_events_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."membership_events"
    ADD CONSTRAINT "membership_events_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."resource_requests"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."note_collections"
    ADD CONSTRAINT "note_collections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."note_inline_image_refs"
    ADD CONSTRAINT "note_inline_image_refs_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."note_inline_image_refs"
    ADD CONSTRAINT "note_inline_image_refs_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notes"
    ADD CONSTRAINT "notes_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "public"."note_collections"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notes"
    ADD CONSTRAINT "notes_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_answer_id_fkey" FOREIGN KEY ("answer_id") REFERENCES "public"."answers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "public"."questions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."resource_requests"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."playlists"
    ADD CONSTRAINT "playlists_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."playlists"
    ADD CONSTRAINT "playlists_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "public"."creators"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_attachment_file_id_fkey" FOREIGN KEY ("attachment_file_id") REFERENCES "public"."files"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_playlist_id_fkey" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_answer_id_fkey" FOREIGN KEY ("answer_id") REFERENCES "public"."answers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_handled_by_fkey" FOREIGN KEY ("handled_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "public"."questions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_reported_user_id_fkey" FOREIGN KEY ("reported_user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."resource_requests"
    ADD CONSTRAINT "resource_requests_delivered_message_id_fkey" FOREIGN KEY ("delivered_message_id") REFERENCES "public"."messages"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."resource_requests"
    ADD CONSTRAINT "resource_requests_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."resource_requests"
    ADD CONSTRAINT "resource_requests_requester_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."resource_requests"
    ADD CONSTRAINT "resource_requests_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."resources"
    ADD CONSTRAINT "resources_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "public"."research_fields"("id");



ALTER TABLE ONLY "public"."storage_upload_intents"
    ADD CONSTRAINT "storage_upload_intents_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."storage_upload_intents"
    ADD CONSTRAINT "storage_upload_intents_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."todo_tasks"
    ADD CONSTRAINT "todo_tasks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_activity_days"
    ADD CONSTRAINT "user_activity_days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_courses"
    ADD CONSTRAINT "user_courses_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_courses"
    ADD CONSTRAINT "user_courses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "public"."membership_tiers"("id");



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_resources"
    ADD CONSTRAINT "user_resources_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_resources"
    ADD CONSTRAINT "user_resources_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "public"."library_folders"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_resources"
    ADD CONSTRAINT "user_resources_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_resources"
    ADD CONSTRAINT "user_resources_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_sanctions"
    ADD CONSTRAINT "user_sanctions_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."user_sanctions"
    ADD CONSTRAINT "user_sanctions_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_sanctions"
    ADD CONSTRAINT "user_sanctions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE "public"."ai_conversations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_preferences" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_request_idempotency" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_spend_daily" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_usage_daily" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."answers" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."audit_logs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."auth_signup_notification_limits" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."auth_verification_attempts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."blocks" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."conversations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."course_topics" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."courses" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."creators" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."files" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."library_folders" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."membership_events" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."membership_tiers" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."note_collections" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."note_inline_image_refs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."notes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."notifications" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."playlists" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."questions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."rate_limit_hits" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."reports" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."research_fields" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."resource_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."resources" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."schema_migrations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."storage_cleanup_queue" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."storage_upload_intents" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."storage_usage_reconciliation" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."todo_tasks" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_activity_days" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_courses" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_profiles" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_resources" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_sanctions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;


GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "public"."can_write_studypath_upload_intent"("target_bucket" "text", "target_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."can_write_studypath_upload_intent"("target_bucket" "text", "target_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."can_write_studypath_upload_intent"("target_bucket" "text", "target_name" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."enforce_conversation_sender"() TO "anon";
GRANT ALL ON FUNCTION "public"."enforce_conversation_sender"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."enforce_conversation_sender"() TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_new_auth_user"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_new_auth_user"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_new_auth_user"() TO "service_role";



GRANT ALL ON FUNCTION "public"."prevent_file_storage_cleanup_reference"() TO "anon";
GRANT ALL ON FUNCTION "public"."prevent_file_storage_cleanup_reference"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."prevent_file_storage_cleanup_reference"() TO "service_role";



GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."trg_answer_count"() TO "anon";
GRANT ALL ON FUNCTION "public"."trg_answer_count"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."trg_answer_count"() TO "service_role";



GRANT ALL ON FUNCTION "public"."trg_apply_membership"() TO "anon";
GRANT ALL ON FUNCTION "public"."trg_apply_membership"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."trg_apply_membership"() TO "service_role";



GRANT ALL ON TABLE "public"."ai_conversations" TO "anon";
GRANT ALL ON TABLE "public"."ai_conversations" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_conversations" TO "service_role";



GRANT ALL ON SEQUENCE "public"."ai_conversations_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."ai_conversations_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."ai_conversations_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."ai_messages" TO "anon";
GRANT ALL ON TABLE "public"."ai_messages" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_messages" TO "service_role";



GRANT ALL ON SEQUENCE "public"."ai_messages_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."ai_messages_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."ai_messages_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."ai_preferences" TO "anon";
GRANT ALL ON TABLE "public"."ai_preferences" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_preferences" TO "service_role";



GRANT ALL ON TABLE "public"."ai_request_idempotency" TO "anon";
GRANT ALL ON TABLE "public"."ai_request_idempotency" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_request_idempotency" TO "service_role";



GRANT ALL ON TABLE "public"."ai_requests" TO "anon";
GRANT ALL ON TABLE "public"."ai_requests" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_requests" TO "service_role";



GRANT ALL ON SEQUENCE "public"."ai_requests_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."ai_requests_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."ai_requests_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."ai_spend_daily" TO "anon";
GRANT ALL ON TABLE "public"."ai_spend_daily" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_spend_daily" TO "service_role";



GRANT ALL ON TABLE "public"."ai_usage_daily" TO "anon";
GRANT ALL ON TABLE "public"."ai_usage_daily" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_usage_daily" TO "service_role";



GRANT ALL ON TABLE "public"."answers" TO "anon";
GRANT ALL ON TABLE "public"."answers" TO "authenticated";
GRANT ALL ON TABLE "public"."answers" TO "service_role";



GRANT ALL ON SEQUENCE "public"."answers_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."answers_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."answers_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."audit_logs" TO "anon";
GRANT ALL ON TABLE "public"."audit_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."audit_logs" TO "service_role";



GRANT ALL ON SEQUENCE "public"."audit_logs_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."audit_logs_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."audit_logs_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."auth_signup_notification_limits" TO "service_role";



GRANT ALL ON TABLE "public"."auth_verification_attempts" TO "service_role";



GRANT ALL ON TABLE "public"."blocks" TO "anon";
GRANT ALL ON TABLE "public"."blocks" TO "authenticated";
GRANT ALL ON TABLE "public"."blocks" TO "service_role";



GRANT ALL ON TABLE "public"."conversations" TO "anon";
GRANT ALL ON TABLE "public"."conversations" TO "authenticated";
GRANT ALL ON TABLE "public"."conversations" TO "service_role";



GRANT ALL ON SEQUENCE "public"."conversations_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."conversations_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."conversations_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."course_topics" TO "anon";
GRANT ALL ON TABLE "public"."course_topics" TO "authenticated";
GRANT ALL ON TABLE "public"."course_topics" TO "service_role";



GRANT ALL ON SEQUENCE "public"."course_topics_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."course_topics_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."course_topics_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."courses" TO "anon";
GRANT ALL ON TABLE "public"."courses" TO "authenticated";
GRANT ALL ON TABLE "public"."courses" TO "service_role";



GRANT ALL ON SEQUENCE "public"."courses_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."courses_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."courses_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."creators" TO "anon";
GRANT ALL ON TABLE "public"."creators" TO "authenticated";
GRANT ALL ON TABLE "public"."creators" TO "service_role";



GRANT ALL ON SEQUENCE "public"."creators_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."creators_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."creators_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."files" TO "anon";
GRANT ALL ON TABLE "public"."files" TO "authenticated";
GRANT ALL ON TABLE "public"."files" TO "service_role";



GRANT ALL ON SEQUENCE "public"."files_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."files_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."files_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."library_folders" TO "anon";
GRANT ALL ON TABLE "public"."library_folders" TO "authenticated";
GRANT ALL ON TABLE "public"."library_folders" TO "service_role";



GRANT ALL ON SEQUENCE "public"."library_folders_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."library_folders_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."library_folders_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."membership_events" TO "anon";
GRANT ALL ON TABLE "public"."membership_events" TO "authenticated";
GRANT ALL ON TABLE "public"."membership_events" TO "service_role";



GRANT ALL ON SEQUENCE "public"."membership_events_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."membership_events_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."membership_events_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."membership_tiers" TO "anon";
GRANT ALL ON TABLE "public"."membership_tiers" TO "authenticated";
GRANT ALL ON TABLE "public"."membership_tiers" TO "service_role";



GRANT ALL ON TABLE "public"."messages" TO "anon";
GRANT ALL ON TABLE "public"."messages" TO "authenticated";
GRANT ALL ON TABLE "public"."messages" TO "service_role";



GRANT ALL ON SEQUENCE "public"."messages_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."messages_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."messages_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."note_collections" TO "anon";
GRANT ALL ON TABLE "public"."note_collections" TO "authenticated";
GRANT ALL ON TABLE "public"."note_collections" TO "service_role";



GRANT ALL ON SEQUENCE "public"."note_collections_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."note_collections_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."note_collections_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."note_inline_image_refs" TO "service_role";



GRANT ALL ON TABLE "public"."notes" TO "anon";
GRANT ALL ON TABLE "public"."notes" TO "authenticated";
GRANT ALL ON TABLE "public"."notes" TO "service_role";



GRANT ALL ON SEQUENCE "public"."notes_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."notes_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."notes_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."notifications" TO "anon";
GRANT ALL ON TABLE "public"."notifications" TO "authenticated";
GRANT ALL ON TABLE "public"."notifications" TO "service_role";



GRANT ALL ON SEQUENCE "public"."notifications_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."notifications_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."notifications_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."playlists" TO "anon";
GRANT ALL ON TABLE "public"."playlists" TO "authenticated";
GRANT ALL ON TABLE "public"."playlists" TO "service_role";



GRANT ALL ON SEQUENCE "public"."playlists_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."playlists_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."playlists_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."questions" TO "anon";
GRANT ALL ON TABLE "public"."questions" TO "authenticated";
GRANT ALL ON TABLE "public"."questions" TO "service_role";



GRANT ALL ON SEQUENCE "public"."questions_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."questions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."questions_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."rate_limit_hits" TO "anon";
GRANT ALL ON TABLE "public"."rate_limit_hits" TO "authenticated";
GRANT ALL ON TABLE "public"."rate_limit_hits" TO "service_role";



GRANT ALL ON TABLE "public"."reports" TO "anon";
GRANT ALL ON TABLE "public"."reports" TO "authenticated";
GRANT ALL ON TABLE "public"."reports" TO "service_role";



GRANT ALL ON SEQUENCE "public"."reports_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."reports_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."reports_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."research_fields" TO "anon";
GRANT ALL ON TABLE "public"."research_fields" TO "authenticated";
GRANT ALL ON TABLE "public"."research_fields" TO "service_role";



GRANT ALL ON SEQUENCE "public"."research_fields_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."research_fields_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."research_fields_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."resource_requests" TO "anon";
GRANT ALL ON TABLE "public"."resource_requests" TO "authenticated";
GRANT ALL ON TABLE "public"."resource_requests" TO "service_role";



GRANT ALL ON SEQUENCE "public"."resource_requests_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."resource_requests_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."resource_requests_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."resources" TO "anon";
GRANT ALL ON TABLE "public"."resources" TO "authenticated";
GRANT ALL ON TABLE "public"."resources" TO "service_role";



GRANT ALL ON SEQUENCE "public"."resources_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."resources_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."resources_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."schema_migrations" TO "anon";
GRANT ALL ON TABLE "public"."schema_migrations" TO "authenticated";
GRANT ALL ON TABLE "public"."schema_migrations" TO "service_role";



GRANT ALL ON TABLE "public"."storage_cleanup_queue" TO "service_role";



GRANT ALL ON TABLE "public"."storage_upload_intents" TO "service_role";



GRANT ALL ON TABLE "public"."storage_usage_reconciliation" TO "service_role";



GRANT ALL ON TABLE "public"."todo_tasks" TO "anon";
GRANT ALL ON TABLE "public"."todo_tasks" TO "authenticated";
GRANT ALL ON TABLE "public"."todo_tasks" TO "service_role";



GRANT ALL ON SEQUENCE "public"."todo_tasks_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."todo_tasks_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."todo_tasks_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."user_activity_days" TO "anon";
GRANT ALL ON TABLE "public"."user_activity_days" TO "authenticated";
GRANT ALL ON TABLE "public"."user_activity_days" TO "service_role";



GRANT ALL ON TABLE "public"."user_courses" TO "anon";
GRANT ALL ON TABLE "public"."user_courses" TO "authenticated";
GRANT ALL ON TABLE "public"."user_courses" TO "service_role";



GRANT ALL ON TABLE "public"."user_profiles" TO "anon";
GRANT ALL ON TABLE "public"."user_profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."user_profiles" TO "service_role";



GRANT ALL ON TABLE "public"."user_resources" TO "anon";
GRANT ALL ON TABLE "public"."user_resources" TO "authenticated";
GRANT ALL ON TABLE "public"."user_resources" TO "service_role";



GRANT ALL ON TABLE "public"."user_sanctions" TO "anon";
GRANT ALL ON TABLE "public"."user_sanctions" TO "authenticated";
GRANT ALL ON TABLE "public"."user_sanctions" TO "service_role";



GRANT ALL ON SEQUENCE "public"."user_sanctions_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."user_sanctions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."user_sanctions_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."users" TO "anon";
GRANT ALL ON TABLE "public"."users" TO "authenticated";
GRANT ALL ON TABLE "public"."users" TO "service_role";



GRANT ALL ON TABLE "public"."v_connections" TO "service_role";



GRANT ALL ON TABLE "public"."v_orphan_files" TO "service_role";



GRANT ALL ON TABLE "public"."v_sharers" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";
