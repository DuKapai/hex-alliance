ALTER TABLE members
ADD COLUMN community_role TEXT NOT NULL DEFAULT ''
CHECK (community_role IN ('', 'owner', 'acting_leader', 'veteran', 'sponsor', 'member'));

CREATE UNIQUE INDEX idx_members_single_owner ON members(community_role)
WHERE community_role = 'owner';

CREATE TABLE member_game_roles (
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    branch TEXT NOT NULL CHECK (branch IN ('HAL 1', 'HAL 2', 'HAL 3', 'HAL 4', 'HAL 5', 'HAL 6')),
    role TEXT NOT NULL CHECK (role IN ('acting_leader', 'veteran', 'member')),
    PRIMARY KEY (member_id, branch)
);

CREATE INDEX idx_member_game_roles_branch_role ON member_game_roles(branch, role);

CREATE TRIGGER member_game_roles_insert_limit BEFORE INSERT ON member_game_roles
BEGIN
    SELECT RAISE(ABORT, 'GAME_ROLE_MEMBER_OUT')
    WHERE EXISTS (SELECT 1 FROM members WHERE id = NEW.member_id AND left_guild = 1);
    SELECT RAISE(ABORT, 'GAME_ROLE_LIMIT')
    WHERE NEW.role IN ('acting_leader', 'veteran')
      AND (SELECT COUNT(*) FROM member_game_roles
           WHERE branch = NEW.branch AND role = NEW.role AND member_id != NEW.member_id)
          >= CASE NEW.role WHEN 'acting_leader' THEN 1 ELSE 3 END;
END;

CREATE TRIGGER member_game_roles_update_limit BEFORE UPDATE ON member_game_roles
BEGIN
    SELECT RAISE(ABORT, 'GAME_ROLE_MEMBER_OUT')
    WHERE EXISTS (SELECT 1 FROM members WHERE id = NEW.member_id AND left_guild = 1);
    SELECT RAISE(ABORT, 'GAME_ROLE_LIMIT')
    WHERE NEW.role IN ('acting_leader', 'veteran')
      AND (SELECT COUNT(*) FROM member_game_roles
           WHERE branch = NEW.branch AND role = NEW.role AND rowid != OLD.rowid)
          >= CASE NEW.role WHEN 'acting_leader' THEN 1 ELSE 3 END;
END;

CREATE TRIGGER member_leaving_clears_game_roles AFTER UPDATE OF left_guild ON members
WHEN NEW.left_guild = 1
BEGIN
    DELETE FROM member_game_roles WHERE member_id = NEW.id;
END;
