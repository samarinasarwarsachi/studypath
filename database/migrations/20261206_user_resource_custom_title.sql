ALTER TABLE user_resources ADD COLUMN IF NOT EXISTS custom_title text;
ALTER TABLE user_resources DROP CONSTRAINT IF EXISTS user_resources_custom_title_len;
ALTER TABLE user_resources ADD CONSTRAINT user_resources_custom_title_len CHECK (custom_title IS NULL OR char_length(custom_title) BETWEEN 1 AND 300);