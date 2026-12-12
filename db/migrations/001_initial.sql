CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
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

CREATE TABLE IF NOT EXISTS reference_values (
    category TEXT NOT NULL,
    value TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (category, value)
);

CREATE TABLE IF NOT EXISTS workbook_sheets (
    name TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workbook_sheet_rows (
    sheet_name TEXT NOT NULL REFERENCES workbook_sheets(name) ON DELETE CASCADE,
    row_number INTEGER NOT NULL,
    cells_json TEXT NOT NULL,
    PRIMARY KEY (sheet_name, row_number)
);

CREATE INDEX IF NOT EXISTS idx_members_branch ON members(home_branch);
CREATE INDEX IF NOT EXISTS idx_members_role ON members(role);

INSERT OR IGNORE INTO reference_values (category, value, sort_order) VALUES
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
