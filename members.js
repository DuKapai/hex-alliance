"use strict";

(function () {
    const loginGate = document.getElementById("loginGate");
    const workspace = document.getElementById("workspace");
    const loginMessage = document.getElementById("loginMessage");
    const workspaceMessage = document.getElementById("workspaceMessage");
    const editAccessDialog = document.getElementById("editAccessDialog");
    const memberDialog = document.getElementById("memberDialog");
    const deleteDialog = document.getElementById("deleteDialog");
    const API_BASE = String(window.HAL_API_BASE || "").replace(/\/$/, "");
    const SESSION_KEY = "hal-api-session";
    const MEMBER_LOGIN_KEY = "hal-member-login";
    const mobileQuery = window.matchMedia("(max-width: 700px)");
    const FILTER_IDS = ["branchFilter", "roleFilter", "guildStatusFilter"];
    const SVG_OPEN = '<svg class="hx-icon" viewBox="0 0 24 24" aria-hidden="true">';
    const COPY_ICON = `${SVG_OPEN}<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>`;
    const CHECK_ICON = `${SVG_OPEN}<path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;
    const CHEVRON_ICON = `${SVG_OPEN}<path d="m6 9 6 6 6-6"/></svg>`;
    const supportsPopover = typeof HTMLElement.prototype.showPopover === "function";
    const { normalizeGuildGameName, displayGameName } = window.HALGameNames;
    let canEdit = false;
    let editToken = null;
    let editingMember = null;
    let references = {};
    let roleOptions = { community: [], game: [], branches: [] };
    let roleCapacity;
    let debounceTimer;
    let toastTimer;
    let lastTouchEnd = 0;

    // Internal data is laid out for phones, so pinch and double-tap zoom stay disabled like on the main page.
    function preventPinchZoom(event) {
        if (event.touches && event.touches.length > 1) event.preventDefault();
    }
    document.addEventListener("touchstart", preventPinchZoom, { passive: false });
    document.addEventListener("touchmove", preventPinchZoom, { passive: false });
    ["gesturestart", "gesturechange", "gestureend"].forEach((name) => {
        document.addEventListener(name, (event) => event.preventDefault(), { passive: false });
    });
    document.addEventListener("touchend", (event) => {
        const now = Date.now();
        const interactive = event.target instanceof Element
            && event.target.closest("button, a, input, select, textarea, label, summary");
        if (!interactive && now - lastTouchEnd <= 300) event.preventDefault();
        lastTouchEnd = now;
    }, { passive: false });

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
            document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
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

    function showMessage(element, message, tone = "error") {
        element.textContent = message;
        element.classList.toggle("is-success", tone === "success");
        element.hidden = false;
        if (element === workspaceMessage) {
            clearTimeout(toastTimer);
            // On phones the workspace message is a floating toast, so it hides itself.
            if (mobileQuery.matches) toastTimer = setTimeout(() => { element.hidden = true; }, 3500);
        }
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
        await loadReferences();
        await Promise.all([loadDashboard(), loadMembers()]);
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
        roleCapacity = stats.roleCapacity;
        renderRoleCapacity();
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
        if (!response.roleOptions) {
            throw new Error("Backend chưa cập nhật phân quyền theo nhánh. Cần chạy migration và deploy API mới.");
        }
        roleOptions = response.roleOptions;
        const branchFilter = document.getElementById("branchFilter");
        branchFilter.replaceChildren(new Option("Tất cả chi nhánh", ""));
        (references.branch || []).forEach((value) => branchFilter.add(new Option(value, value)));
        fillRoleSelect(document.getElementById("roleFilter"), roleOptions.community, "Tất cả vai trò box");
        document.getElementById("roleFilter").add(new Option("Chưa xác nhận vai trò box", "unclassified"));
        fillSelect(document.querySelector('[name="home_branch"]'), references.branch || []);
        fillRoleSelect(document.querySelector('[name="community_role"]'), roleOptions.community);
        renderCurrentBranchChoices(references.current_branch || references.branch || []);
        createGameRoleFields();
        updateFilterState();
    }

    function fillRoleSelect(select, options, placeholder = "Chưa xác nhận") {
        select.replaceChildren(new Option(placeholder, ""));
        options.forEach((option) => select.add(new Option(
            option.value === "owner" ? `${option.label} — toàn bộ 6 HAL` : option.label, option.value
        )));
    }

    function roleLabel(options, value) {
        if (!value) return "Chưa xác nhận";
        const role = options.find((option) => option.value === value);
        if (!role) throw new Error("Vai trò không hợp lệ. Vui lòng tải lại dữ liệu.");
        return role.label;
    }

    function renderCommunityRole(container, member) {
        const stack = document.createElement("span");
        stack.className = "member-role-stack";
        container.append(stack);
        const text = document.createElement("span");
        text.textContent = roleLabel(roleOptions.community, member.community_role);
        stack.append(text);
        if (member.community_role === "owner" || (!member.community_role && member.role)) {
            const note = document.createElement("small");
            note.className = "member-role-legacy";
            note.textContent = member.community_role === "owner"
                ? "Quản lý toàn bộ 6 nhánh"
                : `Chức vụ cũ: ${member.role} · chưa phân loại`;
            stack.append(note);
        }
    }

    function renderGameRoles(container, member) {
        const stack = document.createElement("span");
        stack.className = "member-role-stack";
        container.append(stack);
        if (isOutOfGuild(member)) {
            stack.textContent = "Không áp dụng";
            return;
        }
        if (member.community_role === "owner") {
            stack.textContent = "Chủ quân đoàn — toàn bộ 6 HAL";
            return;
        }
        const assignments = member.game_roles || [];
        if (!assignments.length) {
            stack.textContent = "Chưa xác nhận quyền game";
            return;
        }
        const branchesByRole = new Map();
        assignments.forEach((assignment) => {
            if (!branchesByRole.has(assignment.role)) branchesByRole.set(assignment.role, []);
            branchesByRole.get(assignment.role).push(assignment.branch);
        });
        roleOptions.game.forEach((role) => {
            const branches = branchesByRole.get(role.value);
            if (!branches?.length) return;
            const line = document.createElement("span");
            line.className = "member-game-role-line";
            const label = document.createElement("span");
            label.className = "member-game-role-label";
            label.textContent = role.label;
            const badges = document.createElement("span");
            badges.className = "member-game-role-branches";
            branches.forEach((branch) => renderBranchCell(badges, branch));
            line.append(label, badges);
            stack.append(line);
        });
    }

    function renderRoleCapacity() {
        if (!roleCapacity) throw new Error("Không nhận được số suất quyền game từ API.");
        document.getElementById("communityOwnerCount").textContent =
            `Chủ quân đoàn đã xác nhận: ${roleCapacity.ownerCount}/${roleCapacity.ownerLimit} · quản lý toàn bộ 6 HAL`;
        document.getElementById("gameRoleCapacity").replaceChildren(...roleCapacity.branches.map((branch) => {
            const row = document.createElement("div");
            row.className = "game-role-capacity-row";
            const label = document.createElement("strong");
            label.textContent = branch.label;
            row.append(label);
            branch.roles.forEach((role) => {
                const count = document.createElement("span");
                count.textContent = `${role.label}: ${role.count}/${role.limit}`;
                row.append(count);
            });
            return row;
        }));
        updateGameRoleFields();
    }

    function createGameRoleFields() {
        const container = document.getElementById("memberGameRoles");
        if (container.childElementCount) return;
        roleOptions.branches.forEach((branch) => {
            const label = document.createElement("label");
            label.className = "member-game-role-field";
            const select = document.createElement("select");
            select.dataset.gameBranch = branch;
            fillRoleSelect(select, roleOptions.game);
            const hint = document.createElement("small");
            label.append(document.createTextNode(branch), select, hint);
            container.append(label);
            enhanceSelect(select);
        });
        updateGameRoleFields();
    }

    function updateGameRoleFields() {
        const form = document.getElementById("memberForm");
        const out = form.elements.namedItem("left_guild").checked;
        const owner = form.elements.namedItem("community_role").value === "owner";
        const choices = [...form.querySelectorAll('[name="current_branches"]:checked')];
        const branches = choices.some((choice) => choice.closest(".branch-choice-all"))
            ? roleOptions.branches
            : choices.flatMap((choice) => extractBranchNumbers(choice.value).map((branch) => `HAL ${branch}`));
        form.querySelectorAll("[data-game-branch]").forEach((select) => {
            const visible = !out && !owner && branches.includes(select.dataset.gameBranch);
            select.closest("label").hidden = !visible;
            select.disabled = !visible;
            if (!visible) select.value = "";
            const capacity = roleCapacity?.branches.find((branch) => branch.label === select.dataset.gameBranch);
            select.closest("label").querySelector("small").textContent = capacity
                ? capacity.roles.map((role) => `${role.label}: ${role.count}/${role.limit}`).join(" · ")
                : "";
        });
        document.getElementById("memberGameRoleLegend").textContent = owner
            ? "Chủ quân đoàn — toàn bộ 6 HAL" : "Quyền trong game — theo từng HAL";
        document.getElementById("memberLegacyRole").hidden = owner || !form.elements.namedItem("role").value;
        document.getElementById("memberGameRoleHint").textContent = out
            ? "Đã out: quyền game sẽ được bỏ khi lưu. Vai trò trong box được quản lý riêng."
            : owner ? "Quản lý toàn bộ 6 HAL, không cần chọn quyền từng nhánh. Chủ quân đoàn không chiếm suất Quyền chủ hoặc Kì cựu. Nếu đang giữ quyền từng nhánh, các suất đó sẽ được giải phóng khi lưu."
            : !branches.length ? "Chọn các quân đoàn đang tham gia ở phía trên để ghi nhận quyền game."
                : "Mỗi HAL: 1 Quyền chủ và 3 Kì cựu. Inactive vẫn giữ suất; chỉ bỏ quyền hoặc out mới nhả suất. Chưa xác nhận không có nghĩa là Thành viên.";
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

    function isInactiveMember(member) {
        return member.activity_status === "inactive" || isOutOfGuild(member);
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
        document.getElementById("memberCards")
            .replaceChildren(...members.map((member, index) => renderMemberCard(member, index)));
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
        row.classList.toggle("is-inactive", isInactiveMember(member));
        const fields = ["serial_number", "full_name", "birth_year", "game_name",
            "home_branch", "current_branches", "community_role", "game_roles", "activity_status", "status"];
        fields.forEach((field) => {
            const cell = document.createElement("td");
            if (field === "serial_number") {
                cell.textContent = String(displayIndex + 1);
            } else if (field === "home_branch" || field === "current_branches") {
                renderBranchCell(cell, member[field]);
            } else if (field === "activity_status") {
                cell.append(activityBadge(member));
            } else if (field === "community_role" || field === "game_roles") {
                cell.className = "member-role-cell";
                if (field === "community_role") renderCommunityRole(cell, member);
                else renderGameRoles(cell, member);
            } else if (field === "game_name" && member.game_name) {
                cell.append(gameNameWithCopy(member));
            } else {
                cell.textContent = member[field] || "";
                if (field === "full_name" || field === "status") cell.title = member[field] || "";
            }
            row.append(cell);
        });
        const actionsCell = document.createElement("td");
        actionsCell.className = "edit-column";
        actionsCell.hidden = !canEdit;
        if (canEdit) actionsCell.append(memberActions(member, "member-row-actions"));
        row.append(actionsCell);
        return row;
    }

    function activityBadge(member) {
        const inactive = isInactiveMember(member);
        const badge = document.createElement("span");
        badge.className = `activity-badge ${inactive ? "inactive" : "active"}`;
        badge.textContent = inactive ? "Inactive" : "Active";
        return badge;
    }

    // Game names often contain symbols that are hard to type, so every name gets a one-tap copy button.
    function gameNameWithCopy(member) {
        const gameName = displayGameName(member);
        const group = document.createElement("span");
        group.className = "member-game-name";
        const wrap = document.createElement("span");
        wrap.className = "game-name";
        const text = document.createElement("span");
        text.className = "game-name-text";
        text.textContent = gameName;
        text.title = gameName;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "copy-game-button";
        button.title = "Sao chép tên game";
        button.setAttribute("aria-label", `Sao chép tên game ${gameName}`);
        button.innerHTML = COPY_ICON;
        button.addEventListener("click", async (event) => {
            event.stopPropagation();
            if (!(await copyText(gameName))) {
                showMessage(workspaceMessage, "Không sao chép được. Hãy nhấn giữ vào tên game để sao chép thủ công.");
                return;
            }
            clearTimeout(button.copiedTimer);
            button.classList.add("is-copied");
            button.innerHTML = CHECK_ICON;
            button.title = "Đã sao chép";
            button.copiedTimer = setTimeout(() => {
                button.classList.remove("is-copied");
                button.innerHTML = COPY_ICON;
                button.title = "Sao chép tên game";
            }, 1600);
            if (mobileQuery.matches) showMessage(workspaceMessage, `Đã sao chép: ${gameName}`, "success");
        });
        wrap.append(text, button);
        group.append(wrap);
        if (Number(member.renamed_for_guild) === 1) {
            const note = document.createElement("small");
            note.className = "game-name-note";
            note.textContent = "Đã đổi tên theo quân đoàn";
            group.append(note);
        }
        return group;
    }

    async function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch {
                // Fall back to the legacy copy command below.
            }
        }
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px;pointer-events:none";
        document.body.append(area);
        area.select();
        area.setSelectionRange(0, text.length);
        let copied = false;
        try {
            copied = document.execCommand("copy");
        } catch {
            copied = false;
        }
        area.remove();
        return copied;
    }

    function memberActions(member, className) {
        const actions = document.createElement("div");
        actions.className = className;
        const edit = document.createElement("button");
        edit.type = "button";
        edit.textContent = "Sửa";
        edit.addEventListener("click", () => openMemberDialog(member));
        actions.append(edit);
        return actions;
    }

    function renderMemberCard(member, displayIndex) {
        const card = document.createElement("li");
        card.className = "member-card";
        const homeBranch = extractBranchNumbers(member.home_branch)[0];
        if (homeBranch) card.classList.add(`branch-row-${homeBranch}`);
        card.classList.toggle("is-inactive", isInactiveMember(member));

        const details = document.createElement("details");
        details.className = "member-card-details";
        details.setAttribute("name", "member-details");
        const head = document.createElement("summary");
        head.className = "member-card-head";
        const index = document.createElement("span");
        index.className = "member-card-index";
        index.textContent = String(displayIndex + 1);
        const title = document.createElement("span");
        title.className = "member-card-title";
        const name = document.createElement("strong");
        name.textContent = member.full_name || "Chưa có họ tên";
        const gameName = document.createElement("span");
        gameName.className = "member-card-game-name";
        gameName.textContent = displayGameName(member) || "Chưa có tên game";
        gameName.classList.toggle("is-missing", !member.game_name);
        title.append(name, gameName);
        const chevron = document.createElement("span");
        chevron.className = "member-card-chevron";
        chevron.setAttribute("aria-hidden", "true");
        chevron.innerHTML = CHEVRON_ICON;
        head.append(index, title, activityBadge(member), chevron);

        const content = document.createElement("div");
        content.className = "member-card-content";
        const meta = document.createElement("dl");
        meta.className = "member-card-meta";
        const addMeta = (label, render, wide = false) => {
            const item = document.createElement("div");
            if (wide) item.className = "wide";
            const term = document.createElement("dt");
            term.textContent = label;
            const detail = document.createElement("dd");
            render(detail);
            item.append(term, detail);
            meta.append(item);
        };
        addMeta("Họ tên", (detail) => { detail.textContent = member.full_name || "Chưa có họ tên"; }, true);
        addMeta("Tên game", (detail) => {
            if (member.game_name) detail.append(gameNameWithCopy(member));
            else detail.textContent = "Chưa có tên game";
        }, true);
        addMeta("Trực thuộc", (detail) => renderBranchCell(detail, member.home_branch || "—"));
        addMeta("Đang ở", (detail) => renderBranchCell(detail, member.current_branches || "—"));
        addMeta("Vai trò cộng đồng/box", (detail) => renderCommunityRole(detail, member), true);
        addMeta("Quyền trong game", (detail) => renderGameRoles(detail, member), true);
        addMeta("Năm sinh", (detail) => { detail.textContent = member.birth_year || "—"; });
        if (member.status) addMeta("Ghi chú", (detail) => { detail.textContent = member.status; }, true);

        content.append(meta);
        if (canEdit) content.append(memberActions(member, "member-card-actions"));
        details.append(head, content);
        card.append(details);
        return card;
    }

    async function refreshData() {
        await Promise.all([loadDashboard(), loadMembers()]);
    }

    function openMemberDialog(member) {
        const form = document.getElementById("memberForm");
        form.reset();
        editingMember = member;
        document.getElementById("memberDangerZone").hidden = !member;
        document.getElementById("memberFormMessage").hidden = true;
        document.getElementById("memberId").value = member ? member.id : "";
        // "Cột 1" is no longer shown, but its old value is kept so saving does not erase it.
        document.getElementById("memberColumn1").value = "";
        document.getElementById("memberLegacyRoleValue").value = member ? member.role || "" : "";
        const legacyRole = document.getElementById("memberLegacyRole");
        legacyRole.hidden = !member || !member.role;
        legacyRole.textContent = member && member.role
            ? `Chức vụ cũ (tham khảo): ${member.role}. Vai trò box và quyền game được lưu riêng.`
            : "";
        document.getElementById("memberDialogTitle").textContent = member ? "Cập nhật thành viên" : "Thêm thành viên";
        if (member) {
            for (const [key, value] of Object.entries(member)) {
                if (["current_branches", "left_guild", "renamed_for_guild", "game_roles"].includes(key)) continue;
                if (form.elements.namedItem(key)) form.elements.namedItem(key).value = value || "";
            }
        }
        form.elements.namedItem("left_guild").checked = Boolean(member && Number(member.left_guild));
        form.elements.namedItem("renamed_for_guild").checked = Boolean(member && Number(member.renamed_for_guild));
        syncGameNamePreview();
        document.getElementById("gameNameHint").hidden = true;
        setCurrentBranchChoices(member ? member.current_branches : "");
        form.querySelectorAll("[data-game-branch]").forEach((select) => {
            select.value = member?.game_roles?.find((role) => role.branch === select.dataset.gameBranch)?.role || "";
        });
        syncOutStatus();
        memberDialog.showModal();
    }

    // Leaving the guild always means Inactive, so the Active choice is locked while the box is ticked.
    function syncOutStatus() {
        const form = document.getElementById("memberForm");
        const out = form.elements.namedItem("left_guild").checked;
        const status = form.elements.namedItem("activity_status");
        status.querySelector('option[value="active"]').disabled = out;
        if (out) status.value = "inactive";
        status.closest("label").classList.toggle("is-locked", out);
        updateGameRoleFields();
    }

    function syncGameNamePreview() {
        const name = displayGameName({
            game_name: document.getElementById("memberGameName").value.trim(),
            renamed_for_guild: document.getElementById("renamedForGuild").checked
        });
        document.getElementById("gameNamePreview").textContent = `Tên hiển thị: ${name || "Chưa có tên game"}`;
    }

    function normalizeGameNameInput() {
        const input = document.getElementById("memberGameName");
        if (document.getElementById("renamedForGuild").checked) {
            const name = normalizeGuildGameName(input.value);
            if (input.value !== name) input.value = name;
        }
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
            showMessage(workspaceMessage, "Đã bật chế độ chỉnh sửa.", "success");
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

    document.getElementById("leftGuild").addEventListener("change", syncOutStatus);
    document.querySelector('[name="community_role"]').addEventListener("change", updateGameRoleFields);
    document.getElementById("renamedForGuild").addEventListener("change", () => {
        normalizeGameNameInput();
        syncGameNamePreview();
    });

    document.getElementById("pasteGameNameButton").addEventListener("click", async () => {
        const input = document.getElementById("memberGameName");
        const button = document.getElementById("pasteGameNameButton");
        const hint = document.getElementById("gameNameHint");
        const showHint = (text, tone) => {
            hint.textContent = text;
            hint.classList.toggle("is-success", tone === "success");
            hint.hidden = false;
        };
        let text;
        try {
            if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") throw new Error("unsupported");
            text = await navigator.clipboard.readText();
        } catch {
            input.focus();
            showHint("Trình duyệt chặn đọc bộ nhớ tạm. Hãy nhấn giữ vào ô Tên game rồi chọn Dán.");
            return;
        }
        text = String(text || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, input.maxLength > 0 ? input.maxLength : 500);
        if (!text) {
            input.focus();
            showHint("Bộ nhớ tạm đang trống. Hãy sao chép tên game trước.");
            return;
        }
        input.value = text;
        normalizeGameNameInput();
        input.dispatchEvent(new Event("input", { bubbles: true }));
        showHint("Đã dán tên game.", "success");
        clearTimeout(button.pastedTimer);
        button.classList.add("is-done");
        button.pastedTimer = setTimeout(() => {
            button.classList.remove("is-done");
            hint.hidden = true;
        }, 1800);
    });

    document.getElementById("memberGameName").addEventListener("input", (event) => {
        if (event.inputType === "insertFromPaste") normalizeGameNameInput();
        syncGameNamePreview();
        if (event.isTrusted) document.getElementById("gameNameHint").hidden = true;
    });

    document.getElementById("addMemberButton").addEventListener("click", () => openMemberDialog(null));
    document.getElementById("memberForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const message = document.getElementById("memberFormMessage");
        message.hidden = true;
        normalizeGameNameInput();
        const values = Object.fromEntries(new FormData(form).entries());
        values.current_branches = [...form.querySelectorAll('input[name="current_branches"]:checked')]
            .map((checkbox) => checkbox.value)
            .join(", ");
        values.left_guild = form.elements.namedItem("left_guild").checked;
        values.renamed_for_guild = form.elements.namedItem("renamed_for_guild").checked;
        values.game_roles = [...form.querySelectorAll("[data-game-branch]")]
            .filter((select) => !select.disabled && select.value)
            .map((select) => ({ branch: select.dataset.gameBranch, role: select.value }));
        if (values.left_guild) values.activity_status = "inactive";
        const id = document.getElementById("memberId").value;
        try {
            await request(id ? `/api/members/${id}` : "/api/members", {
                method: id ? "PUT" : "POST",
                body: JSON.stringify(values)
            });
            memberDialog.close();
            await refreshData();
            showMessage(workspaceMessage, "Đã lưu thay đổi.", "success");
        } catch (error) {
            showMessage(message, error.message);
        }
    });

    document.querySelectorAll("[data-close-dialog]").forEach((button) => {
        button.addEventListener("click", () => button.closest("dialog").close());
    });

    document.getElementById("deleteMemberButton").addEventListener("click", () => {
        if (!editingMember) return;
        document.getElementById("deleteMemberName").textContent =
            `"${editingMember.full_name || editingMember.game_name || "chưa đặt tên"}"`;
        document.getElementById("deleteMessage").hidden = true;
        resetPasswordField("deletePassword");
        deleteDialog.showModal();
        document.getElementById("deletePassword").focus();
    });

    // Deleting asks for the edit password again; the server re-verifies it and the fresh token performs the delete.
    document.getElementById("deleteForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!editingMember) return;
        const message = document.getElementById("deleteMessage");
        const passwordInput = document.getElementById("deletePassword");
        const submitButton = document.getElementById("confirmDeleteButton");
        message.hidden = true;
        if (!passwordInput.value.trim()) {
            showMessage(message, "Vui lòng nhập lại mật khẩu chỉnh sửa để xóa.");
            passwordInput.focus();
            return;
        }
        submitButton.disabled = true;
        try {
            const auth = await request("/api/auth/edit", {
                method: "POST",
                body: JSON.stringify({ password: passwordInput.value })
            });
            if (auth.token) editToken = auth.token;
            await request(`/api/members/${editingMember.id}`, { method: "DELETE" });
        } catch (error) {
            showMessage(message, error.message);
            passwordInput.select();
            return;
        } finally {
            submitButton.disabled = false;
        }
        deleteDialog.close();
        memberDialog.close();
        try {
            await refreshData();
            showMessage(workspaceMessage, "Đã xóa hồ sơ.", "success");
        } catch (error) {
            showMessage(workspaceMessage, error.message);
        }
    });

    document.getElementById("deletePassword").addEventListener("input", () => {
        document.getElementById("deleteMessage").hidden = true;
    });
    deleteDialog.addEventListener("close", () => resetPasswordField("deletePassword"));

    document.querySelectorAll(".members-tabs [data-tab]").forEach((button) => {
        button.addEventListener("click", () => {
            document.querySelectorAll(".members-tabs [data-tab]").forEach((tab) =>
                tab.setAttribute("aria-selected", String(tab === button))
            );
            document.querySelectorAll(".members-panel").forEach((panel) => { panel.hidden = true; });
            document.getElementById(`${button.dataset.tab}Panel`).hidden = false;
            if (mobileQuery.matches) window.scrollTo({ top: 0, behavior: "auto" });
        });
    });

    const memberFilters = document.getElementById("memberFilters");
    const filterToggle = document.getElementById("filterToggle");

    function updateFilterState() {
        const active = FILTER_IDS.filter((id) => {
            const select = document.getElementById(id);
            select.closest("label").classList.toggle("is-set", Boolean(select.value));
            return Boolean(select.value);
        }).length;
        const count = document.getElementById("filterCount");
        count.textContent = String(active);
        count.hidden = active === 0;
        filterToggle.classList.toggle("is-active", active > 0);
        document.getElementById("clearFilters").disabled = active === 0;
    }

    filterToggle.addEventListener("click", () => {
        const open = memberFilters.classList.toggle("is-open");
        filterToggle.setAttribute("aria-expanded", String(open));
    });

    document.getElementById("clearFilters").addEventListener("click", () => {
        FILTER_IDS.forEach((id) => { document.getElementById(id).value = ""; });
        updateFilterState();
        loadMembers().catch((error) => showMessage(workspaceMessage, error.message));
    });

    workspaceMessage.addEventListener("click", () => {
        if (mobileQuery.matches) workspaceMessage.hidden = true;
    });

    document.getElementById("memberSearch").addEventListener("input", () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => loadMembers().catch((error) => showMessage(workspaceMessage, error.message)), 200);
    });
    document.getElementById("memberSearch").addEventListener("keydown", (event) => {
        if (event.key === "Enter" && mobileQuery.matches) event.currentTarget.blur();
    });

    // iOS pins fixed bars to the layout viewport, so the tab bar floats mid-screen above the keyboard.
    const TEXT_ENTRY = 'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="hidden"]), textarea';
    function syncTypingState() {
        const active = document.activeElement;
        document.body.classList.toggle("is-typing", Boolean(mobileQuery.matches && active && active.matches(TEXT_ENTRY)));
    }
    document.addEventListener("focusin", syncTypingState);
    document.addEventListener("focusout", () => setTimeout(syncTypingState, 0));
    mobileQuery.addEventListener("change", syncTypingState);
    FILTER_IDS.forEach((id) => {
        document.getElementById(id).addEventListener("change", () => {
            updateFilterState();
            loadMembers().catch((error) => showMessage(workspaceMessage, error.message));
        });
    });
    updateFilterState();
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
        updateGameRoleFields();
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
        await loadReferences();
        await Promise.all([loadDashboard(), loadMembers()]);
        setEditMode(false);
    }

    // Native select popups ignore the page theme (white/blue system lists), so each select gets a themed
    // listbox: an anchored panel on desktop and a bottom sheet on phones. The hidden native select still
    // holds the value, submits with the form and fires change events, so the rest of the page is unchanged.
    let selectUid = 0;
    function enhanceSelect(select) {
        if (!supportsPopover || select.classList.contains("hx-native")) return;
        selectUid += 1;
        const uid = selectUid;
        const isFormSelect = Boolean(select.closest(".member-form-grid"));
        const label = select.closest("label");
        let labelText = label ? label.querySelector(".members-filter-label") : null;
        if (label && !labelText) {
            const textNode = [...label.childNodes].find((node) =>
                node.nodeType === Node.TEXT_NODE && node.textContent.trim());
            if (textNode) {
                labelText = document.createElement("span");
                labelText.className = "hx-select-label";
                labelText.textContent = textNode.textContent.trim();
                textNode.replaceWith(labelText);
            }
        }
        if (labelText && !labelText.id) labelText.id = `hxLabel${uid}`;

        const field = document.createElement("div");
        field.className = "hx-select";
        const trigger = document.createElement("button");
        trigger.type = "button";
        trigger.className = "hx-select-trigger";
        trigger.setAttribute("aria-haspopup", "listbox");
        trigger.setAttribute("aria-expanded", "false");
        const dot = document.createElement("span");
        dot.className = "hx-dot";
        dot.setAttribute("aria-hidden", "true");
        const valueText = document.createElement("span");
        valueText.className = "hx-select-value";
        valueText.id = `hxValue${uid}`;
        trigger.append(dot, valueText);
        trigger.insertAdjacentHTML("beforeend", CHEVRON_ICON);
        trigger.setAttribute("aria-labelledby", labelText ? `${labelText.id} ${valueText.id}` : valueText.id);
        field.append(trigger);
        select.after(field);
        select.classList.add("hx-native");
        select.tabIndex = -1;
        select.setAttribute("aria-hidden", "true");

        const pop = document.createElement("div");
        pop.className = "hx-select-pop";
        pop.setAttribute("popover", "auto");
        const head = document.createElement("div");
        head.className = "hx-select-head";
        head.textContent = labelText ? labelText.textContent : "";
        const list = document.createElement("div");
        list.className = "hx-select-list";
        list.id = `hxList${uid}`;
        list.setAttribute("role", "listbox");
        if (labelText) list.setAttribute("aria-labelledby", labelText.id);
        pop.append(head, list);
        trigger.setAttribute("aria-controls", list.id);
        // Inside a modal dialog everything outside it is inert, so the list must live in the dialog.
        const dialog = select.closest("dialog");
        (dialog || document.body).append(pop);
        trigger.popoverTargetElement = pop;

        const isOpen = () => pop.matches(":popover-open");
        const items = () => [...list.querySelectorAll(".hx-option")];
        const enabledItems = () => items().filter((item) => item.getAttribute("aria-disabled") !== "true");
        const branchOf = (option) => {
            const match = option ? /^HAL\s*([1-6])$/i.exec(option.text.trim()) : null;
            return match ? match[1] : "";
        };
        const paintDot = (element, option) => {
            const branch = branchOf(option);
            element.className = branch ? `hx-dot hx-branch-${branch}` : "hx-dot";
            element.hidden = !branch;
        };

        function updateTrigger() {
            trigger.disabled = select.disabled;
            const option = select.options[select.selectedIndex];
            valueText.textContent = option ? option.text : "";
            paintDot(dot, option);
            trigger.classList.toggle("is-placeholder", !option || (isFormSelect && option.value === ""));
            items().forEach((item) => {
                item.setAttribute("aria-selected", String(Number(item.dataset.index) === select.selectedIndex));
            });
        }

        function renderOptions() {
            list.replaceChildren(...[...select.options].map((option, index) => {
                const item = document.createElement("button");
                item.type = "button";
                item.className = "hx-option";
                item.tabIndex = -1;
                item.dataset.index = String(index);
                item.setAttribute("role", "option");
                if (option.disabled) item.setAttribute("aria-disabled", "true");
                if (isFormSelect && option.value === "") item.classList.add("is-placeholder");
                const optionDot = document.createElement("span");
                optionDot.setAttribute("aria-hidden", "true");
                paintDot(optionDot, option);
                const text = document.createElement("span");
                text.className = "hx-option-text";
                text.textContent = option.text;
                item.append(optionDot, text);
                item.insertAdjacentHTML("beforeend", CHECK_ICON);
                return item;
            }));
            updateTrigger();
        }

        function choose(index) {
            const option = select.options[index];
            if (!option || option.disabled) return;
            const changed = select.selectedIndex !== index;
            select.selectedIndex = index;
            pop.hidePopover();
            trigger.focus({ preventScroll: true });
            if (changed) {
                select.dispatchEvent(new Event("input", { bubbles: true }));
                select.dispatchEvent(new Event("change", { bubbles: true }));
            }
        }

        function place() {
            if (mobileQuery.matches) {
                pop.removeAttribute("style");
                return;
            }
            const rect = trigger.getBoundingClientRect();
            const gap = 6;
            const margin = 12;
            const below = window.innerHeight - rect.bottom - gap - margin;
            const above = rect.top - gap - margin;
            const wanted = Math.min(320, select.options.length * 42 + 12);
            const openUp = below < wanted && above > below;
            const width = Math.max(rect.width, 180);
            pop.style.width = `${width}px`;
            pop.style.left = `${Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))}px`;
            pop.style.maxHeight = `${Math.max(140, Math.min(320, openUp ? above : below))}px`;
            pop.style.top = openUp ? "auto" : `${rect.bottom + gap}px`;
            pop.style.bottom = openUp ? `${window.innerHeight - rect.top + gap}px` : "auto";
            pop.classList.toggle("is-up", openUp);
        }

        pop.addEventListener("beforetoggle", (event) => {
            if (event.newState === "open") place();
        });
        pop.addEventListener("toggle", (event) => {
            const open = event.newState === "open";
            trigger.setAttribute("aria-expanded", String(open));
            field.classList.toggle("is-open", open);
            const active = document.activeElement;
            if (open) {
                const target = list.querySelector('.hx-option[aria-selected="true"]:not([aria-disabled="true"])')
                    || enabledItems()[0];
                if (target) {
                    target.focus({ preventScroll: true });
                    target.scrollIntoView({ block: "nearest" });
                }
            } else if (!active || active === document.body || active === dialog || pop.contains(active)) {
                trigger.focus({ preventScroll: true });
            }
        });

        list.addEventListener("click", (event) => {
            const item = event.target instanceof Element ? event.target.closest(".hx-option") : null;
            if (item) choose(Number(item.dataset.index));
        });

        trigger.addEventListener("keydown", (event) => {
            if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !isOpen()) {
                event.preventDefault();
                pop.showPopover();
            }
        });

        let typed = "";
        let typedTimer;
        pop.addEventListener("keydown", (event) => {
            if (event.key === "Escape" || event.key === "Tab") {
                event.preventDefault();
                pop.hidePopover();
                trigger.focus({ preventScroll: true });
                return;
            }
            const choices = enabledItems();
            const current = choices.indexOf(document.activeElement);
            let next = null;
            if (event.key === "ArrowDown") next = choices[Math.min(choices.length - 1, current + 1)];
            else if (event.key === "ArrowUp") next = choices[Math.max(0, current - 1)];
            else if (event.key === "Home") next = choices[0];
            else if (event.key === "End") next = choices[choices.length - 1];
            else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
                typed += normalizeText(event.key);
                clearTimeout(typedTimer);
                typedTimer = setTimeout(() => { typed = ""; }, 700);
                const query = /^(.)\1+$/.test(typed) ? typed[0] : typed;
                const ordered = [...choices.slice(current + 1), ...choices.slice(0, current + 1)];
                next = ordered.find((item) => normalizeText(item.textContent).startsWith(query)) || null;
            }
            if (next) {
                event.preventDefault();
                next.focus({ preventScroll: true });
                next.scrollIntoView({ block: "nearest" });
            }
        });

        if (label) {
            label.addEventListener("click", (event) => {
                if (field.contains(event.target)) return;
                event.preventDefault();
                trigger.focus();
            });
        }
        if (dialog) dialog.addEventListener("close", () => { if (isOpen()) pop.hidePopover(); });
        window.addEventListener("scroll", (event) => {
            if (isOpen() && !mobileQuery.matches && !(event.target instanceof Node && pop.contains(event.target))) {
                pop.hidePopover();
            }
        }, { capture: true, passive: true });
        window.addEventListener("resize", () => { if (isOpen()) place(); });

        // Code elsewhere sets select.value / selectedIndex directly (no change event), so mirror those writes.
        ["value", "selectedIndex"].forEach((prop) => {
            const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
            Object.defineProperty(select, prop, {
                configurable: true,
                get() { return descriptor.get.call(this); },
                set(next) {
                    descriptor.set.call(this, next);
                    updateTrigger();
                }
            });
        });
        if (select.form) select.form.addEventListener("reset", () => setTimeout(updateTrigger, 0));
        new MutationObserver(renderOptions).observe(select, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["disabled", "label", "value"]
        });
        renderOptions();
    }

    document.querySelectorAll("select").forEach(enhanceSelect);

    restoreViewSession().catch((error) =>
        showMessage(workspace.hidden ? loginMessage : workspaceMessage, error.message));
})();
