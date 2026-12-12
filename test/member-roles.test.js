"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { normalizeCommunityRole, normalizeGameRoles } = require("../scripts/member-roles");

test("game permissions must name distinct current HAL branches, independently of community roles", () => {
    const member = { current_branches: "HAL 1, HAL 2", left_guild: 0 };
    const assignment = { branch: "HAL 2", role: "veteran" };
    assert.deepEqual(normalizeGameRoles([assignment], member), [assignment]);
    assert.equal(normalizeGameRoles(undefined, member), null);
    assert.deepEqual(normalizeGameRoles(undefined, { ...member, left_guild: 1 }), []);
    assert.throws(() => normalizeGameRoles([assignment], { ...member, left_guild: 1 }), /HAL 2/);
    assert.throws(() => normalizeGameRoles([assignment, assignment], member), /một quyền/);
    assert.throws(() => normalizeGameRoles([{ ...assignment, branch: "HAL 3" }], member), /HAL 3/);
    assert.throws(() => normalizeGameRoles([{ ...assignment, role: "owner" }], member), /không hợp lệ/);
    assert.throws(() => normalizeGameRoles("veteran", member), /danh sách/);
    assert.throws(() => normalizeCommunityRole("OWNER"), /không hợp lệ/);
    assert.deepEqual(normalizeGameRoles([{ ...assignment, branch: "HAL 6" }], {
        current_branches: "Toàn bộ các chi nhánh HAL", left_guild: 0
    }), [{ branch: "HAL 6", role: "veteran" }]);
});

test("the global owner needs no branch permissions and cannot occupy game slots", () => {
    const owner = { community_role: "owner", current_branches: "", left_guild: 0 };
    assert.deepEqual(normalizeGameRoles(undefined, owner), []);
    assert.deepEqual(normalizeGameRoles([], owner), []);
    for (const role of ["acting_leader", "veteran", "member"]) {
        assert.throws(() => normalizeGameRoles([{ branch: "HAL 1", role }], {
            ...owner, current_branches: "HAL 1"
        }), /Chủ quân đoàn/);
    }
    assert.throws(() => normalizeGameRoles("veteran", owner), /danh sách/);
});

