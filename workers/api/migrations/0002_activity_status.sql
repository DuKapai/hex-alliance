ALTER TABLE members
ADD COLUMN activity_status TEXT NOT NULL DEFAULT 'active'
CHECK (activity_status IN ('active', 'inactive'));

UPDATE members
SET activity_status = 'inactive'
WHERE lower(COALESCE(status, '')) LIKE '%off%'
   OR lower(COALESCE(status, '')) LIKE '%out qđ%'
   OR lower(COALESCE(status, '')) LIKE '%uot qđ%'
   OR lower(COALESCE(status, '')) LIKE '%out quân đoàn%'
   OR lower(COALESCE(status, '')) LIKE '%uot quân đoàn%'
   OR lower(COALESCE(status, '')) LIKE '%out gr%'
   OR lower(COALESCE(status, '')) LIKE '%uot gr%';
