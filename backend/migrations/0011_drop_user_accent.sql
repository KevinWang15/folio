-- 0011: Folio ships a single fixed accent color; drop the per-user accent preference.

ALTER TABLE user_settings DROP COLUMN IF EXISTS accent;