for (const migrationDirectory of [["db", "migrations"], ["workers", "api", "migrations"]]) {
    test(`${migrationDirectory.join(" ")} enforces global owner and per-HAL game quotas atomically`, () => {
        const db = new Database(":memory:");
        db.pragma("foreign_keys = ON");
        try {
            const directory = path.join(__dirname, "..", ...migrationDirectory);
            const migrations = fs.readdirSync(directory).filter((file) => file.endsWith(".sql")).sort();
            const scopeIndex = migrations.findIndex((file) => file.endsWith("_role_scopes.sql"));
            assert.notEqual(scopeIndex, -1);
            for (const migration of migrations.slice(0, scopeIndex)) db.exec(fs.readFileSync(path.join(directory, migration), "utf8"));
            const legacyId = Number(db.prepare(`
                INSERT INTO members (full_name, role, created_at, updated_at)
                VALUES ('Legacy role', 'Kì cựu', datetime('now'), datetime('now'))
            `).run().lastInsertRowid);
            db.exec(fs.readFileSync(path.join(directory, migrations[scopeIndex]), "utf8"));
            assert.deepEqual(db.prepare("SELECT role, community_role FROM members WHERE id = ?").get(legacyId),
                { role: "Kì cựu", community_role: "" });
            assert.equal(db.prepare("SELECT COUNT(*) AS count FROM member_game_roles").get().count, 0);

            const insertMember = db.prepare(`
                INSERT INTO members (full_name, community_role, current_branches, created_at, updated_at)
                VALUES (?, ?, 'HAL 1, HAL 2', datetime('now'), datetime('now'))
            `);
            const owner = Number(insertMember.run("One owner", "owner").lastInsertRowid);
            assert.throws(() => insertMember.run("Second owner", "owner"), /UNIQUE/);
            const veterans = Array.from({ length: 5 }, (_, i) =>
                Number(insertMember.run(`Box veteran ${i + 1}`, "veteran").lastInsertRowid));
            assert.equal(db.prepare("SELECT COUNT(*) AS count FROM members WHERE community_role = 'veteran'").get().count, 5);
            const assign = db.prepare("INSERT INTO member_game_roles (member_id, branch, role) VALUES (?, ?, ?)");
            veterans.slice(0, 3).forEach((id) => assign.run(id, "HAL 1", "veteran"));
            assert.throws(() => assign.run(veterans[3], "HAL 1", "veteran"), /GAME_ROLE_LIMIT/);
            assign.run(veterans[3], "HAL 2", "veteran");
            assign.run(owner, "HAL 1", "acting_leader");
            assert.throws(() => assign.run(veterans[4], "HAL 1", "acting_leader"), /GAME_ROLE_LIMIT/);
            assign.run(veterans[4], "HAL 2", "acting_leader");
            assert.throws(() => db.prepare("UPDATE member_game_roles SET branch = 'HAL 1' WHERE member_id = ?")
                .run(veterans[4]), /GAME_ROLE_LIMIT/);

            assert.throws(() => db.transaction(() => {
                db.prepare("UPDATE members SET full_name = 'Should roll back' WHERE id = ?").run(veterans[4]);
                db.prepare("DELETE FROM member_game_roles WHERE member_id = ?").run(veterans[4]);
                assign.run(veterans[4], "HAL 1", "acting_leader");
            })(), /GAME_ROLE_LIMIT/);
            assert.equal(db.prepare("SELECT full_name FROM members WHERE id = ?").get(veterans[4]).full_name, "Box veteran 5");
            assert.equal(db.prepare("SELECT branch FROM member_game_roles WHERE member_id = ?").get(veterans[4]).branch, "HAL 2");

            db.prepare("UPDATE members SET activity_status = 'inactive' WHERE id = ?").run(veterans[0]);
            assert.throws(() => assign.run(veterans[3], "HAL 1", "veteran"), /GAME_ROLE_LIMIT/);
            db.prepare("UPDATE members SET left_guild = 1 WHERE id = ?").run(veterans[0]);
            assert.throws(() => assign.run(veterans[0], "HAL 2", "member"), /GAME_ROLE_MEMBER_OUT/);
            assign.run(veterans[3], "HAL 1", "veteran");
            assert.equal(db.prepare("SELECT COUNT(*) AS count FROM member_game_roles WHERE branch = 'HAL 1' AND role = 'veteran'").get().count, 3);
            db.prepare("DELETE FROM members WHERE id = ?").run(veterans[3]);
            assert.equal(db.prepare("SELECT COUNT(*) AS count FROM member_game_roles WHERE member_id = ?").get(veterans[3]).count, 0);
        } finally {
            db.close();
        }
    });

    test(`${migrationDirectory.join(" ")} backfills only unassigned box roles and preserves game permissions`, () => {
        const db = new Database(":memory:");
        db.pragma("foreign_keys = ON");
        try {
            const directory = path.join(__dirname, "..", ...migrationDirectory);
            const migrations = fs.readdirSync(directory).filter((file) => file.endsWith(".sql")).sort();
            const backfillIndex = migrations.findIndex((file) => file.endsWith("_backfill_community_roles.sql"));
            assert.notEqual(backfillIndex, -1);
            for (const migration of migrations.slice(0, backfillIndex)) {
                db.exec(fs.readFileSync(path.join(directory, migration), "utf8"));
            }
            const backfill = fs.readFileSync(path.join(directory, migrations[backfillIndex]), "utf8");
            const cases = [
                ["Chủ quân đoàn", "", "owner"],
                ["Quyền chủ quân đoàn", "", "acting_leader"],
                ["Kì cựu", "", "veteran"],
                ["Nhà tài trợ", "", "sponsor"],
                ["Thành viên", "", "member"],
                ["  Kì cựu  ", "", "veteran"],
                ["", "", ""],
                ["Unknown legacy role", "", ""],
                ["Chủ quân đoàn", "member", "member"],
                ["Thành viên", "veteran", "veteran"]
            ];
            const insert = db.prepare(`
                INSERT INTO members (full_name, role, community_role, current_branches, status, created_at, updated_at)
                VALUES ('Backfill test', ?, ?, 'HAL 1', 'Original note', datetime('now'), datetime('now'))
            `);
            const ids = cases.map(([role, communityRole]) => Number(insert.run(role, communityRole).lastInsertRowid));
            db.prepare("UPDATE members SET activity_status = 'inactive', left_guild = 1 WHERE id = ?").run(ids[2]);
            db.prepare("UPDATE members SET activity_status = 'inactive' WHERE id = ?").run(ids[4]);
            db.prepare("INSERT INTO member_game_roles (member_id, branch, role) VALUES (?, 'HAL 1', 'veteran')").run(ids[4]);
            const members = () => db.prepare("SELECT * FROM members ORDER BY id").all();
            const gameRoles = () => db.prepare("SELECT * FROM member_game_roles ORDER BY member_id, branch").all();
            const originalMembers = members();
            const originalGameRoles = gameRoles();
            db.exec(backfill);
            const expected = originalMembers.map((member, i) => ({ ...member, community_role: cases[i][2] }));
            assert.deepEqual(members(), expected);
            assert.deepEqual(gameRoles(), originalGameRoles);
            db.exec(backfill);
            assert.deepEqual(members(), expected);

            insert.run("Thành viên", "");
            insert.run("Chủ quân đoàn", "");
            const beforeConflict = members();
            assert.throws(() => db.exec(backfill), /UNIQUE/);
            assert.deepEqual(members(), beforeConflict);
            assert.deepEqual(gameRoles(), originalGameRoles);
        } finally {
            db.close();
        }
    });
}
