ALTER TABLE members
ADD COLUMN left_guild INTEGER NOT NULL DEFAULT 0
CHECK (left_guild IN (0, 1));

UPDATE members
SET left_guild = 1
WHERE lower(COALESCE(status, '')) LIKE '%out qđ%'
   OR lower(COALESCE(status, '')) LIKE '%uot qđ%'
   OR lower(COALESCE(status, '')) LIKE '%out quân đoàn%'
   OR lower(COALESCE(status, '')) LIKE '%uot quân đoàn%'
   OR lower(COALESCE(status, '')) LIKE '%out gr%'
   OR lower(COALESCE(status, '')) LIKE '%uot gr%';
