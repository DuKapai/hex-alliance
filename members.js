"use strict";

(function () {
    const loginGate = document.getElementById("loginGate");
    const workspace = document.getElementById("workspace");
    const loginMessage = document.getElementById("loginMessage");
    const workspaceMessage = document.getElementById("workspaceMessage");
    const editAccessDialog = document.getElementById("editAccessDialog");
    const memberDialog = document.getElementById("memberDialog");
    const API_BASE = String(window.HAL_API_BASE || "").replace(/\/$/, "");
    const SESSION_KEY = "hal-api-session";
    const MEMBER_LOGIN_KEY = "hal-member-login";
    let canEdit = false;
    let editToken = null;
    let references = {};
    let debounceTimer;

    async function request(url, options = {}) {
        const apiUrl = `${API_BASE}${url}`;
        const apiOrigin = new URL(API_BASE || "/", window.location.href).origin;
        const token = editToken || sessionStorage.getItem(SESSION_KEY);
        const response = await fetch(apiUrl, {
            credentials: apiOrigin === window.location.origin ? "same-origin" : "omit",
            ...options,
            headers: {
                "Content-Type": "application/json",
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(options.headers || {})
            }
        });
        let result;
        try {
            result = await response.json();
        } catch {
            throw new Error("Không kết nối được API. Nếu đang dùng Live Server, hãy chạy npm start và mở http://localhost:3000/members; nếu đã deploy, kiểm tra URL Worker trong api-config.js.");
        }
        if (response.status === 401 && !url.startsWith("/api/auth/")) {
            sessionStorage.removeItem(SESSION_KEY);
            editToken = null;
            workspace.hidden = true;
            loginGate.hidden = false;
            canEdit = false;
            document.querySelectorAll(".edit-column").forEach((item) => { item.hidden = true; });
            showMessage(loginMessage, result.error || "Phiên đăng nhập đã hết hạn.");
        }
        if (!response.ok) throw new Error(result.error || `Yêu cầu thất bại (${response.status}).`);
        return result;
    }

    // hex-alliance.js listens for this key to stop the main page's music and voice guide.
    function notifyMemberLogin() {
        const stamp = String(Date.now());
        try {
            localStorage.setItem(MEMBER_LOGIN_KEY, stamp);
            sessionStorage.setItem(MEMBER_LOGIN_KEY, stamp);
        } catch {
            // Storage can be blocked; login still works, the main page just keeps its audio state.
        }
    }

    function showMessage(element, message) {
        element.textContent = message;
        element.hidden = false;
    }

    function resetPasswordField(id) {
        const input = document.getElementById(id);
        input.value = "";
        input.type = "password";
        const toggle = document.querySelector(`[data-password-toggle="${id}"]`);
        toggle.textContent = "Hiện";
        toggle.setAttribute("aria-label", "Hiện mật khẩu");
        toggle.setAttribute("aria-pressed", "false");
    }

    function setEditMode(enabled) {
        canEdit = enabled;
        if (!enabled) editToken = null;
        document.getElementById("editAccessButton").hidden = enabled;
        document.getElementById("addMemberButton").hidden = !enabled;
        document.querySelectorAll(".edit-column").forEach((item) => { item.hidden = !enabled; });
        if (!workspace.hidden) {
            loadMembers().catch((error) => showMessage(workspaceMessage, error.message));
        }
    }

    async function enterWorkspace() {
        await request("/api/session");
        loginGate.hidden = true;
        workspace.hidden = false;
        await Promise.all([loadDashboard(), loadReferences(), loadMembers()]);
        setEditMode(false);
    }

    async function loadDashboard() {
        const stats = await request("/api/dashboard");
        document.getElementById("dashboardKpis").replaceChildren(
            kpi("Tổng hồ sơ", stats.totalRecords),
            kpi("Active", stats.activeRecords),
            kpi("Inactive", stats.inactiveRecords),
            kpi("Lượt hiện diện", stats.totalPlacements),
            kpi("Thiếu họ tên", stats.missingName),
            kpi("Thiếu tên game", stats.missingGameName)
        );
        renderCapacity(stats.capacity);
        renderBarChart("branchStats", stats.branches);
        renderBarChart("roleStats", stats.roles);
        renderActivityChart(stats);
    }

    function kpi(label, value) {
        const card = document.createElement("div");
        card.className = "members-kpi";
        const title = document.createElement("span");
        title.textContent = label;
        const number = document.createElement("strong");
        number.textContent = value;
        card.append(title, number);
        return card;
    }

    async function loadReferences() {
        const response = await request("/api/references");
        references = response.references;
        for (const [selectId, category, firstOption] of [
            ["branchFilter", "branch", "Tất cả chi nhánh"],
            ["roleFilter", "role", "Tất cả chức vụ"]
        ]) {
            const select = document.getElementById(selectId);
            select.replaceChildren(new Option(firstOption, ""));
            (references[category] || []).forEach((value) => select.add(new Option(value, value)));
        }
        fillSelect(document.querySelector('[name="home_branch"]'), references.branch || []);
        fillSelect(document.querySelector('[name="role"]'), references.role || []);
        renderCurrentBranchChoices(references.current_branch || references.branch || []);
    }

    function fillSelect(select, values) {
        select.replaceChildren(new Option("Chọn...", ""));
        values.forEach((value) => select.add(new Option(value, value)));
    }

    function renderCurrentBranchChoices(values) {
        const container = document.getElementById("currentBranchChoices");
        container.replaceChildren(...values.map((value) => {
            const label = document.createElement("label");
            label.className = "branch-choice";
            const branch = extractBranchNumbers(value)[0];
            const isAllBranches = normalizeText(value).includes("toan bo");
            if (branch) label.classList.add(`branch-choice-${branch}`);
            if (isAllBranches) label.classList.add("branch-choice-all");
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.name = "current_branches";
            checkbox.value = value;
            const text = document.createElement("span");
            text.textContent = value;
            label.append(checkbox, text);
            return label;
        }));
    }

    function normalizeText(value) {
        return String(value || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/\u0111/gi, "d")
            .toLowerCase();
    }

    function setCurrentBranchChoices(value) {
        const selected = extractBranchNumbers(value);
        const isAllBranches = normalizeText(value).includes("toan bo");
        document.querySelectorAll('#currentBranchChoices input[name="current_branches"]').forEach((checkbox) => {
            if (checkbox.closest(".branch-choice-all")) {
                checkbox.checked = isAllBranches;
            } else {
                const branch = extractBranchNumbers(checkbox.value)[0];
                checkbox.checked = Boolean(branch && selected.includes(branch));
            }
        });
    }

    function renderBarChart(containerId, entries) {
        const container = document.getElementById(containerId);
        const maximum = Math.max(1, ...entries.map((entry) => entry.count));
        const rows = entries.map((entry, index) => {
            const row = document.createElement("div");
            row.className = "chart-row";
            row.setAttribute("role", "listitem");
            const label = document.createElement("span");
            label.className = "chart-row-label";
            label.textContent = entry.label;
            const value = document.createElement("strong");
            value.className = "chart-row-value";
            value.textContent = entry.count;
            const track = document.createElement("div");
            track.className = "chart-track";
            const fill = document.createElement("span");
            fill.className = "chart-bar-fill";
            const branch = extractBranchNumbers(entry.label)[0];
            if (branch) fill.classList.add(`chart-bar-branch-${branch}`);
            fill.style.transform = "scaleX(0)";
            fill.style.width = `${entry.count / maximum * 100}%`;
            fill.style.transitionDelay = `${index * 55}ms`;
            track.append(fill);
            row.append(label, track, value);
            return { row, fill };
        });
        container.replaceChildren(...rows.map(({ row }) => row));
        requestAnimationFrame(() => rows.forEach(({ fill }) => {
            fill.style.transform = "scaleX(1)";
        }));
    }

    function renderActivityChart(stats) {
        const active = Number(stats.activeRecords || 0);
        const inactive = Number(stats.inactiveRecords || 0);
        const total = active + inactive;
        const activeRate = total ? Math.round(active / total * 100) : 0;
        const chart = document.getElementById("activityChart");
        chart.style.setProperty("--active-angle", `${total ? active / total * 360 : 0}deg`);
        chart.setAttribute("aria-label", `Active: ${active}; Inactive: ${inactive}`);
        document.getElementById("activeRate").textContent = `${activeRate}%`;
        document.getElementById("activeCount").textContent = active;
        document.getElementById("inactiveCount").textContent = inactive;
    }

    function renderCapacity(capacity) {
        const total = Number(capacity.total || 0);
        const active = Number(capacity.active || 0);
        const remaining = Number(capacity.remaining || 0);
        const percentage = Number(capacity.percentage || 0);
        const overCapacity = Number(capacity.overCapacity || 0);
        const progress = document.getElementById("capacityProgress");
        const fill = document.getElementById("capacityProgressFill");
        document.getElementById("capacityTotal").textContent =
            `${active.toLocaleString("vi-VN")} / ${total.toLocaleString("vi-VN")}`;
        document.getElementById("capacitySummary").textContent = overCapacity
            ? `Đang vượt sức chứa tối đa ${overCapacity.toLocaleString("vi-VN")} thành viên (${percentage.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%).`
            : `Đã sử dụng ${percentage.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}% sức chứa · Còn ${remaining.toLocaleString("vi-VN")} chỗ trống.`;
        progress.setAttribute("aria-valuemax", String(total));
        progress.setAttribute("aria-valuenow", String(active));
        progress.setAttribute("aria-valuetext", `${active} trên ${total} chỗ`);
        fill.style.width = `${Math.min(100, Math.max(0, percentage))}%`;

        const rows = capacity.branches.map((branch) => {
            const row = document.createElement("div");
            row.className = "capacity-branch-row";
            row.setAttribute("role", "listitem");
            const label = document.createElement("span");
            label.className = "capacity-branch-label";
            label.textContent = branch.label;
            const track = document.createElement("div");
            track.className = "capacity-branch-track";
            const bar = document.createElement("span");
            bar.className = "capacity-branch-fill";
            const branchNumber = extractBranchNumbers(branch.label)[0];
            if (branchNumber) bar.classList.add(`branch-${branchNumber}`);
            bar.style.width = `${Math.min(100, Math.max(0, branch.percentage))}%`;
            track.append(bar);
            const count = document.createElement("strong");
            count.className = "capacity-branch-count";
            count.textContent = `${branch.active} / ${branch.maximum}`;
            const availability = document.createElement("span");
            availability.className = branch.overCapacity ? "capacity-overflow" : "capacity-available";
            availability.textContent = branch.overCapacity
                ? `Vượt ${branch.overCapacity}`
                : `Còn ${branch.remaining}`;
            row.append(label, track, count, availability);
            return row;
        });
        document.getElementById("capacityStats").replaceChildren(...rows);
    }

    function extractBranchNumbers(value) {
        return [...String(value || "").matchAll(/\bHAL\s*([1-6])\b/gi)]
            .map((match) => match[1])
            .filter((branch, index, branches) => branches.indexOf(branch) === index);
    }

    function isOutOfGuild(member) {
        return Number(member.left_guild) === 1;
    }

    function renderBranchCell(cell, value) {
        const branches = extractBranchNumbers(value);
        if (!branches.length) {
            cell.textContent = value || "";
            return;
        }
        branches.forEach((branch) => {
            const badge = document.createElement("span");
            badge.className = `branch-badge branch-badge-${branch}`;
            badge.textContent = `HAL ${branch}`;
            cell.append(badge);
        });
    }

    async function loadMembers() {
        const params = new URLSearchParams();
        const query = document.getElementById("memberSearch").value.trim();
        const branch = document.getElementById("branchFilter").value;
        const role = document.getElementById("roleFilter").value;
        const guildStatus = document.getElementById("guildStatusFilter").value;
        if (query) params.set("q", query);
        if (branch) params.set("branch", branch);
        if (role) params.set("role", role);
        const response = await request(`/api/members?${params}`);
        const members = response.members.filter((member) =>
            !guildStatus || (guildStatus === "out" ? isOutOfGuild(member) : !isOutOfGuild(member))
        );
        const body = document.getElementById("memberRows");
        body.replaceChildren(...members.map((member, index) => renderMember(member, index)));
        const countLabel = guildStatus === "out"
            ? "hồ sơ đã out quân đoàn"
            : guildStatus === "in" ? "hồ sơ đang ở quân đoàn" : "hồ sơ phù hợp";
        document.getElementById("memberCount").textContent =
            `${members.length} ${countLabel} · STT tự đánh lại theo bộ lọc`;
        document.getElementById("emptyMembers").hidden = members.length !== 0;
    }

    function renderMember(member, displayIndex) {
        const row = document.createElement("tr");
        const homeBranch = extractBranchNumbers(member.home_branch)[0];
        if (homeBranch) row.classList.add(`branch-row-${homeBranch}`);
        if (isOutOfGuild(member)) row.classList.add("member-row-out");
        const fields = ["serial_number", "full_name", "birth_year", "game_name",
            "home_branch", "current_branches", "role", "activity_status", "status", "column_1"];
        fields.forEach((field) => {
            const cell = document.createElement("td");
            if (field === "serial_number") {
                cell.textContent = String(displayIndex + 1);
            } else if (field === "home_branch" || field === "current_branches") {
                renderBranchCell(cell, member[field]);
            } else if (field === "activity_status") {
                const badge = document.createElement("span");
                badge.className = `activity-badge ${member.activity_status === "inactive" ? "inactive" : "active"}`;
                badge.textContent = member.activity_status === "inactive" ? "Inactive" : "Active";
                cell.append(badge);
                if (isOutOfGuild(member)) {
                    const outBadge = document.createElement("span");
                    outBadge.className = "activity-badge inactive";
                    outBadge.textContent = "Đã out";
                    cell.append(outBadge);
                }
            } else {
                cell.textContent = member[field] || "";
            }
            row.append(cell);
        });
        const actionsCell = document.createElement("td");
        actionsCell.className = "edit-column";
        actionsCell.hidden = !canEdit;
        if (canEdit) {
            const actions = document.createElement("div");
            actions.className = "member-row-actions";
            const edit = document.createElement("button");
            edit.type = "button";
            edit.textContent = "Sửa";
            edit.addEventListener("click", () => openMemberDialog(member));
            const remove = document.createElement("button");
            remove.type = "button";
            remove.textContent = "Xóa";
            remove.addEventListener("click", async () => {
                if (!window.confirm(`Xóa hồ sơ "${member.full_name || member.game_name}"?`)) return;
                try {
                    await request(`/api/members/${member.id}`, { method: "DELETE" });
                    await refreshData();
                    showMessage(workspaceMessage, "Đã xóa hồ sơ.");
                } catch (error) {
                    showMessage(workspaceMessage, error.message);
                }
            });
            actions.append(edit, remove);
            actionsCell.append(actions);
        }
        row.append(actionsCell);
        return row;
    }

    async function refreshData() {
        await Promise.all([loadDashboard(), loadMembers()]);
    }

    function openMemberDialog(member) {
        const form = document.getElementById("memberForm");
        form.reset();
        document.getElementById("memberFormMessage").hidden = true;
        document.getElementById("memberId").value = member ? member.id : "";
        document.getElementById("memberDialogTitle").textContent = member ? "Cập nhật thành viên" : "Thêm thành viên";
        if (member) {
            for (const [key, value] of Object.entries(member)) {
                if (key === "current_branches" || key === "left_guild") continue;
                if (form.elements.namedItem(key)) form.elements.namedItem(key).value = value || "";
            }
        }
        form.elements.namedItem("left_guild").checked = Boolean(member && Number(member.left_guild));
        setCurrentBranchChoices(member ? member.current_branches : "");
        memberDialog.showModal();
    }

    document.querySelectorAll("[data-password-toggle]").forEach((button) => {
        button.addEventListener("click", () => {
            const input = document.getElementById(button.dataset.passwordToggle);
            const visible = input.type === "password";
            input.type = visible ? "text" : "password";
            button.textContent = visible ? "Ẩn" : "Hiện";
            button.setAttribute("aria-label", visible ? "Ẩn mật khẩu" : "Hiện mật khẩu");
            button.setAttribute("aria-pressed", String(visible));
        });
    });

    document.getElementById("viewForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        loginMessage.hidden = true;
        const passwordInput = document.getElementById("viewPassword");
        if (!passwordInput.value.trim()) {
            showMessage(loginMessage, "Vui lòng nhập mật khẩu xem để mở dữ liệu.");
            passwordInput.focus();
            return;
        }
        try {
            const result = await request("/api/auth/view", {
                method: "POST",
                body: JSON.stringify({ password: passwordInput.value })
            });
            if (result.token) sessionStorage.setItem(SESSION_KEY, result.token);
            notifyMemberLogin();
            resetPasswordField("viewPassword");
            await enterWorkspace();
        } catch (error) {
            showMessage(loginMessage, error.message);
        }
    });

    document.getElementById("viewPassword").addEventListener("input", () => {
        loginMessage.hidden = true;
    });

    document.getElementById("editAccessButton").addEventListener("click", () => {
        document.getElementById("editAccessMessage").hidden = true;
        document.getElementById("editPassword").value = "";
        editAccessDialog.showModal();
    });

    document.getElementById("editAccessForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("editAccessMessage");
        message.hidden = true;
        const passwordInput = document.getElementById("editPassword");
        if (!passwordInput.value.trim()) {
            showMessage(message, "Vui lòng nhập mật khẩu chỉnh sửa.");
            passwordInput.focus();
            return;
        }
        try {
            const result = await request("/api/auth/edit", {
                method: "POST",
                body: JSON.stringify({ password: passwordInput.value })
            });
            if (result.token) editToken = result.token;
            resetPasswordField("editPassword");
            editAccessDialog.close();
            setEditMode(true);
            showMessage(workspaceMessage, "Đã bật chế độ chỉnh sửa.");
        } catch (error) {
            showMessage(message, error.message);
        }
    });

    document.getElementById("editPassword").addEventListener("input", () => {
        document.getElementById("editAccessMessage").hidden = true;
    });

    document.getElementById("logoutButton").addEventListener("click", async () => {
        try {
            await request("/api/auth/logout", { method: "POST", body: "{}" });
            sessionStorage.removeItem(SESSION_KEY);
            editToken = null;
            workspace.hidden = true;
            loginGate.hidden = false;
            setEditMode(false);
        } catch (error) {
            showMessage(workspaceMessage, error.message);
        }
    });

    document.getElementById("addMemberButton").addEventListener("click", () => openMemberDialog(null));
    document.getElementById("memberForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const message = document.getElementById("memberFormMessage");
        message.hidden = true;
        const values = Object.fromEntries(new FormData(form).entries());
        values.current_branches = [...form.querySelectorAll('input[name="current_branches"]:checked')]
            .map((checkbox) => checkbox.value)
            .join(", ");
        values.left_guild = form.elements.namedItem("left_guild").checked;
        const id = document.getElementById("memberId").value;
        try {
            await request(id ? `/api/members/${id}` : "/api/members", {
                method: id ? "PUT" : "POST",
                body: JSON.stringify(values)
            });
            memberDialog.close();
            await refreshData();
            showMessage(workspaceMessage, "Đã lưu thay đổi.");
        } catch (error) {
            showMessage(message, error.message);
        }
    });

    document.querySelectorAll("[data-close-dialog]").forEach((button) => {
        button.addEventListener("click", () => button.closest("dialog").close());
    });

    document.querySelectorAll(".members-tabs [data-tab]").forEach((button) => {
        button.addEventListener("click", () => {
            document.querySelectorAll(".members-tabs [data-tab]").forEach((tab) =>
                tab.setAttribute("aria-selected", String(tab === button))
            );
            document.querySelectorAll(".members-panel").forEach((panel) => { panel.hidden = true; });
            document.getElementById(`${button.dataset.tab}Panel`).hidden = false;
        });
    });

    document.getElementById("memberSearch").addEventListener("input", () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => loadMembers().catch((error) => showMessage(workspaceMessage, error.message)), 200);
    });
    document.getElementById("branchFilter").addEventListener("change", () =>
        loadMembers().catch((error) => showMessage(workspaceMessage, error.message)));
    document.getElementById("roleFilter").addEventListener("change", () =>
        loadMembers().catch((error) => showMessage(workspaceMessage, error.message)));
    document.getElementById("guildStatusFilter").addEventListener("change", () =>
        loadMembers().catch((error) => showMessage(workspaceMessage, error.message)));
    document.getElementById("currentBranchChoices").addEventListener("change", (event) => {
        const changed = event.target;
        if (!(changed instanceof HTMLInputElement) || changed.name !== "current_branches") return;
        const allBranches = document.querySelectorAll('#currentBranchChoices .branch-choice-all input');
        if (changed.checked && changed.closest(".branch-choice-all")) {
            document.querySelectorAll('#currentBranchChoices input[name="current_branches"]')
                .forEach((checkbox) => { if (checkbox !== changed) checkbox.checked = false; });
        } else if (changed.checked) {
            allBranches.forEach((checkbox) => { checkbox.checked = false; });
        }
    });
    document.querySelector("[data-refresh]").addEventListener("click", () =>
        refreshData().catch((error) => showMessage(workspaceMessage, error.message)));

    async function restoreViewSession() {
        const apiUrl = `${API_BASE}/api/session`;
        const apiOrigin = new URL(API_BASE || "/", window.location.href).origin;
        const token = sessionStorage.getItem(SESSION_KEY);
        const response = await fetch(apiUrl, {
            credentials: apiOrigin === window.location.origin ? "same-origin" : "omit",
            headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        if (response.status === 401) {
            sessionStorage.removeItem(SESSION_KEY);
            return;
        }
        let result;
        try {
            result = await response.json();
        } catch {
            throw new Error("Không đọc được phản hồi đăng nhập từ API.");
        }
        if (!response.ok) throw new Error(result.error || `Yêu cầu thất bại (${response.status}).`);
        if (result.token) sessionStorage.setItem(SESSION_KEY, result.token);
        loginGate.hidden = true;
        workspace.hidden = false;
        await Promise.all([loadDashboard(), loadReferences(), loadMembers()]);
        setEditMode(false);
    }

    restoreViewSession().catch((error) =>
        showMessage(workspace.hidden ? loginMessage : workspaceMessage, error.message));
})();
