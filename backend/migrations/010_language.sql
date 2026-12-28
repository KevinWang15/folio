-- The original column was never exposed in settings. Its automatic English
-- default is not an explicit choice. Unset accounts inherit the sign-in page.
ALTER TABLE user_settings
  DROP CONSTRAINT user_settings_language_check,
  ALTER COLUMN language DROP DEFAULT,
  ALTER COLUMN language DROP NOT NULL;
UPDATE user_settings SET language = CASE WHEN language = 'zh' THEN 'zh-CN' END;
ALTER TABLE user_settings
  ADD CONSTRAINT user_settings_language_check CHECK (language IN ('system', 'en', 'zh-CN', 'ja'));

ALTER TABLE signup_requests
  ADD COLUMN locale text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'zh-CN', 'ja'));
