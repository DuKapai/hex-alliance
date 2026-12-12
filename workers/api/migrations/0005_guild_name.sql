ALTER TABLE members
ADD COLUMN renamed_for_guild INTEGER NOT NULL DEFAULT 0
CHECK (renamed_for_guild IN (0, 1));
