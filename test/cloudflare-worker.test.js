"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");

class D1Statement {
    constructor(db, sql) {
        this.db = db;
        this.sql = sql;
        this.values = [];
    }

    bind(...values) {
        this.values = values;
        return this;
    }

    async first() {
        return this.db.prepare(this.sql).get(...this.values) || null;
    }

    async all() {
        return { results: this.db.prepare(this.sql).all(...this.values) };
    }

    async run() {
        const result = this.db.prepare(this.sql).run(...this.values);
        return { success: true, meta: { changes: result.changes, last_row_id: result.lastInsertRowid } };
    }
}

class D1Mock {
    constructor(db) {
        this.db = db;
    }

    prepare(sql) {
        return new D1Statement(this.db, sql);
    }

    async batch(statements) {
        return this.db.transaction(() => statements.map((statement) =>
            this.db.prepare(statement.sql).run(...statement.values)
        ))();
    }
}

function hashPassword(password, pepper) {
    const hash = crypto.createHmac("sha256", pepper).update(password, "utf8").digest("base64url");
    return `hmac-sha256$${hash}`;
}

test("Cloudflare API protects member data and requires edit password for writes", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "hal-worker-test-"));
    const db = new Database(path.join(tempDir, "worker.sqlite"));
    db.pragma("foreign_keys = ON");
    const migration = fs.readFileSync(
        path.join(__dirname, "..", "workers", "api", "migrations", "0001_initial.sql"),
        "utf8"
    );
    db.exec(migration);
    db.prepare(`
        INSERT INTO members (
            source_row, serial_number, full_name, birth_year, game_name, home_branch,
            current_branches, role, status, column_1, created_at, updated_at
        ) VALUES (2, '1', 'Migration Status Test', '', '', '', '', '', 'uot qđ', '',
            datetime('now'), datetime('now'))
    `).run();
    db.exec(fs.readFileSync(
        path.join(__dirname, "..", "workers", "api", "migrations", "0002_activity_status.sql"),
        "utf8"
    ));
    assert.equal(db.prepare("SELECT activity_status FROM members WHERE full_name = ?")
        .get("Migration Status Test").activity_status, "inactive");
    db.exec(fs.readFileSync(
        path.join(__dirname, "..", "workers", "api", "migrations", "0003_left_guild.sql"),
        "utf8"
    ));
    assert.equal(db.prepare("SELECT left_guild FROM members WHERE full_name = ?")
        .get("Migration Status Test").left_guild, 1);
    db.prepare("UPDATE members SET activity_status = 'active' WHERE full_name = ?").run("Migration Status Test");
    db.exec(fs.readFileSync(
        path.join(__dirname, "..", "workers", "api", "migrations", "0004_left_guild_inactive.sql"),
        "utf8"
    ));
    assert.equal(db.prepare("SELECT activity_status FROM members WHERE full_name = ?")
        .get("Migration Status Test").activity_status, "inactive");
    db.exec(fs.readFileSync(
        path.join(__dirname, "..", "workers", "api", "migrations", "0005_guild_name.sql"),
        "utf8"
    ));
    assert.equal(db.prepare("SELECT renamed_for_guild FROM members WHERE full_name = ?")
        .get("Migration Status Test").renamed_for_guild, 0);
    db.exec(fs.readFileSync(
        path.join(__dirname, "..", "workers", "api", "migrations", "0006_role_scopes.sql"),
        "utf8"
    ));
    db.prepare("DELETE FROM members WHERE full_name = ?").run("Migration Status Test");
    db.prepare("INSERT INTO workbook_sheets (name, position, imported_at) VALUES (?, ?, ?)")
        .run("HEX ALLIANCE", 0, new Date().toISOString());
    db.prepare(`
        INSERT INTO workbook_sheet_rows (sheet_name, row_number, cells_json)
        VALUES (?, ?, ?)
    `).run("HEX ALLIANCE", 1, JSON.stringify(["STT", "Họ tên", "Năm sinh", "Tên game"]));
    db.prepare(`
        INSERT INTO members (
            source_row, serial_number, full_name, birth_year, game_name, home_branch,
            current_branches, role, status, column_1, created_at, updated_at
        ) VALUES (2, '1', 'Test Member', '2000', 'test-game', 'HAL 1',
            'HAL 1, HAL 2', 'Kì cựu', '', '', datetime('now'), datetime('now'))
    `).run();
    db.prepare(`
        INSERT INTO workbook_sheet_rows (sheet_name, row_number, cells_json)
        VALUES ('HEX ALLIANCE', 2, ?)
    `).run(JSON.stringify(["1", "Test Member", "2000", "test-game"]));

    const module = await import("../workers/api/index.mjs");
    const pepper = "test-password-pepper";
    const env = {
        DB: new D1Mock(db),
        ALLOWED_ORIGINS: "https://dukapai.github.io",
        SESSION_SECRET: "test-session-secret",
        PASSWORD_PEPPER: pepper,
        VIEW_PASSWORD_HASH: hashPassword("view-password", pepper),
        EDIT_PASSWORD_HASH: hashPassword("edit-password", pepper)
    };
    const origin = "https://dukapai.github.io";

    async function call(url, options = {}) {
        const headers = new Headers(options.headers || {});
        headers.set("Origin", origin);
        return module.default.fetch(new Request(`https://api.example.test${url}`, {
            ...options,
            headers
        }), env);
    }

    try {
        const unauthenticated = await call("/api/members");
        assert.equal(unauthenticated.status, 401);
        assert.equal(unauthenticated.headers.get("Access-Control-Allow-Origin"), origin);

        const rejectedLogin = await call("/api/auth/view", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: "wrong-password" })
        });
        assert.equal(rejectedLogin.status, 401);

        const viewLogin = await call("/api/auth/view", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: "view-password" })
        });
        assert.equal(viewLogin.status, 200);
        const viewToken = (await viewLogin.json()).token;
        const viewHeaders = { Authorization: `Bearer ${viewToken}`, "Content-Type": "application/json" };
        const initialDashboard = await call("/api/dashboard", { headers: viewHeaders });
        const initialStats = await initialDashboard.json();
        assert.equal(initialStats.activeRecords, 1);
        assert.equal(initialStats.inactiveRecords, 0);
        assert.equal(initialStats.capacity.total, 330);
        assert.equal(initialStats.capacity.remaining, 329);
        assert.equal(initialStats.capacity.branches.find((branch) => branch.label === "HAL 1").active, 1);
        const viewOnlyWrite = await call("/api/members", {
            method: "POST",
            headers: viewHeaders,
            body: JSON.stringify({ full_name: "Denied" })
        });
        assert.equal(viewOnlyWrite.status, 403);

        const editLogin = await call("/api/auth/edit", {
            method: "POST",
            headers: viewHeaders,
            body: JSON.stringify({ password: "edit-password" })
        });
        assert.equal(editLogin.status, 200);
        const editToken = (await editLogin.json()).token;
        const editHeaders = { Authorization: `Bearer ${editToken}`, "Content-Type": "application/json" };
        const downgradedSession = await call("/api/session", { headers: editHeaders });
        const downgraded = await downgradedSession.json();
        assert.equal(downgraded.canEdit, false);
        assert.ok(downgraded.token);
        const downgradedWrite = await call("/api/members", {
            method: "POST",
            headers: { Authorization: `Bearer ${downgraded.token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ full_name: "Denied after reload" })
        });
        assert.equal(downgradedWrite.status, 403);
        const invalidRename = await call("/api/members", {
            method: "POST",
            headers: editHeaders,
            body: JSON.stringify({ full_name: "Invalid rename flag", renamed_for_guild: "yes" })
        });
        assert.equal(invalidRename.status, 400);
        assert.match((await invalidRename.json()).error, /đổi tên/);
        const created = await call("/api/members", {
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
        const taggedSearch = await call(`/api/members?q=${encodeURIComponent("HALϟ new-game")}`, { headers: editHeaders });
        const taggedMembers = (await taggedSearch.json()).members;
        assert.deepEqual(taggedMembers.map((record) => record.id), [member.id]);
        assert.equal(taggedMembers[0].renamed_for_guild, 1);
        for (const [flag, input, expected] of [
            [true, "★HALϟ★HALϟDũng☆", "★HALϟDũng☆"],
            [undefined, "★halϟ★HALϟDũng☆", "★HALϟDũng☆"],
            [false, "★HALϟ★HALϟDũng☆", "★HALϟ★HALϟDũng☆"],
            [true, "new-game", "new-game"]
        ]) {
            const renamed = await call(`/api/members/${member.id}`, {
                method: "PUT", headers: editHeaders,
                body: JSON.stringify({
                    full_name: "New Member", game_name: input, left_guild: true, renamed_for_guild: flag
                })
            });
            assert.equal(renamed.status, 200);
            assert.equal((await renamed.json()).member.game_name, expected);
            const search = await call(`/api/members?q=${encodeURIComponent(expected)}`, { headers: editHeaders });
            assert.deepEqual((await search.json()).members.map((record) => record.id), [member.id]);
        }
        const capacityWithOutMember = await call("/api/dashboard", { headers: editHeaders });
        const statsWithOutMember = await capacityWithOutMember.json();
        assert.equal(statsWithOutMember.capacity.active, 1);
        assert.equal(statsWithOutMember.activeRecords, 1);
        assert.equal(statsWithOutMember.inactiveRecords, 1);
        const outButActive = await call(`/api/members/${member.id}`, {
            method: "PUT",
            headers: editHeaders,
            body: JSON.stringify({ full_name: "New Member", activity_status: "active", left_guild: true })
        });
        const outMember = (await outButActive.json()).member;
        assert.equal(outMember.activity_status, "inactive");
        assert.equal(outMember.renamed_for_guild, 1);

        const updated = await call(`/api/members/${member.id}`, {
            method: "PUT",
            headers: editHeaders,
            body: JSON.stringify({
                full_name: "Updated Member",
                game_name: "new-game",
                activity_status: "inactive",
                left_guild: false,
                renamed_for_guild: false,
                community_role: "acting_leader",
                current_branches: "HAL 1",
                game_roles: [{ branch: "HAL 1", role: "acting_leader" }]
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
            const conflict = await call("/api/members", {
                method: "POST", headers: editHeaders,
                body: JSON.stringify({ full_name: "Must roll back", ...body })
            });
            assert.equal(conflict.status, 409);
            assert.match((await conflict.json()).error, message);
        }
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM members").get().count, 2);
        const untaggedSearch = await call(`/api/members?q=${encodeURIComponent("HALϟ new-game")}`, { headers: editHeaders });
        assert.equal((await untaggedSearch.json()).members.length, 0);
        const updatedDashboard = await call("/api/dashboard", { headers: editHeaders });
        assert.equal((await updatedDashboard.json()).inactiveRecords, 1);

        const contenders = db.prepare("SELECT * FROM members ORDER BY id").all().map((record) => ({
            record,
            roles: db.prepare("SELECT branch, role FROM member_game_roles WHERE member_id = ? ORDER BY branch").all(record.id),
            workbook: db.prepare("SELECT cells_json FROM workbook_sheet_rows WHERE sheet_name = 'HEX ALLIANCE' AND row_number = ?").get(record.source_row)
        }));
        const competingSaves = await Promise.all(contenders.map(({ record, roles }) =>
            call(`/api/members/${record.id}`, {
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
        assert.deepEqual(db.prepare("SELECT * FROM members WHERE id = ?").get(loser.record.id), loser.record);
        assert.deepEqual(db.prepare("SELECT branch, role FROM member_game_roles WHERE member_id = ? ORDER BY branch")
            .all(loser.record.id), loser.roles);
        assert.deepEqual(db.prepare("SELECT cells_json FROM workbook_sheet_rows WHERE sheet_name = 'HEX ALLIANCE' AND row_number = ?")
            .get(loser.record.source_row), loser.workbook);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM member_game_roles WHERE branch = 'HAL 6' AND role = 'acting_leader'")
            .get().count, 1);

        const previous = db.prepare("SELECT * FROM members WHERE id = ?").get(member.id);
        const promoted = await call(`/api/members/${member.id}`, {
            method: "PUT", headers: editHeaders,
            body: JSON.stringify({ ...previous, community_role: "owner" })
        });
        assert.equal(promoted.status, 200);
        const owner = (await promoted.json()).member;
        assert.equal(owner.community_role, "owner");
        assert.deepEqual(owner.game_roles, []);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM member_game_roles WHERE member_id = ?").get(member.id).count, 0);
        const extraOwner = await call("/api/members", {
            method: "POST", headers: editHeaders,
            body: JSON.stringify({ full_name: "Second owner", community_role: "owner" })
        });
        assert.equal(extraOwner.status, 409);
        assert.match((await extraOwner.json()).error, /1 Chủ quân đoàn/);
        const rejectedOwnerSlot = await call(`/api/members/${member.id}`, {
            method: "PUT", headers: editHeaders,
            body: JSON.stringify({
                ...previous, community_role: undefined,
                game_roles: [{ branch: "HAL 1", role: "acting_leader" }]
            })
        });
        assert.equal(rejectedOwnerSlot.status, 400);
        assert.match((await rejectedOwnerSlot.json()).error, /Chủ quân đoàn/);
        assert.equal(db.prepare("SELECT community_role FROM members WHERE id = ?").get(member.id).community_role, "owner");

        const removed = await call(`/api/members/${member.id}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${editToken}` }
        });
        assert.equal(removed.status, 200);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM members").get().count, 1);

        const deniedOrigin = await module.default.fetch(
            new Request("https://api.example.test/api/healthz", {
                headers: { Origin: "https://untrusted.example" }
            }),
            env
        );
        assert.equal(deniedOrigin.status, 403);
    } finally {
        db.close();
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
