"use strict";

const GAME_BRANCHES = Array.from({ length: 6 }, (_, index) => `HAL ${index + 1}`);
const COMMUNITY_ROLES = [
    { value: "owner", label: "Chủ quân đoàn" },
    { value: "acting_leader", label: "Quyền chủ quân đoàn" },
    { value: "veteran", label: "Kì cựu" },
    { value: "sponsor", label: "Nhà tài trợ" },
    { value: "member", label: "Thành viên" }
];
const GAME_ROLES = [
    { value: "acting_leader", label: "Quyền chủ quân đoàn", limit: 1 },
    { value: "veteran", label: "Kì cựu", limit: 3 },
    { value: "member", label: "Thành viên", limit: null }
];

function normalizeCommunityRole(value) {
    if (value === undefined) return null;
    if (typeof value !== "string" || (value !== "" && !COMMUNITY_ROLES.some((role) => role.value === value))) {
        throw new Error("Vai trò cộng đồng/box không hợp lệ.");
    }
    return value;
}

function currentGameBranches(member) {
    if (Number(member.left_guild) === 1) return [];
    const value = String(member.current_branches || "");
    const normalized = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (normalized.includes("toan bo")) return [...GAME_BRANCHES];
    return [...new Set([...value.matchAll(/\bHAL\s*([1-6])\b/gi)].map((match) => `HAL ${match[1]}`))];
}

function normalizeGameRoles(value, member) {
    if (value === undefined) return member.community_role === "owner" || Number(member.left_guild) === 1 ? [] : null;
    if (!Array.isArray(value) || value.length > GAME_BRANCHES.length) {
        throw new Error("Quyền trong game phải là danh sách theo từng nhánh HAL.");
    }
    if (member.community_role === "owner" && value.length) {
        throw new Error("Chủ quân đoàn quản lý toàn bộ 6 HAL, không cần gán quyền game từng nhánh.");
    }
    const branches = currentGameBranches(member);
    const seen = new Set();
    return value.map((assignment) => {
        if (!assignment || typeof assignment !== "object"
            || !GAME_BRANCHES.includes(assignment.branch)
            || !GAME_ROLES.some((role) => role.value === assignment.role)) {
            throw new Error("Nhánh hoặc quyền trong game không hợp lệ.");
        }
        if (!branches.includes(assignment.branch)) {
            throw new Error(`Chỉ được cấp quyền game ở quân đoàn đang tham gia (${assignment.branch}).`);
        }
        if (seen.has(assignment.branch)) throw new Error(`Mỗi thành viên chỉ có một quyền game ở ${assignment.branch}.`);
        seen.add(assignment.branch);
        return { branch: assignment.branch, role: assignment.role };
    }).sort((a, b) => a.branch.localeCompare(b.branch));
}

function attachGameRoles(members, assignments) {
    const byMember = new Map();
    for (const { member_id, branch, role } of assignments) {
        if (!byMember.has(member_id)) byMember.set(member_id, []);
        byMember.get(member_id).push({ branch, role });
    }
    return members.map((member) => ({ ...member, game_roles: byMember.get(member.id) || [] }));
}

function gameRoleCapacity(assignments) {
    return GAME_BRANCHES.map((branch) => ({
        label: branch,
        roles: GAME_ROLES.filter((role) => role.limit !== null).map((role) => ({
            ...role,
            count: assignments.filter((assignment) => assignment.branch === branch && assignment.role === role.value).length
        }))
    }));
}

function roleWriteError(error) {
    const message = String(error.message || error);
    if (message.includes("GAME_ROLE_LIMIT")) {
        return "Không thể lưu: mỗi nhánh HAL chỉ có 1 Quyền chủ quân đoàn và 3 Kì cựu trong game. Hãy kiểm tra người đang giữ quyền hoặc thu hồi quyền cũ trước.";
    }
    if (message.includes("UNIQUE") && message.includes("members.community_role")) {
        return "Không thể lưu: chỉ có 1 Chủ quân đoàn quản lý cả 6 nhánh. Cần chuyển vai trò của Chủ hiện tại trước.";
    }
    if (message.includes("GAME_ROLE_MEMBER_OUT")) {
        return "Thành viên đã out quân đoàn không thể giữ quyền trong game.";
    }
    return null;
}

module.exports = {
    GAME_BRANCHES, COMMUNITY_ROLES, GAME_ROLES, normalizeCommunityRole,
    currentGameBranches, normalizeGameRoles, attachGameRoles, gameRoleCapacity, roleWriteError
};
