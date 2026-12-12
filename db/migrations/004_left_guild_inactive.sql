UPDATE members
SET activity_status = 'inactive'
WHERE left_guild = 1 AND activity_status != 'inactive';
