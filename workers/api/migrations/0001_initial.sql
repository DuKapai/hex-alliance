CREATE TABLE members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_row INTEGER UNIQUE,
    serial_number TEXT NOT NULL DEFAULT '',
    full_name TEXT NOT NULL DEFAULT '',
    birth_year TEXT NOT NULL DEFAULT '',
    game_name TEXT NOT NULL DEFAULT '',
    home_branch TEXT NOT NULL DEFAULT '',
    current_branches TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    column_1 TEXT NOT NULL DEFAULT '',
    extra_data_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE reference_values (
    category TEXT NOT NULL,
    value TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (category, value)
);

CREATE TABLE workbook_sheets (
    name TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    imported_at TEXT NOT NULL
);

CREATE TABLE workbook_sheet_rows (
    sheet_name TEXT NOT NULL REFERENCES workbook_sheets(name) ON DELETE CASCADE,
    row_number INTEGER NOT NULL,
    cells_json TEXT NOT NULL,
    PRIMARY KEY (sheet_name, row_number)
);

CREATE TABLE login_attempts (
    attempt_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    window_started_at INTEGER NOT NULL,
    blocked_until INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (attempt_key, kind)
);

CREATE INDEX idx_members_branch ON members(home_branch);
CREATE INDEX idx_members_role ON members(role);

INSERT INTO reference_values (category, value, sort_order) VALUES
    ('branch', 'HAL 1', 1),
    ('branch', 'HAL 2', 2),
    ('branch', 'HAL 3', 3),
    ('branch', 'HAL 4', 4),
    ('branch', 'HAL 5', 5),
    ('branch', 'HAL 6', 6),
    ('current_branch', 'HAL 1', 1),
    ('current_branch', 'HAL 2', 2),
    ('current_branch', 'HAL 3', 3),
    ('current_branch', 'HAL 4', 4),
    ('current_branch', 'HAL 5', 5),
    ('current_branch', 'HAL 6', 6),
    ('current_branch', 'Toàn bộ các chi nhánh HAL', 7),
    ('role', 'Chủ quân đoàn', 1),
    ('role', 'Quyền chủ quân đoàn', 2),
    ('role', 'Kì cựu', 3),
    ('role', 'Nhà tài trợ', 4),
    ('role', 'Thành viên', 5);
