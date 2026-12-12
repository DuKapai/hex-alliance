"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { createApp } = require("../server");

function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, 64);
    return `${salt.toString("base64url")}:${hash.toString("base64url")}`;
}

test("view password gates records and the separate edit password gates writes", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "hex-alliance-test-"));
    const dbPath = path.join(tempDir, "test.sqlite");
    const setupDb = new Database(dbPath);
    setupDb.exec(fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "001_initial.sql"), "utf8"));
    setupDb.prepare(`
        INSERT INTO members (
            source_row, serial_number, full_name, birth_year, game_name, home_branch,
            current_branches, role, status, column_1, created_at, updated_at
        ) VALUES (2, '1', 'Migration Status Test', '', '', '', '', '', 'uot qđ', '',
            datetime('now'), datetime('now'))
    `).run();
    setupDb.exec(fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "002_activity_status.sql"), "utf8"));
    assert.equal(setupDb.prepare("SELECT activity_status FROM members WHERE full_name = ?")
        .get("Migration Status Test").activity_status, "inactive");
    setupDb.exec(fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "003_left_guild.sql"), "utf8"));
    assert.equal(setupDb.prepare("SELECT left_guild FROM members WHERE full_name = ?")
        .get("Migration Status Test").left_guild, 1);
    setupDb.prepare("UPDATE members SET activity_status = 'active' WHERE full_name = ?").run("Migration Status Test");
    setupDb.exec(fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "004_left_guild_inactive.sql"), "utf8"));
    assert.equal(setupDb.prepare("SELECT activity_status FROM members WHERE full_name = ?")
        .get("Migration Status Test").activity_status, "inactive");
    setupDb.exec(fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "005_guild_name.sql"), "utf8"));
    assert.equal(setupDb.prepare("SELECT renamed_for_guild FROM members WHERE full_name = ?")
        .get("Migration Status Test").renamed_for_guild, 0);
    setupDb.exec(fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "006_role_scopes.sql"), "utf8"));
    setupDb.prepare("DELETE FROM members WHERE full_name = ?").run("Migration Status Test");
    setupDb.prepare(`
        INSERT INTO members (
            source_row, serial_number, full_name, birth_year, game_name, home_branch,
            current_branches, role, status, column_1, created_at, updated_at
        ) VALUES (2, '1', 'Test Member', '2000', 'test-game', 'HAL 1',
            'HAL 1, HAL 2', 'Kì cựu', '', '', datetime('now'), datetime('now'))
    `).run();
    setupDb.prepare("INSERT INTO workbook_sheets (name, position, imported_at) VALUES ('HEX ALLIANCE', 0, datetime('now'))").run();
    setupDb.prepare("INSERT INTO workbook_sheet_rows (sheet_name, row_number, cells_json) VALUES ('HEX ALLIANCE', 1, ?)")
        .run(JSON.stringify(["STT", "Họ tên", "Năm sinh", "Tên game", "Chi nhánh", "Đang ở", "Chức vụ", "Trạng thái", "Cột 1"]));
    setupDb.prepare("INSERT INTO workbook_sheet_rows (sheet_name, row_number, cells_json) VALUES ('HEX ALLIANCE', 2, ?)")
        .run(JSON.stringify(["1", "Test Member", "2000", "test-game", "HAL 1", "HAL 1, HAL 2", "Kì cựu", "", ""]));
    setupDb.close();

    const app = createApp({
        dbPath,
        sessionSecret: "test-session-secret",
        viewPasswordHash: hashPassword("view-password"),
        editPasswordHash: hashPassword("edit-password")
    });
    const server = app.listen(0);

    try {
        await new Promise((resolve) => server.once("listening", resolve));
        const origin = `http://127.0.0.1:${server.address().port}`;
        assert.equal((await fetch(`${origin}/healthz`)).status, 200);
        assert.equal((await fetch(`${origin}/members`)).status, 200);
        assert.equal((await fetch(`${origin}/members.html`)).status, 200);
        assert.equal((await fetch(`${origin}/member-game-name.js`)).status, 200);
        const apiConfig = await fetch(`${origin}/api-config.js`);
        assert.equal(apiConfig.status, 200);
        assert.match(await apiConfig.text(), /window\.HAL_API_BASE = "";/);
        const unauthenticated = await fetch(`${origin}/api/members`);
        assert.equal(unauthenticated.status, 401);
        assert.equal((await fetch(`${origin}/data/test.sqlite`)).status, 404);

        const rejectedView = await fetch(`${origin}/api/auth/view`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: "wrong-password" })
        });
        assert.equal(rejectedView.status, 401);

        const viewLogin = await fetch(`${origin}/api/auth/view`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: "view-password" })
        });
        assert.equal(viewLogin.status, 200);
        const viewCookie = viewLogin.headers.get("set-cookie").split(";")[0];
        const dashboard = await fetch(`${origin}/api/dashboard`, { headers: { Cookie: viewCookie } });
        const initialStats = await dashboard.json();
        assert.equal(initialStats.totalPlacements, 2);
        assert.equal(initialStats.activeRecords, 1);
        assert.equal(initialStats.inactiveRecords, 0);
        assert.equal(initialStats.capacity.total, 330);
        assert.equal(initialStats.capacity.remaining, 329);
        assert.equal(initialStats.capacity.branches.find((branch) => branch.label === "HAL 1").active, 1);
        const viewOnlyWrite = await fetch(`${origin}/api/members`, {
            method: "POST",
            headers: { Cookie: viewCookie, "Content-Type": "application/json" },
            body: JSON.stringify({ full_name: "Denied" })
        });
        assert.equal(viewOnlyWrite.status, 403);

        const editLogin = await fetch(`${origin}/api/auth/edit`, {
            method: "POST",
            headers: { Cookie: viewCookie, "Content-Type": "application/json" },
            body: JSON.stringify({ password: "edit-password" })
        });
        assert.equal(editLogin.status, 200);
        const editToken = (await editLogin.json()).token;
        const editHeaders = {
            Cookie: viewCookie,
            Authorization: `Bearer ${editToken}`,
            "Content-Type": "application/json"
        };
        assert.equal((await (await fetch(`${origin}/api/session`, { headers: { Cookie: viewCookie } })).json()).canEdit, false);
        const invalidRename = await fetch(`${origin}/api/members`, {
            method: "POST",
            headers: editHeaders,
            body: JSON.stringify({ full_name: "Invalid rename flag", renamed_for_guild: "yes" })
        });
        assert.equal(invalidRename.status, 400);
        assert.match((await invalidRename.json()).error, /đổi tên/);
        const created = await fetch(`${origin}/api/members`, {
            method: "POST",
            headers: editHeaders,
            body: JSON.stringify({ full_name: "New Member", game_name: "new-game", left_guild: true, renamed_for_guild: true })
        });
        assert.equal(created.status, 201);
        const { member } = await created.json();
        assert.equal(member.serial_number, "2");
        assert.equal(member.activity_status, "inactive");
        assert.equal(member.left_guild, 1);
        assert.equal(member.renamed_for_guild, 1);
        assert.equal(member.game_name, "new-game");
        const taggedSearch = await fetch(`${origin}/api/members?q=${encodeURIComponent("HALϟ new-game")}`, { headers: editHeaders });
        const taggedMembers = (await taggedSearch.json()).members;
        assert.deepEqual(taggedMembers.map((record) => record.id), [member.id]);
        assert.equal(taggedMembers[0].renamed_for_guild, 1);
        for (const [flag, input, expected] of [
            [true, "★HALϟ★HALϟDũng☆", "★HALϟDũng☆"],
            [undefined, "★halϟ★HALϟDũng☆", "★HALϟDũng☆"],
            [false, "★HALϟ★HALϟDũng☆", "★HALϟ★HALϟDũng☆"],
            [true, "new-game", "new-game"]
        ]) {
            const renamed = await fetch(`${origin}/api/members/${member.id}`, {
                method: "PUT", headers: editHeaders,
                body: JSON.stringify({
                    full_name: "New Member", game_name: input, left_guild: true, renamed_for_guild: flag
                })
            });
            assert.equal(renamed.status, 200);
            assert.equal((await renamed.json()).member.game_name, expected);
            const search = await fetch(`${origin}/api/members?q=${encodeURIComponent(expected)}`, { headers: editHeaders });
            assert.deepEqual((await search.json()).members.map((record) => record.id), [member.id]);
        }
        const capacityWithOutMember = await fetch(`${origin}/api/dashboard`, { headers: editHeaders });
        const statsWithOutMember = await capacityWithOutMember.json();
        assert.equal(statsWithOutMember.capacity.active, 1);
        assert.equal(statsWithOutMember.activeRecords, 1);
        assert.equal(statsWithOutMember.inactiveRecords, 1);
        const outButActive = await fetch(`${origin}/api/members/${member.id}`, {
            method: "PUT",
            headers: editHeaders,
            body: JSON.stringify({ full_name: "New Member", activity_status: "active", left_guild: true })
        });
        const outMember = (await outButActive.json()).member;
        assert.equal(outMember.activity_status, "inactive");
        assert.equal(outMember.renamed_for_guild, 1);

        const updated = await fetch(`${origin}/api/members/${member.id}`, {
            method: "PUT",
            headers: editHeaders,
            body: JSON.stringify({
                full_name: "Updated Member", game_name: "new-game", activity_status: "inactive",
                left_guild: false, renamed_for_guild: false, community_role: "acting_leader",
                current_branches: "HAL 1", game_roles: [{ branch: "HAL 1", role: "acting_leader" }]
            })
        });
        assert.equal(updated.status, 200);
        const updatedMember = (await updated.json()).member;
        assert.equal(updatedMember.full_name, "Updated Member");
        assert.equal(updatedMember.activity_status, "inactive");
        assert.equal(updatedMember.left_guild, 0);
        assert.equal(updatedMember.renamed_for_guild, 0);
        assert.equal(updatedMember.game_name, "new-game");
        assert.equal(updatedMember.community_role, "acting_leader");
        assert.deepEqual(updatedMember.game_roles, [{ branch: "HAL 1", role: "acting_leader" }]);
        for (const [body, message] of [
            [{ community_role: "veteran", current_branches: "HAL 1", game_roles: [{ branch: "HAL 1", role: "acting_leader" }] }, /1 Quyền chủ quân đoàn/]
        ]) {
            const conflict = await fetch(`${origin}/api/members`, {
                method: "POST", headers: editHeaders,
                body: JSON.stringify({ full_name: "Must roll back", ...body })
            });
            assert.equal(conflict.status, 409);
            assert.match((await conflict.json()).error, message);
        }
        assert.equal(app.locals.db.prepare("SELECT COUNT(*) AS count FROM members").get().count, 2);
        const untaggedSearch = await fetch(`${origin}/api/members?q=${encodeURIComponent("HALϟ new-game")}`, { headers: editHeaders });
        assert.equal((await untaggedSearch.json()).members.length, 0);
        const updatedStats = await fetch(`${origin}/api/dashboard`, { headers: editHeaders });
        assert.equal((await updatedStats.json()).inactiveRecords, 1);
        assert.equal(app.locals.db.prepare("SELECT COUNT(*) AS count FROM workbook_sheet_rows WHERE row_number = ?").get(member.source_row).count, 1);

        const contenders = app.locals.db.prepare("SELECT * FROM members ORDER BY id").all().map((record) => ({
            record,
            roles: app.locals.db.prepare("SELECT branch, role FROM member_game_roles WHERE member_id = ? ORDER BY branch").all(record.id),
            workbook: app.locals.db.prepare("SELECT cells_json FROM workbook_sheet_rows WHERE sheet_name = 'HEX ALLIANCE' AND row_number = ?").get(record.source_row)
        }));
        const competingSaves = await Promise.all(contenders.map(({ record, roles }) =>
            fetch(`${origin}/api/members/${record.id}`, {
                method: "PUT", headers: editHeaders,
                body: JSON.stringify({
                    ...record,
                    full_name: `Concurrent edit ${record.id}`,
                    current_branches: `${record.current_branches}, HAL 6`,
                    game_roles: [...roles, { branch: "HAL 6", role: "acting_leader" }]
                })
            })
        ));
        assert.deepEqual(competingSaves.map((response) => response.status).sort(), [200, 409]);
        const loserIndex = competingSaves.findIndex((response) => response.status === 409);
        assert.match((await competingSaves[loserIndex].json()).error, /1 Quyền chủ quân đoàn/);
        const loser = contenders[loserIndex];
        assert.deepEqual(app.locals.db.prepare("SELECT * FROM members WHERE id = ?").get(loser.record.id), loser.record);
        assert.deepEqual(app.locals.db.prepare("SELECT branch, role FROM member_game_roles WHERE member_id = ? ORDER BY branch")
            .all(loser.record.id), loser.roles);
        assert.deepEqual(app.locals.db.prepare("SELECT cells_json FROM workbook_sheet_rows WHERE sheet_name = 'HEX ALLIANCE' AND row_number = ?")
            .get(loser.record.source_row), loser.workbook);
        assert.equal(app.locals.db.prepare("SELECT COUNT(*) AS count FROM member_game_roles WHERE branch = 'HAL 6' AND role = 'acting_leader'")
            .get().count, 1);

        const previous = app.locals.db.prepare("SELECT * FROM members WHERE id = ?").get(member.id);
        const promoted = await fetch(`${origin}/api/members/${member.id}`, {
            method: "PUT", headers: editHeaders,
            body: JSON.stringify({ ...previous, community_role: "owner" })
        });
        assert.equal(promoted.status, 200);
        const owner = (await promoted.json()).member;
        assert.equal(owner.community_role, "owner");
        assert.deepEqual(owner.game_roles, []);
        assert.equal(app.locals.db.prepare("SELECT COUNT(*) AS count FROM member_game_roles WHERE member_id = ?").get(member.id).count, 0);
        const extraOwner = await fetch(`${origin}/api/members`, {
            method: "POST", headers: editHeaders,
            body: JSON.stringify({ full_name: "Second owner", community_role: "owner" })
        });
        assert.equal(extraOwner.status, 409);
        assert.match((await extraOwner.json()).error, /1 Chủ quân đoàn/);
        const rejectedOwnerSlot = await fetch(`${origin}/api/members/${member.id}`, {
            method: "PUT", headers: editHeaders,
            body: JSON.stringify({
                ...previous, community_role: undefined,
                game_roles: [{ branch: "HAL 1", role: "acting_leader" }]
            })
        });
        assert.equal(rejectedOwnerSlot.status, 400);
        assert.match((await rejectedOwnerSlot.json()).error, /Chủ quân đoàn/);
        assert.equal(app.locals.db.prepare("SELECT community_role FROM members WHERE id = ?").get(member.id).community_role, "owner");

        const removed = await fetch(`${origin}/api/members/${member.id}`, {
            method: "DELETE",
            headers: editHeaders
        });
        assert.equal(removed.status, 200);
        assert.equal(app.locals.db.prepare("SELECT COUNT(*) AS count FROM members").get().count, 1);
    } finally {
        await new Promise((resolve) => server.close(resolve));
        app.locals.db.close();
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
