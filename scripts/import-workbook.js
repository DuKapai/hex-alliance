"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const { cellValue, getRows, loadWorkbook, rowHasContent } = require("./workbook-utils");
const { activityStatusFromNote, isOutOfGuildNote } = require("./activity-status");
require("dotenv").config();

function insertReference(db, category, value, order) {
    const normalized = cellValue(value);
    if (!normalized) return;
    db.prepare(
        "INSERT OR IGNORE INTO reference_values (category, value, sort_order) VALUES (?, ?, ?)"
    ).run(category, normalized, order);
}

async function main() {
    const args = process.argv.slice(2);
    const replaceExisting = args.includes("--replace");
    const input = args.find((argument) => argument !== "--replace");
    if (!input) {
        throw new Error("Usage: npm run db:import -- <path-to-workbook.xlsx|Google-Sheets-URL> [--replace]");
    }

    const workbook = await loadWorkbook(input);
    const sheetNames = workbook.worksheets.map((sheet) => sheet.name);
    const requiredSheets = ["DASHBOARD", "HEX ALLIANCE", "HUONG_DAN", "DANH_MUC"];
    const missingSheets = requiredSheets.filter((name) => !sheetNames.includes(name));
    if (missingSheets.length) throw new Error(`Workbook is missing required sheets: ${missingSheets.join(", ")}`);

    const sheets = new Map(workbook.worksheets.map((sheet) => [sheet.name, getRows(sheet)]));
    const dbPath = path.resolve(process.env.HAL_DB_PATH || "data/hex-alliance.sqlite");
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new Database(dbPath);
    db.pragma("foreign_keys = ON");
    const existingMembers = db.prepare("SELECT COUNT(*) AS count FROM members").get().count;
    if (existingMembers > 0 && !replaceExisting) {
        db.close();
        throw new Error(
            `Database already contains ${existingMembers} members. Back up the database, then add --replace to overwrite it.`
        );
    }
    const timestamp = new Date().toISOString();
    const insertSheet = db.prepare(
        "INSERT INTO workbook_sheets (name, position, imported_at) VALUES (?, ?, ?)"
    );
    const insertRow = db.prepare(
        "INSERT INTO workbook_sheet_rows (sheet_name, row_number, cells_json) VALUES (?, ?, ?)"
    );
    const insertMember = db.prepare(`
        INSERT INTO members (
            source_row, serial_number, full_name, birth_year, game_name,
            home_branch, current_branches, role, status, activity_status, left_guild, column_1,
            extra_data_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    try {
        const result = db.transaction(() => {
            db.prepare("DELETE FROM workbook_sheet_rows").run();
            db.prepare("DELETE FROM workbook_sheets").run();
            db.prepare("DELETE FROM members").run();
            db.prepare("DELETE FROM reference_values").run();

            sheetNames.forEach((name, position) => {
                insertSheet.run(name, position, timestamp);
                const rows = sheets.get(name);
                rows.forEach((row, index) => {
                    if (rowHasContent(row)) {
                        insertRow.run(name, index + 1, JSON.stringify(row.map((value) => value ?? null)));
                    }
                });

                if (name === "HEX ALLIANCE") {
                    const headers = rows[0] || [];
                    const extraHeaderNames = headers.slice(9);
                    rows.slice(1).forEach((row, index) => {
                        if (!rowHasContent(row.slice(1))) return;
                        const extra = {};
                        extraHeaderNames.forEach((header, extraIndex) => {
                            const value = row[extraIndex + 9];
                            if (header !== null && header !== undefined && value !== null && value !== undefined) {
                                extra[cellValue(header)] = value;
                            }
                        });
                        insertMember.run(
                            index + 2,
                            cellValue(row[0]),
                            cellValue(row[1]),
                            cellValue(row[2]),
                            cellValue(row[3]),
                            cellValue(row[4]),
                            cellValue(row[5]),
                            cellValue(row[6]),
                            cellValue(row[7]),
                            activityStatusFromNote(cellValue(row[7])),
                            isOutOfGuildNote(cellValue(row[7])) ? 1 : 0,
                            cellValue(row[8]),
                            JSON.stringify(extra),
                            timestamp,
                            timestamp
                        );
                    });
                }
            });

            const catalog = sheets.get("DANH_MUC");
                catalog.forEach((row, index) => {
                    insertReference(db, "branch", row[0], index + 1);
                    insertReference(db, "current_branch", row[1], index + 1);
                    insertReference(db, "role", row[2], index + 1);
                });

            return {
                sheets: sheetNames.map((name) => ({
                        name,
                        rows: db.prepare("SELECT COUNT(*) AS count FROM workbook_sheet_rows WHERE sheet_name = ?").get(name).count
                })),
                members: db.prepare("SELECT COUNT(*) AS count FROM members").get().count
            };
        })();

        console.log(`Imported ${result.members} member records from ${result.sheets.length} sheets.`);
        result.sheets.forEach((sheet) => console.log(`- ${sheet.name}: ${sheet.rows} non-empty rows`));
        console.log(`Database: ${dbPath}`);
    } finally {
        db.close();
    }
}

main().catch((error) => {
    console.error(`Workbook import failed: ${error.message}`);
    process.exitCode = 1;
});
