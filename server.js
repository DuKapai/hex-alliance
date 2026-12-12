"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const dotenv = require("dotenv");
const express = require("express");
const { normalizeGuildGameName } = require("./member-game-name");
const {
    GAME_BRANCHES, COMMUNITY_ROLES, GAME_ROLES, normalizeCommunityRole,
    normalizeGameRoles, attachGameRoles, gameRoleCapacity, roleWriteError
} = require("./scripts/member-roles");

dotenv.config();

const ROOT = __dirname;
const COOKIE_NAME = "hal_session";
const SESSION_SECONDS = 8 * 60 * 60;

function verifyPassword(password, encodedHash) {
    if (!password || !encodedHash) return false;
    const parts = encodedHash.split(":");
    if (parts.length !== 2) return false;
    const salt = Buffer.from(parts[0], "base64url");
    const expected = Buffer.from(parts[1], "base64url");
    if (salt.length !== 16 || expected.length !== 64) return false;
    const actual = crypto.scryptSync(password, salt, expected.length);
    return crypto.timingSafeEqual(actual, expected);
}

function signSession(payload, secret) {
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signature = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
    return `${encoded}.${signature}`;
}

function readSession(token, secret) {
    if (!token || !secret) return null;
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const expected = crypto.createHmac("sha256", secret).update(parts[0]).digest();
    const actual = Buffer.from(parts[1], "base64url");
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
    try {
        const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
        return payload.expiresAt > Date.now() ? payload : null;
    } catch {
        return null;
    }
}

function parseCookies(header) {
    return Object.fromEntries((header || "").split(";").map((part) => {
        const separator = part.indexOf("=");
        if (separator < 0) return ["", ""];
        const value = part.slice(separator + 1).trim();
        try {
            return [part.slice(0, separator).trim(), decodeURIComponent(value)];
        } catch {
            return ["", ""];
        }
    }).filter(([name]) => name));
}

