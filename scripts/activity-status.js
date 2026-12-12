"use strict";

function normalizeNote(value) {
    return String(value || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\u0111/gi, "d")
        .toLowerCase();
}

function activityStatusFromNote(value) {
    const status = normalizeNote(value);
    const explicitlyInactive = /\boff\b/.test(status) || isOutOfGuildNote(value);
    return explicitlyInactive ? "inactive" : "active";
}

function isOutOfGuildNote(value) {
    const status = normalizeNote(value);
    return /\b(?:out|uot)\b.{0,40}\b(?:qd|quan doan|gr|group)\b|\b(?:qd|quan doan|gr|group)\b.{0,40}\b(?:out|uot)\b/.test(status);
}

module.exports = { activityStatusFromNote, isOutOfGuildNote };
