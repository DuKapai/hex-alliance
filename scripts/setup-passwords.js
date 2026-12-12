"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function readHidden(prompt) {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
        throw new Error("Run this command in an interactive terminal to set passwords safely.");
    }

    return new Promise((resolve, reject) => {
        const input = process.stdin;
        let value = "";
        process.stdout.write(prompt);
        input.setRawMode(true);
        input.resume();
        input.setEncoding("utf8");

        function finish(error) {
            input.removeListener("data", onData);
            input.setRawMode(false);
            input.pause();
            process.stdout.write("\n");
            if (error) reject(error);
            else resolve(value);
        }

        function onData(chunk) {
            for (const character of chunk) {
                if (character === "\u0003") return finish(new Error("Password setup cancelled."));
                if (character === "\r" || character === "\n") return finish();
                if (character === "\u007f" || character === "\b") {
                    value = value.slice(0, -1);
                } else if (character >= " ") {
                    value += character;
                }
            }
        }

        input.on("data", onData);
    });
}

function passwordHash(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, 64);
    return `${salt.toString("base64url")}:${hash.toString("base64url")}`;
}

async function main() {
    const viewPassword = await readHidden("Mật khẩu xem bảng: ");
    const editPassword = await readHidden("Mật khẩu kích hoạt chỉnh sửa: ");
    if (viewPassword.length < 8 || editPassword.length < 8) {
        throw new Error("Mỗi mật khẩu phải có ít nhất 8 ký tự.");
    }
    if (viewPassword === editPassword) {
        throw new Error("Mật khẩu xem và mật khẩu chỉnh sửa phải khác nhau.");
    }

    const envPath = path.resolve(".env");
    const sessionSecret = crypto.randomBytes(32).toString("base64url");
    const content = [
        "PORT=3000",
        "NODE_ENV=development",
        `SESSION_SECRET=${sessionSecret}`,
        `VIEW_PASSWORD_HASH=${passwordHash(viewPassword)}`,
        `EDIT_PASSWORD_HASH=${passwordHash(editPassword)}`,
        "HAL_DB_PATH=data/hex-alliance.sqlite",
        ""
    ].join("\n");
    fs.writeFileSync(envPath, content, { mode: 0o600 });
    console.log(`Password hashes saved to ${envPath}. Keep this file private.`);
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
