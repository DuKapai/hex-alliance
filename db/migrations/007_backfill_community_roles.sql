UPDATE members
SET community_role = CASE TRIM(role)
    WHEN 'Chủ quân đoàn' THEN 'owner'
    WHEN 'Quyền chủ quân đoàn' THEN 'acting_leader'
    WHEN 'Kì cựu' THEN 'veteran'
    WHEN 'Nhà tài trợ' THEN 'sponsor'
    WHEN 'Thành viên' THEN 'member'
END
WHERE community_role = ''
  AND TRIM(role) IN (
      'Chủ quân đoàn', 'Quyền chủ quân đoàn', 'Kì cựu', 'Nhà tài trợ', 'Thành viên'
  );
