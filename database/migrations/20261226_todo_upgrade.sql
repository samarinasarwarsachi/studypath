-- StudyPath: Flexible To-Do system (personal tasks, scheduled tasks, categories, priorities, reminders & email alerts).

ALTER TYPE public.notif_type ADD VALUE IF NOT EXISTS 'todo_task_reminder';

CREATE TABLE IF NOT EXISTS public.todo_categories (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  color      TEXT NOT NULL DEFAULT '#2f86a3' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_todo_categories_user_name
  ON public.todo_categories (user_id, lower(name));

CREATE INDEX IF NOT EXISTS ix_todo_categories_user
  ON public.todo_categories (user_id);

ALTER TABLE public.todo_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.todo_categories FROM anon, authenticated;

ALTER TABLE public.todo_tasks
  ADD COLUMN IF NOT EXISTS description TEXT CHECK (description IS NULL OR char_length(description) <= 2000),
  ADD COLUMN IF NOT EXISTS category_id BIGINT REFERENCES public.todo_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  ADD COLUMN IF NOT EXISTS daily_reset BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS due_date DATE,
  ADD COLUMN IF NOT EXISTS due_time TIME,
  ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reminder_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS reminder_offset_minutes INT CHECK (reminder_offset_minutes IS NULL OR reminder_offset_minutes BETWEEN 1 AND 10080),
  ADD COLUMN IF NOT EXISTS remind_email BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS remind_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS ix_todo_tasks_user_due
  ON public.todo_tasks (user_id, due_date, is_done);

CREATE INDEX IF NOT EXISTS ix_todo_tasks_category
  ON public.todo_tasks (category_id);

CREATE INDEX IF NOT EXISTS ix_todo_tasks_reminder_pending
  ON public.todo_tasks (remind_at)
  WHERE reminder_enabled AND NOT is_done AND reminder_sent_at IS NULL AND remind_at IS NOT NULL;

DROP TRIGGER IF EXISTS todo_tasks_set_updated_at ON public.todo_tasks;
CREATE TRIGGER todo_tasks_set_updated_at
  BEFORE UPDATE ON public.todo_tasks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();