function createApp(options = {}) {
    const app = express();
    const dbPath = path.resolve(options.dbPath || process.env.HAL_DB_PATH || "data/hex-alliance.sqlite");
    const secret = options.sessionSecret || process.env.SESSION_SECRET;
    const viewHash = options.viewPasswordHash || process.env.VIEW_PASSWORD_HASH;
    const editHash = options.editPasswordHash || process.env.EDIT_PASSWORD_HASH;
    if (!secret || !viewHash || !editHash) {
        throw new Error("SESSION_SECRET, VIEW_PASSWORD_HASH, and EDIT_PASSWORD_HASH must be configured.");
    }
    const db = options.db || new Database(dbPath);
    db.pragma("foreign_keys = ON");
    if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'members'").get()) {
        if (!options.db) db.close();
        throw new Error("Database is not initialized. Run npm run db:migrate, then import the workbook.");
    }

    const attempts = new Map();
    const now = () => Date.now();
    const lookupMember = db.prepare("SELECT * FROM members WHERE id = ?");
    const lookupGameRoles = db.prepare("SELECT branch, role FROM member_game_roles WHERE member_id = ? ORDER BY branch");
    const allGameRoles = db.prepare("SELECT member_id, branch, role FROM member_game_roles ORDER BY branch");
    const insertGameRole = db.prepare("INSERT INTO member_game_roles (member_id, branch, role) VALUES (?, ?, ?)");
    const deleteGameRoles = db.prepare("DELETE FROM member_game_roles WHERE member_id = ?");
    const insertMember = db.prepare(`
        INSERT INTO members (
            serial_number, full_name, birth_year, game_name, renamed_for_guild, home_branch,
            current_branches, role, community_role, status, activity_status, left_guild, column_1, extra_data_json, created_at, updated_at
        ) VALUES (@serial_number, @full_name, @birth_year, @game_name, COALESCE(@renamed_for_guild, 0), @home_branch,
            @current_branches, @role, COALESCE(@community_role, ''), @status, @activity_status, @left_guild, @column_1, @extra_data_json, @created_at, @updated_at)
    `);
    const updateMember = db.prepare(`
        UPDATE members SET serial_number = @serial_number, full_name = @full_name,
            birth_year = @birth_year, game_name = @game_name,
            renamed_for_guild = COALESCE(@renamed_for_guild, renamed_for_guild), home_branch = @home_branch,
            current_branches = @current_branches, role = @role, status = @status,
            community_role = COALESCE(@community_role, community_role),
            activity_status = @activity_status, left_guild = @left_guild,
            column_1 = @column_1, extra_data_json = @extra_data_json, updated_at = @updated_at
        WHERE id = @id
    `);

    function writeGameRoles(id, assignments) {
        deleteGameRoles.run(id);
        for (const { branch, role } of assignments) insertGameRole.run(id, branch, role);
    }

    function memberWithRoles(id) {
        return { ...lookupMember.get(id), game_roles: lookupGameRoles.all(id) };
    }

    function currentSession(req) {
        return readSession(parseCookies(req.headers.cookie)[COOKIE_NAME], secret);
    }

    function writeSession(res, canEdit) {
        const token = signSession({
            canEdit: Boolean(canEdit),
            expiresAt: now() + SESSION_SECONDS * 1000
        }, secret);
        const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
        res.setHeader("Set-Cookie",
            `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_SECONDS}${secure}`);
    }

    function requireView(req, res, next) {
        const session = currentSession(req);
        if (!session) return res.status(401).json({ error: "Nhập mật khẩu xem để tiếp tục." });
        req.memberSession = session;
        next();
    }

    function requireEdit(req, res, next) {
        const session = currentSession(req);
        if (!session) return res.status(401).json({ error: "Phiên xem đã hết hạn. Vui lòng đăng nhập lại." });
        const authorization = req.get("authorization") || "";
        const editToken = authorization.match(/^Bearer\s+(.+)$/i);
        const editSession = editToken ? readSession(editToken[1], secret) : null;
        if (!editSession || !editSession.canEdit) {
            return res.status(403).json({ error: "Nhập mật khẩu chỉnh sửa để kích hoạt chức năng này." });
        }
        req.memberSession = session;
        next();
    }

    function failAttempt(req, res, type) {
        const key = `${type}:${req.ip}`;
        const attempt = attempts.get(key) || { count: 0, blockedUntil: 0 };
        if (attempt.blockedUntil > now()) {
            return res.status(429).json({ error: "Thử quá nhiều lần. Vui lòng đợi 15 phút rồi thử lại." });
        }
        return null;
    }

    function recordFailure(req, type) {
        const key = `${type}:${req.ip}`;
        const attempt = attempts.get(key) || { count: 0, blockedUntil: 0 };
        attempt.count += 1;
        if (attempt.count >= 5) {
            attempt.count = 0;
            attempt.blockedUntil = now() + 15 * 60 * 1000;
        }
        attempts.set(key, attempt);
    }

    function clearFailures(req, type) {
        attempts.delete(`${type}:${req.ip}`);
    }

    function normalizeMember(body, previousRenamedForGuild = 0) {
        const fields = ["serial_number", "full_name", "birth_year", "game_name", "home_branch",
            "current_branches", "role", "status", "column_1"];
        const member = {};
        for (const field of fields) {
            if (body[field] !== undefined && typeof body[field] !== "string") {
                throw new Error(`Trường ${field} phải là văn bản.`);
            }
            member[field] = String(body[field] || "").trim();
            if (member[field].length > 500) throw new Error(`Trường ${field} vượt quá 500 ký tự.`);
        }
        member.activity_status = String(body.activity_status || "active").trim().toLowerCase();
        if (!["active", "inactive"].includes(member.activity_status)) {
            throw new Error("Trạng thái phải là Active hoặc Inactive.");
        }
        if (body.left_guild !== undefined && ![true, false, 0, 1, "0", "1"].includes(body.left_guild)) {
            throw new Error("Trạng thái quân đoàn không hợp lệ.");
        }
        member.left_guild = [true, 1, "1"].includes(body.left_guild) ? 1 : 0;
        if (member.left_guild) member.activity_status = "inactive";
        if (body.renamed_for_guild !== undefined && ![true, false, 0, 1, "0", "1"].includes(body.renamed_for_guild)) {
            throw new Error("Trạng thái đổi tên theo quân đoàn không hợp lệ.");
        }
        member.renamed_for_guild = body.renamed_for_guild === undefined
            ? null : [true, 1, "1"].includes(body.renamed_for_guild) ? 1 : 0;
        if ((member.renamed_for_guild ?? previousRenamedForGuild) === 1) {
            member.game_name = normalizeGuildGameName(member.game_name);
        }
        member.community_role = normalizeCommunityRole(body.community_role);
        member.extra_data_json = "{}";
        member.updated_at = new Date().toISOString();
        return member;
    }

    app.disable("x-powered-by");
    app.use(express.json({ limit: "64kb" }));
    app.use("/api", (req, res, next) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        next();
    });

    app.get("/", (req, res) => res.sendFile(path.join(ROOT, "index.html")));
    app.get("/index.html", (req, res) => res.sendFile(path.join(ROOT, "index.html")));
    app.get(["/members", "/members.html"], (req, res) => res.sendFile(path.join(ROOT, "members.html")));
    app.get("/healthz", (req, res) => res.status(200).json({ status: "ok" }));
    app.post("/api/auth/view", (req, res) => {
        const blocked = failAttempt(req, res, "view");
        if (blocked) return blocked;
        if (!verifyPassword(req.body && req.body.password, viewHash)) {
            recordFailure(req, "view");
            return res.status(401).json({ error: "Mật khẩu xem không đúng." });
        }
        clearFailures(req, "view");
        writeSession(res, false);
        res.json({ ok: true, canEdit: false });
    });

    app.post("/api/auth/edit", (req, res) => {
        const blocked = failAttempt(req, res, "edit");
        if (blocked) return blocked;
        const session = currentSession(req);
        if (!session) return res.status(401).json({ error: "Hãy nhập mật khẩu xem trước." });
        if (!verifyPassword(req.body && req.body.password, editHash)) {
            recordFailure(req, "edit");
            return res.status(401).json({ error: "Mật khẩu chỉnh sửa không đúng." });
        }
        clearFailures(req, "edit");
        const token = signSession({ canEdit: true, expiresAt: now() + SESSION_SECONDS * 1000 }, secret);
        res.json({ ok: true, canEdit: true, token });
    });

    app.post("/api/auth/logout", (req, res) => {
        res.setHeader("Set-Cookie", `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
        res.json({ ok: true });
    });

    app.get("/api/session", requireView, (req, res) => {
        res.json({ canEdit: false });
    });

    app.get("/api/sheets", requireView, (req, res) => {
        const sheets = db.prepare(`
            SELECT s.name, s.position, COUNT(r.row_number) AS rowCount
            FROM workbook_sheets s
            LEFT JOIN workbook_sheet_rows r ON r.sheet_name = s.name
            GROUP BY s.name, s.position ORDER BY s.position
        `).all();
        res.json({ sheets });
    });

    app.get("/api/sheets/:name", requireView, (req, res) => {
        const rows = db.prepare(`
            SELECT row_number AS rowNumber, cells_json AS cellsJson
            FROM workbook_sheet_rows WHERE sheet_name = ? ORDER BY row_number
        `).all(req.params.name);
        if (!rows.length) return res.status(404).json({ error: "Không tìm thấy sheet." });
        res.json({ rows: rows.map((row) => ({ rowNumber: row.rowNumber, cells: JSON.parse(row.cellsJson) })) });
    });

    app.get("/api/dashboard", requireView, (req, res) => {
        const members = db.prepare("SELECT home_branch, current_branches, community_role, full_name, game_name, activity_status, left_guild FROM members").all();
        const branchCounts = new Map();
        const activeBranchCounts = new Map();
        const branchCapacity = 55;
        for (let index = 1; index <= 6; index += 1) branchCounts.set(`HAL ${index}`, 0);
        for (let index = 1; index <= 6; index += 1) activeBranchCounts.set(`HAL ${index}`, 0);
        let placements = 0;
        const isActive = (member) => member.activity_status === "active" && !member.left_guild;
        const activeRecords = members.filter(isActive).length;
        const activeInGuildRecords = activeRecords;
        for (const member of members) {
            if (isActive(member)) {
                const homeBranch = String(member.home_branch || "");
                const normalizedHomeBranch = homeBranch.normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .replace(/\u0111/gi, "d")
                    .toLowerCase();
                const assignedBranches = normalizedHomeBranch.includes("toan bo")
                    ? [...activeBranchCounts.keys()]
                    : [...new Set((homeBranch.match(/HAL\s*[1-6]/gi) || [])
                        .map((value) => value.toUpperCase().replace(/\s+/g, " ")))];
                for (const branch of assignedBranches) {
                    if (activeBranchCounts.has(branch)) {
                        activeBranchCounts.set(branch, activeBranchCounts.get(branch) + 1);
                    }
                }
            }
            const currentBranches = String(member.current_branches || "");
            const normalizedBranches = currentBranches.normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .replace(/\u0111/gi, "d")
                .toLowerCase();
            const places = normalizedBranches.includes("toan bo")
                ? new Set(Array.from({ length: 6 }, (_, index) => `HAL ${index + 1}`))
                : new Set((currentBranches.match(/HAL\s*[1-6]/gi) || [])
                    .map((value) => value.toUpperCase().replace(/\s+/g, " ")));
            for (const place of places) {
                if (branchCounts.has(place)) {
                    branchCounts.set(place, branchCounts.get(place) + 1);
                    placements += 1;
                }
            }
        }
        const roles = db.prepare(`
            SELECT community_role AS value, COUNT(*) AS count FROM members
            GROUP BY community_role ORDER BY count DESC, community_role
        `).all().map((entry) => ({
            label: COMMUNITY_ROLES.find((role) => role.value === entry.value)?.label || "Chưa xác nhận",
            count: entry.count
        }));
        const homeBranches = db.prepare(`
            SELECT home_branch AS label, COUNT(*) AS count FROM members
            WHERE TRIM(home_branch) != '' GROUP BY home_branch ORDER BY home_branch
        `).all();
        const totalCapacity = activeBranchCounts.size * branchCapacity;
        res.json({
            totalRecords: members.length,
            activeRecords,
            inactiveRecords: members.length - activeRecords,
            capacity: {
                perBranch: branchCapacity,
                total: totalCapacity,
                active: activeInGuildRecords,
                remaining: Math.max(0, totalCapacity - activeInGuildRecords),
                overCapacity: Math.max(0, activeInGuildRecords - totalCapacity),
                percentage: totalCapacity ? activeInGuildRecords / totalCapacity * 100 : 0,
                branches: [...activeBranchCounts].map(([label, count]) => ({
                    label,
                    active: count,
                    maximum: branchCapacity,
                    remaining: Math.max(0, branchCapacity - count),
                    overCapacity: Math.max(0, count - branchCapacity),
                    percentage: count / branchCapacity * 100
                }))
            },
            totalPlacements: placements,
            missingName: members.filter((member) => !member.full_name.trim()).length,
            missingGameName: members.filter((member) => !member.game_name.trim()).length,
            branches: [...branchCounts].map(([label, count]) => ({
                label,
                count,
                percentage: placements ? count / placements : 0
            })),
            homeBranches,
            roles,
            roleCapacity: {
                ownerCount: members.filter((member) => member.community_role === "owner").length,
                ownerLimit: 1,
                branches: gameRoleCapacity(allGameRoles.all())
            }
        });
    });

    app.get("/api/references", requireView, (req, res) => {
        const rows = db.prepare(
            "SELECT category, value FROM reference_values ORDER BY category, sort_order, value"
        ).all();
        const references = {};
        for (const row of rows) (references[row.category] ||= []).push(row.value);
        res.json({ references, roleOptions: { community: COMMUNITY_ROLES, game: GAME_ROLES, branches: GAME_BRANCHES } });
    });

    app.get("/api/members", requireView, (req, res) => {
        const query = String(req.query.q || "").trim();
        const branch = String(req.query.branch || "").trim();
        const role = String(req.query.role || "").trim();
        const where = [];
        const params = [];
        if (query) {
            where.push(`(full_name LIKE ? OR
                (CASE WHEN renamed_for_guild = 1 AND game_name != '' AND game_name NOT LIKE '%HALϟ%'
                    THEN 'HALϟ ' || game_name ELSE game_name END) LIKE ?
                OR current_branches LIKE ?)`);
            params.push(`%${query}%`, `%${query}%`, `%${query}%`);
        }
        if (branch) {
            where.push("(home_branch = ? OR current_branches LIKE ?)");
            params.push(branch, `%${branch}%`);
        }
        if (role) {
            where.push("community_role = ?");
            params.push(role === "unclassified" ? "" : role);
        }
        const sqlWhere = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const members = db.prepare(`
            SELECT id, serial_number, full_name, birth_year, game_name, renamed_for_guild, home_branch,
                current_branches, role, community_role, status, activity_status, left_guild, column_1, source_row
            FROM members ${sqlWhere} ORDER BY id
        `).all(...params);
        res.json({ members: attachGameRoles(members, allGameRoles.all()) });
    });

    app.post("/api/members", requireEdit, (req, res) => {
        let member;
        let gameRoles;
        try {
            member = normalizeMember(req.body || {});
            gameRoles = normalizeGameRoles(req.body && req.body.game_roles, member) || [];
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
        if (!member.full_name && !member.game_name) {
            return res.status(400).json({ error: "Cần nhập họ tên hoặc tên game." });
        }
        member.serial_number = String(db.prepare(
            "SELECT COALESCE(MAX(CAST(serial_number AS INTEGER)), 0) + 1 AS next_serial FROM members"
        ).get().next_serial);
        member.created_at = member.updated_at;
        const saved = db.transaction(() => {
            const result = insertMember.run(member);
            const record = lookupMember.get(result.lastInsertRowid);
            writeGameRoles(record.id, gameRoles);
            const sourceRow = db.prepare("SELECT COALESCE(MAX(source_row), 1) AS row_number FROM members").get().row_number + 1;
            db.prepare(`
                INSERT INTO workbook_sheet_rows (sheet_name, row_number, cells_json)
                VALUES ('HEX ALLIANCE', ?, ?)
                ON CONFLICT(sheet_name, row_number) DO UPDATE SET cells_json = excluded.cells_json
            `).run(sourceRow, JSON.stringify([
                record.serial_number, record.full_name, record.birth_year, record.game_name,
                record.home_branch, record.current_branches, record.role, record.status, record.column_1
            ]));
            db.prepare("UPDATE members SET source_row = ? WHERE id = ?").run(sourceRow, record.id);
            return memberWithRoles(record.id);
        })();
        res.status(201).json({ member: saved });
    });

    app.put("/api/members/:id", requireEdit, (req, res) => {
        const existing = lookupMember.get(Number(req.params.id));
        if (!existing) return res.status(404).json({ error: "Không tìm thấy thành viên." });
        const existingGameRoles = lookupGameRoles.all(existing.id);
        let member;
        let gameRoles;
        try {
            member = normalizeMember(req.body || {}, existing.renamed_for_guild);
            member.community_role = member.community_role ?? existing.community_role;
            gameRoles = normalizeGameRoles(req.body && req.body.game_roles, member);
            if (gameRoles === null) gameRoles = normalizeGameRoles(existingGameRoles, member);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
        if (!member.full_name && !member.game_name) {
            return res.status(400).json({ error: "Cần nhập họ tên hoặc tên game." });
        }
        const saved = db.transaction(() => {
            const result = updateMember.run({ ...member, id: Number(req.params.id) });
            if (!result.changes) return null;
            const record = lookupMember.get(Number(req.params.id));
            writeGameRoles(record.id, gameRoles);
            if (record.source_row) {
                db.prepare(`
                    UPDATE workbook_sheet_rows SET cells_json = ?
                    WHERE sheet_name = 'HEX ALLIANCE' AND row_number = ?
                `).run(JSON.stringify([
                    record.serial_number, record.full_name, record.birth_year, record.game_name,
                    record.home_branch, record.current_branches, record.role, record.status, record.column_1
                ]), record.source_row);
            }
            return memberWithRoles(record.id);
        })();
        if (!saved) return res.status(404).json({ error: "Không tìm thấy thành viên." });
        res.json({ member: saved });
    });

    app.delete("/api/members/:id", requireEdit, (req, res) => {
        const member = lookupMember.get(Number(req.params.id));
        if (!member) return res.status(404).json({ error: "Không tìm thấy thành viên." });
        db.transaction(() => {
            if (member.source_row) {
                db.prepare(`
                    DELETE FROM workbook_sheet_rows
                    WHERE sheet_name = 'HEX ALLIANCE' AND row_number = ?
                `).run(member.source_row);
            }
            db.prepare("DELETE FROM members WHERE id = ?").run(Number(req.params.id));
        })();
        res.json({ ok: true });
    });

    app.get(["/hex-alliance.css", "/hex-alliance.js", "/copy-id.js", "/members.css", "/members.js", "/member-game-name.js", "/timer.html"],
        (req, res) => res.sendFile(path.join(ROOT, req.path.slice(1))));
    // The committed api-config.js points at the Cloudflare Worker; the local server answers its own API.
    app.get("/api-config.js", (req, res) => res.type("application/javascript").send('"use strict";\n\nwindow.HAL_API_BASE = "";\n'));
    app.use("/images", express.static(path.join(ROOT, "images"), { index: false }));
    app.use("/audio", express.static(path.join(ROOT, "audio"), { index: false }));
    app.use("/api", (req, res) => res.status(404).json({ error: "Không tìm thấy API." }));
    app.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        const roleError = roleWriteError(error);
        if (roleError) return res.status(409).json({ error: roleError });
        console.error(error);
        res.status(500).json({ error: "Đã xảy ra lỗi máy chủ." });
    });

    app.locals.db = db;
    return app;
}

if (require.main === module) {
    try {
        const app = createApp();
        const port = Number(process.env.PORT || 3000);
        const server = app.listen(port, () => console.log(`Hex Alliance running at http://localhost:${port}`));
        const shutdown = () => server.close(() => {
            app.locals.db.close();
            process.exit(0);
        });
        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { createApp, verifyPassword, signSession, readSession };
