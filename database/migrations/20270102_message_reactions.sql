-- Messenger-style emoji reactions on DM messages (one active reaction per user per message).
CREATE TABLE IF NOT EXISTS public.message_reactions (
  message_id BIGINT NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS ix_message_reactions_msg
  ON public.message_reactions(message_id);
