"use strict";

const fs = require("node:fs");
const path = require("node:path");
const ExcelJS = require("exceljs");

function cellValue(value) {
    if (value === undefined || value === null) return "";
    if (typeof value === "object") {
        if (value.result !== undefined) return cellValue(value.result);
        if (Array.isArray(value.richText)) return value.richText.map((item) => item.text || "").join("");
        if (value.text !== undefined) return String(value.text);
        if (value.formula) return `=${value.formula}`;
    }
    return String(value).trim();
}

function rowHasContent(row) {
    return row.some((value) => value !== null && value !== undefined && String(value).trim() !== "");
}

function getRows(worksheet) {
    const rows = [];
    for (let rowNumber = 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
        const row = worksheet.getRow(rowNumber);
        const values = [];
        for (let columnNumber = 1; columnNumber <= worksheet.columnCount; columnNumber += 1) {
            const value = row.getCell(columnNumber).value;
            values.push(value === null || value === undefined ? null : cellValue(value));
        }
        rows.push(values);
    }
    return rows;
}

async function loadWorkbook(input) {
    const workbook = new ExcelJS.Workbook();
    if (!/^https?:\/\//i.test(input)) {
        const workbookPath = path.resolve(input);
        if (!fs.existsSync(workbookPath)) throw new Error(`Workbook not found: ${workbookPath}`);
        await workbook.xlsx.readFile(workbookPath);
        return workbook;
    }

    const parsed = new URL(input);
    if (parsed.protocol !== "https:" || parsed.hostname !== "docs.google.com") {
        throw new Error("Only HTTPS Google Sheets links are supported.");
    }
    const match = parsed.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (!match) throw new Error("The link is not a Google Sheets workbook URL.");
    const exportUrl = `https://docs.google.com/spreadsheets/d/${match[1]}/export?format=xlsx`;
    const response = await fetch(exportUrl, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Google Sheets export failed with HTTP ${response.status}.`);
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > 20 * 1024 * 1024) throw new Error("Workbook export exceeds the 20 MB import limit.");
    const content = Buffer.from(await response.arrayBuffer());
    if (content.length > 20 * 1024 * 1024) throw new Error("Workbook export exceeds the 20 MB import limit.");
    await workbook.xlsx.load(content);
    return workbook;
}

module.exports = { cellValue, getRows, loadWorkbook, rowHasContent };
