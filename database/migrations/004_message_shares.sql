-- StudyPath: shared PDFs / text notes inside Messages. Idempotent: safe to run more than once.
-- share_kind tells the receiver what a shared message is, so the right Save option is shown:
--   'book'  -> PDF that can be saved into Books
--   'note'  -> PDF or text that can be saved into Notes
---   'paper' -> research paper PDF: read-only shared content that can be saved to Research or downloaded
-- Normal messages keep share_kind = NULL.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS share_kind TEXT;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_share_kind_check;
ALTER TABLE messages ADD CONSTRAINT messages_share_kind_check
  CHECK (share_kind IS NULL OR share_kind IN ('book', 'note', 'paper'));