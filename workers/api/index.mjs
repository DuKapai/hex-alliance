"use strict";

import memberRoles from "../../scripts/member-roles.js";
import gameNames from "../../member-game-name.js";

const { normalizeGuildGameName } = gameNames;

const {
    GAME_BRANCHES, COMMUNITY_ROLES, GAME_ROLES, normalizeCommunityRole,
    normalizeGameRoles, attachGameRoles, gameRoleCapacity, roleWriteError
} = memberRoles;

const SESSION_SECONDS = 8 * 60 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;

const encoder = new TextEncoder();

function jsonResponse(data, status, origin, env, extraHeaders = {}) {
    const headers = new Headers({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...extraHeaders
    });
    const allowedOrigins = (env.ALLOWED_ORIGINS || "https://dukapai.github.io")
        .split(",").map((value) => value.trim());
    if (origin && allowedOrigins.includes(origin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
        headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
        headers.set("Access-Control-Max-Age", "86400");
        headers.set("Vary", "Origin");
    }
    return new Response(data === null ? null : JSON.stringify(data), { status, headers });
}

function b64url(bytes) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromB64url(value) {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function hmac(secret, message) {
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

async function verifyPassword(password, storedHash, pepper) {
    if (typeof password !== "string" || !password || !pepper || !storedHash) return false;
    const [format, expected] = storedHash.split("$");
    if (format !== "hmac-sha256" || !expected) return false;
    let signature;
    try {
        signature = fromB64url(expected);
    } catch {
        return false;
    }
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(pepper),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["verify"]
    );
    return crypto.subtle.verify("HMAC", key, signature, encoder.encode(password));
}

async function createSession(canEdit, secret) {
    const payload = b64url(encoder.encode(JSON.stringify({
        canEdit,
        expiresAt: Date.now() + SESSION_SECONDS * 1000
    })));
    const signature = b64url(await hmac(secret, payload));
    return `${payload}.${signature}`;
}

async function readSession(request, secret) {
    const authorization = request.headers.get("Authorization") || "";
    const match = authorization.match(/^Bearer ([A-Za-z0-9._-]+)$/);
    if (!match || !secret) return null;
    const parts = match[1].split(".");
    if (parts.length !== 2) return null;
    let signature;
    let payload;
    try {
        signature = fromB64url(parts[1]);
        const key = await crypto.subtle.importKey(
            "raw",
            encoder.encode(secret),
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["verify"]
        );
        if (!await crypto.subtle.verify("HMAC", key, signature, encoder.encode(parts[0]))) return null;
        payload = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
    } catch {
        return null;
    }
    return payload.expiresAt > Date.now() ? payload : null;
}

async function attemptKey(request, env) {
    const address = request.headers.get("CF-Connecting-IP") || "unknown";
    return b64url(await hmac(env.SESSION_SECRET, address));
}

async function isRateLimited(request, env, kind) {
    const key = await attemptKey(request, env);
    const row = await env.DB.prepare(
        "SELECT blocked_until FROM login_attempts WHERE attempt_key = ? AND kind = ?"
    ).bind(key, kind).first();
    return Boolean(row && row.blocked_until > Date.now());
}

async function recordAttempt(request, env, kind, success) {
    const key = await attemptKey(request, env);
    if (success) {
        await env.DB.prepare("DELETE FROM login_attempts WHERE attempt_key = ? AND kind = ?")
            .bind(key, kind).run();
        return;
    }

    const now = Date.now();
    const current = await env.DB.prepare(
        "SELECT attempts, window_started_at FROM login_attempts WHERE attempt_key = ? AND kind = ?"
    ).bind(key, kind).first();
    const expired = !current || now - current.window_started_at >= LOGIN_WINDOW_MS;
    const attempts = expired ? 1 : current.attempts + 1;
    const blockedUntil = attempts >= MAX_LOGIN_ATTEMPTS ? now + LOGIN_WINDOW_MS : 0;
    await env.DB.prepare(`
        INSERT INTO login_attempts (attempt_key, kind, attempts, window_started_at, blocked_until)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(attempt_key, kind) DO UPDATE SET
            attempts = excluded.attempts,
            window_started_at = excluded.window_started_at,
            blocked_until = excluded.blocked_until
    `).bind(key, kind, attempts, expired ? now : current.window_started_at, blockedUntil).run();
}

async function requireSession(request, env, needsEdit = false) {
    const session = await readSession(request, env.SESSION_SECRET);
    if (!session) return { error: "Nhập mật khẩu xem để tiếp tục.", status: 401 };
    if (needsEdit && !session.canEdit) {
        return { error: "Nhập mật khẩu chỉnh sửa để kích hoạt chức năng này.", status: 403 };
    }
    return { session };
}

async function normalizeMember(body, previousRenamedForGuild = 0) {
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
    if (!member.full_name && !member.game_name) {
        throw new Error("Cần nhập họ tên hoặc tên game.");
    }
    member.extra_data_json = "{}";
    member.updated_at = new Date().toISOString();
    return member;
}

async function handleApi(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const origin = request.headers.get("Origin");
    const respond = (data, status = 200, headers = {}) => jsonResponse(data, status, origin, env, headers);

    if (method === "OPTIONS") return respond(null, 204);
    if (!path.startsWith("/api/")) return respond({ error: "Không tìm thấy API." }, 404);
    if (!env.DB || !env.SESSION_SECRET || !env.PASSWORD_PEPPER ||
        !env.VIEW_PASSWORD_HASH || !env.EDIT_PASSWORD_HASH) {
        return respond({ error: "API chưa được cấu hình đầy đủ." }, 503);
    }

    if (method === "GET" && path === "/api/healthz") {
        return respond({ status: "ok" });
    }

    if (method === "POST" && (path === "/api/auth/view" || path === "/api/auth/edit")) {
        const kind = path.endsWith("/view") ? "view" : "edit";
        const limited = await isRateLimited(request, env, kind);
        if (limited) return respond({ error: "Thử quá nhiều lần. Vui lòng đợi 15 phút rồi thử lại." }, 429);

        const session = await readSession(request, env.SESSION_SECRET);
        if (kind === "edit" && !session) {
            return respond({ error: "Hãy nhập mật khẩu xem trước." }, 401);
        }

        let body;
        try {
            body = await request.json();
        } catch {
            return respond({ error: "Dữ liệu yêu cầu không hợp lệ." }, 400);
        }
        const expected = kind === "view" ? env.VIEW_PASSWORD_HASH : env.EDIT_PASSWORD_HASH;
        const valid = await verifyPassword(body.password, expected, env.PASSWORD_PEPPER);
        await recordAttempt(request, env, kind, valid);
        if (!valid) return respond({ error: `Mật khẩu ${kind === "view" ? "xem" : "chỉnh sửa"} không đúng.` }, 401);
        const token = await createSession(kind === "edit" || Boolean(session && session.canEdit), env.SESSION_SECRET);
        return respond({ ok: true, canEdit: kind === "edit" || Boolean(session && session.canEdit), token });
    }

    if (method === "POST" && path === "/api/auth/logout") {
        return respond({ ok: true });
    }

    if (method === "GET" && path === "/api/session") {
        const auth = await requireSession(request, env);
        if (auth.error) return respond({ error: auth.error }, auth.status);
        const token = auth.session.canEdit
            ? await createSession(false, env.SESSION_SECRET)
            : undefined;
        return respond({ canEdit: false, ...(token ? { token } : {}) });
    }

    if (method === "GET" && path === "/api/sheets") {
        const auth = await requireSession(request, env);
        if (auth.error) return respond({ error: auth.error }, auth.status);
        const sheets = await env.DB.prepare(`
            SELECT s.name, s.position, COUNT(r.row_number) AS rowCount
            FROM workbook_sheets s
            LEFT JOIN workbook_sheet_rows r ON r.sheet_name = s.name
            GROUP BY s.name, s.position ORDER BY s.position
        `).all();
        return respond({ sheets: sheets.results });
    }

    const sheetMatch = path.match(/^\/api\/sheets\/([^/]+)$/);
    if (method === "GET" && sheetMatch) {
        const auth = await requireSession(request, env);
        if (auth.error) return respond({ error: auth.error }, auth.status);
        const sheetName = decodeURIComponent(sheetMatch[1]);
        const rows = await env.DB.prepare(`
            SELECT row_number AS rowNumber, cells_json AS cellsJson
            FROM workbook_sheet_rows WHERE sheet_name = ? ORDER BY row_number
        `).bind(sheetName).all();
        if (!rows.results.length) return respond({ error: "Không tìm thấy sheet." }, 404);
        return respond({ rows: rows.results.map((row) => ({
            rowNumber: row.rowNumber,
            cells: JSON.parse(row.cellsJson)
        })) });
    }

    if (method === "GET" && path === "/api/dashboard") {
        const auth = await requireSession(request, env);
        if (auth.error) return respond({ error: auth.error }, auth.status);
        const rows = await env.DB.prepare(
            "SELECT home_branch, current_branches, community_role, full_name, game_name, activity_status, left_guild FROM members"
        ).all();
        const members = rows.results;
        const branchCounts = new Map(Array.from({ length: 6 }, (_, index) => [`HAL ${index + 1}`, 0]));
        const activeBranchCounts = new Map(Array.from({ length: 6 }, (_, index) => [`HAL ${index + 1}`, 0]));
        const branchCapacity = 55;
        const isActive = (member) => member.activity_status === "active" && !member.left_guild;
        const activeRecords = members.filter(isActive).length;
        const activeInGuildRecords = activeRecords;
        let placements = 0;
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
        const roles = await env.DB.prepare(`
            SELECT community_role AS value, COUNT(*) AS count FROM members
            GROUP BY community_role ORDER BY count DESC, community_role
        `).all();
        const assignments = await env.DB.prepare("SELECT branch, role FROM member_game_roles").all();
        const homeBranches = await env.DB.prepare(`
            SELECT home_branch AS label, COUNT(*) AS count FROM members
            WHERE TRIM(home_branch) != '' GROUP BY home_branch ORDER BY home_branch
        `).all();
        const totalCapacity = activeBranchCounts.size * branchCapacity;
        return respond({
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
            homeBranches: homeBranches.results,
            roles: roles.results.map((entry) => ({
                label: COMMUNITY_ROLES.find((role) => role.value === entry.value)?.label || "Chưa xác nhận",
                count: entry.count
            })),
            roleCapacity: {
                ownerCount: members.filter((member) => member.community_role === "owner").length,
                ownerLimit: 1,
                branches: gameRoleCapacity(assignments.results)
            }
        });
    }

    if (method === "GET" && path === "/api/references") {
        const auth = await requireSession(request, env);
        if (auth.error) return respond({ error: auth.error }, auth.status);
        const rows = await env.DB.prepare(
            "SELECT category, value FROM reference_values ORDER BY category, sort_order, value"
        ).all();
        const references = {};
        for (const row of rows.results) (references[row.category] ||= []).push(row.value);
        return respond({ references, roleOptions: { community: COMMUNITY_ROLES, game: GAME_ROLES, branches: GAME_BRANCHES } });
    }

    if (method === "GET" && path === "/api/members") {
        const auth = await requireSession(request, env);
        if (auth.error) return respond({ error: auth.error }, auth.status);
        const query = String(url.searchParams.get("q") || "").trim();
        const branch = String(url.searchParams.get("branch") || "").trim();
        const role = String(url.searchParams.get("role") || "").trim();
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
        const members = await env.DB.prepare(`
            SELECT id, serial_number, full_name, birth_year, game_name, renamed_for_guild, home_branch,
                current_branches, role, community_role, status, activity_status, left_guild, column_1, source_row
            FROM members ${sqlWhere} ORDER BY id
        `).bind(...params).all();
        const assignments = await env.DB.prepare("SELECT member_id, branch, role FROM member_game_roles ORDER BY branch").all();
        return respond({ members: attachGameRoles(members.results, assignments.results) });
    }

    if (method === "POST" && path === "/api/members") {
        const auth = await requireSession(request, env, true);
        if (auth.error) return respond({ error: auth.error }, auth.status);
        let member;
        let gameRoles;
        try {
            const body = await request.json();
            member = await normalizeMember(body);
            gameRoles = normalizeGameRoles(body.game_roles, member) || [];
        } catch (error) {
            return respond({ error: error.message || "Dữ liệu yêu cầu không hợp lệ." }, 400);
        }
        const nextSerial = await env.DB.prepare(
            "SELECT COALESCE(MAX(CAST(serial_number AS INTEGER)), 0) + 1 AS next_serial FROM members"
        ).first();
        member.serial_number = String(nextSerial.next_serial);
        const lastRow = await env.DB.prepare(
            "SELECT COALESCE(MAX(row_number), 1) AS row_number FROM workbook_sheet_rows WHERE sheet_name = 'HEX ALLIANCE'"
        ).first();
        const sourceRow = lastRow.row_number + 1;
        const timestamp = member.updated_at;
        const cells = JSON.stringify([
            member.serial_number, member.full_name, member.birth_year, member.game_name,
            member.home_branch, member.current_branches, member.role, member.status, member.column_1
        ]);
        await env.DB.batch([
            env.DB.prepare(`
                INSERT INTO members (
                    source_row, serial_number, full_name, birth_year, game_name, renamed_for_guild, home_branch,
                    current_branches, role, community_role, status, activity_status, left_guild, column_1,
                    extra_data_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, COALESCE(?, 0), ?, ?, ?, COALESCE(?, ''), ?, ?, ?, ?, ?, ?, ?)
            `).bind(sourceRow, member.serial_number, member.full_name, member.birth_year, member.game_name,
                member.renamed_for_guild, member.home_branch, member.current_branches, member.role, member.community_role, member.status,
                member.activity_status, member.left_guild, member.column_1,
                member.extra_data_json, timestamp, timestamp),
            ...gameRoles.map(({ branch, role }) => env.DB.prepare(`
                INSERT INTO member_game_roles (member_id, branch, role)
                SELECT id, ?, ? FROM members WHERE source_row = ?
            `).bind(branch, role, sourceRow)),
            env.DB.prepare(`
                INSERT INTO workbook_sheet_rows (sheet_name, row_number, cells_json)
                VALUES ('HEX ALLIANCE', ?, ?)
            `).bind(sourceRow, cells)
        ]);
        const created = await env.DB.prepare("SELECT * FROM members WHERE source_row = ?")
            .bind(sourceRow).first();
        return respond({ member: { ...created, game_roles: gameRoles } }, 201);
    }

    const memberMatch = path.match(/^\/api\/members\/(\d+)$/);
    if (memberMatch && (method === "PUT" || method === "DELETE")) {
        const auth = await requireSession(request, env, true);
        if (auth.error) return respond({ error: auth.error }, auth.status);
        const id = Number(memberMatch[1]);
        const existing = await env.DB.prepare("SELECT * FROM members WHERE id = ?").bind(id).first();
        if (!existing) return respond({ error: "Không tìm thấy thành viên." }, 404);
        if (method === "DELETE") {
            await env.DB.batch([
                env.DB.prepare("DELETE FROM workbook_sheet_rows WHERE sheet_name = 'HEX ALLIANCE' AND row_number = ?")
                    .bind(existing.source_row),
                env.DB.prepare("DELETE FROM members WHERE id = ?").bind(id)
            ]);
            return respond({ ok: true });
        }
        const existingGameRoles = await env.DB.prepare(
            "SELECT branch, role FROM member_game_roles WHERE member_id = ? ORDER BY branch"
        ).bind(id).all();
        let member;
        let gameRoles;
        try {
            const body = await request.json();
            member = await normalizeMember(body, existing.renamed_for_guild);
            member.community_role = member.community_role ?? existing.community_role;
            gameRoles = normalizeGameRoles(body.game_roles, member);
            if (gameRoles === null) gameRoles = normalizeGameRoles(existingGameRoles.results, member);
        } catch (error) {
            return respond({ error: error.message || "Dữ liệu yêu cầu không hợp lệ." }, 400);
        }
        const cells = JSON.stringify([
            member.serial_number, member.full_name, member.birth_year, member.game_name,
            member.home_branch, member.current_branches, member.role, member.status, member.column_1
        ]);
        await env.DB.batch([
            env.DB.prepare(`
                UPDATE members SET serial_number = ?, full_name = ?, birth_year = ?, game_name = ?,
                    renamed_for_guild = COALESCE(?, renamed_for_guild),
                    home_branch = ?, current_branches = ?, role = ?, status = ?, activity_status = ?,
                    community_role = COALESCE(?, community_role),
                    left_guild = ?, column_1 = ?,
                    extra_data_json = ?, updated_at = ? WHERE id = ?
            `).bind(member.serial_number, member.full_name, member.birth_year, member.game_name,
                member.renamed_for_guild, member.home_branch, member.current_branches, member.role, member.status,
                member.activity_status, member.community_role, member.left_guild, member.column_1,
                member.extra_data_json, member.updated_at, id),
            env.DB.prepare("DELETE FROM member_game_roles WHERE member_id = ?").bind(id),
            ...gameRoles.map(({ branch, role }) => env.DB.prepare(
                "INSERT INTO member_game_roles (member_id, branch, role) VALUES (?, ?, ?)"
            ).bind(id, branch, role)),
            env.DB.prepare(`
                UPDATE workbook_sheet_rows SET cells_json = ?
                WHERE sheet_name = 'HEX ALLIANCE' AND row_number = ?
            `).bind(cells, existing.source_row)
        ]);
        return respond({ member: {
            ...await env.DB.prepare("SELECT * FROM members WHERE id = ?").bind(id).first(),
            game_roles: gameRoles
        } });
    }

    return respond({ error: "Không tìm thấy API." }, 404);
}

export default {
    async fetch(request, env) {
        const origin = request.headers.get("Origin");
        const allowedOrigins = (env.ALLOWED_ORIGINS || "https://dukapai.github.io")
            .split(",").map((value) => value.trim());
        if (origin && !allowedOrigins.includes(origin)) {
            return jsonResponse({ error: "Origin không được phép." }, 403, null, env);
        }
        try {
            return await handleApi(request, env);
        } catch (error) {
            const roleError = roleWriteError(error);
            if (roleError) return jsonResponse({ error: roleError }, 409, origin, env);
            console.error("API request failed:", error);
            return jsonResponse({ error: "Đã xảy ra lỗi máy chủ." }, 500, origin, env);
        }
    }
};
