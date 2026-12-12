"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { cellValue, getRows, loadWorkbook, rowHasContent } = require("./workbook-utils");
const { activityStatusFromNote, isOutOfGuildNote } = require("./activity-status");

function sqlText(value) {
    if (value === null || value === undefined) return "NULL";
    return `'${String(value).replace(/'/g, "''")}'`;
}

function insertStatements(table, columns, rows, chunkSize = 25) {
    const statements = [];
    for (let offset = 0; offset < rows.length; offset += chunkSize) {
        const chunk = rows.slice(offset, offset + chunkSize);
        const values = chunk.map((row) => `(${row.map(sqlText).join(", ")})`).join(",\n");
        statements.push(`INSERT INTO ${table} (${columns.join(", ")}) VALUES\n${values};`);
    }
    return statements;
}

async function main() {
    const args = process.argv.slice(2);
    const input = args.find((value) => !value.startsWith("--"));
    if (!input) {
        throw new Error("Usage: npm run d1:export -- <path-to-workbook.xlsx|Google-Sheets-URL>");
    }

    const workbook = await loadWorkbook(input);
    const requiredSheets = ["DASHBOARD", "HEX ALLIANCE", "HUONG_DAN", "DANH_MUC"];
    const missingSheets = requiredSheets.filter((name) =>
        !workbook.worksheets.some((sheet) => sheet.name === name)
    );
    if (missingSheets.length) {
        throw new Error(`Workbook is missing required sheets: ${missingSheets.join(", ")}`);
    }

    const timestamp = new Date().toISOString();
    const statements = [];
    const memberRows = [];
    const sheetRows = [];
    const sheetMetadata = [];
    const referenceRows = new Map();
    const sheetData = new Map();

    workbook.worksheets.forEach((worksheet, position) => {
        const rows = getRows(worksheet);
        sheetData.set(worksheet.name, rows);
        sheetMetadata.push([worksheet.name, position, timestamp]);
        rows.forEach((row, index) => {
            if (rowHasContent(row)) {
                sheetRows.push([worksheet.name, index + 1, JSON.stringify(row.map((value) => value ?? null))]);
            }
        });

        if (worksheet.name === "HEX ALLIANCE") {
            rows.slice(1).forEach((row, index) => {
                if (!rowHasContent(row.slice(1))) return;
                memberRows.push([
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
                    "{}",
                    timestamp,
                    timestamp
                ]);
            });
        }
    });

    const catalogRows = sheetData.get("DANH_MUC");
    catalogRows.forEach((row, index) => {
        [["branch", row[0]], ["current_branch", row[1]], ["role", row[2]]].forEach(([category, value]) => {
            const text = cellValue(value);
            if (text) referenceRows.set(`${category}\n${text}`, [category, text, index + 1]);
        });
    });

    statements.push("-- Import this file once, after applying the D1 migration.");
    statements.push("-- It inserts data without deleting or replacing existing member records.");
    statements.push(...insertStatements(
        "workbook_sheets",
        ["name", "position", "imported_at"],
        sheetMetadata,
        25
    ));
    statements.push(...insertStatements(
        "workbook_sheet_rows",
        ["sheet_name", "row_number", "cells_json"],
        sheetRows,
        20
    ));
    statements.push(...insertStatements(
        "members",
        ["source_row", "serial_number", "full_name", "birth_year", "game_name",
            "home_branch", "current_branches", "role", "status", "activity_status", "left_guild", "column_1",
            "extra_data_json", "created_at", "updated_at"],
        memberRows,
        20
    ));
    statements.push(...insertStatements(
        "reference_values",
        ["category", "value", "sort_order"],
        [...referenceRows.values()],
        25
    ).map((statement) => statement.replace("INSERT INTO reference_values", "INSERT OR IGNORE INTO reference_values")));
    statements.push(`
UPDATE members
SET activity_status = 'inactive'
WHERE lower(COALESCE(status, '')) LIKE '%off%'
   OR lower(COALESCE(status, '')) LIKE '%out qđ%'
   OR lower(COALESCE(status, '')) LIKE '%uot qđ%'
   OR lower(COALESCE(status, '')) LIKE '%out quân đoàn%'
   OR lower(COALESCE(status, '')) LIKE '%uot quân đoàn%'
   OR lower(COALESCE(status, '')) LIKE '%out gr%'
   OR lower(COALESCE(status, '')) LIKE '%uot gr%';`);
    statements.push(`
UPDATE members
SET left_guild = 1
WHERE lower(COALESCE(status, '')) LIKE '%out qđ%'
   OR lower(COALESCE(status, '')) LIKE '%uot qđ%'
   OR lower(COALESCE(status, '')) LIKE '%out quân đoàn%'
   OR lower(COALESCE(status, '')) LIKE '%uot quân đoàn%'
   OR lower(COALESCE(status, '')) LIKE '%out gr%'
   OR lower(COALESCE(status, '')) LIKE '%uot gr%';`);

    const outputPath = path.resolve("data", "cloudflare-seed.sql");
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, `${statements.join("\n\n")}\n`, { encoding: "utf8", flag: "wx" });
    console.log(`Prepared ${memberRows.length} member records from ${sheetMetadata.length} sheets.`);
    console.log(`Public import file created: ${outputPath}`);
    console.log(`Run once: npx wrangler d1 execute hex-alliance-db --remote --file "${path.relative(process.cwd(), outputPath)}"`);
}

main().catch((error) => {
    console.error(`D1 workbook export failed: ${error.message}`);
    process.exitCode = 1;
});
