"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
require("dotenv").config();

const dbPath = path.resolve(process.env.HAL_DB_PATH || "data/hex-alliance.sqlite");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("foreign_keys = ON");

try {
    const migrationDir = path.join(__dirname, "..", "db", "migrations");
    const files = fs.readdirSync(migrationDir).filter((file) => file.endsWith(".sql")).sort();

    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
    const applied = db.prepare("SELECT version FROM schema_migrations");
    const markApplied = db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)");

    for (const file of files) {
        const alreadyApplied = applied.all().some((row) => row.version === file);
        if (alreadyApplied) continue;

        const sql = fs.readFileSync(path.join(migrationDir, file), "utf8");
        db.transaction(() => {
            db.exec(sql);
            markApplied.run(file, new Date().toISOString());
        })();
        console.log(`Applied migration ${file}`);
    }

    console.log(`Database ready: ${dbPath}`);
} finally {
    db.close();
}
