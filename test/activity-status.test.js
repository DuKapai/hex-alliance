"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { activityStatusFromNote, isOutOfGuildNote } = require("../scripts/activity-status");

test("activity status preserves active notes and marks explicit out or off notes inactive", () => {
    assert.equal(activityStatusFromNote("bận học, ít onl"), "active");
    assert.equal(activityStatusFromNote("đã bán acc"), "active");
    assert.equal(activityStatusFromNote("đã out quân đoàn"), "inactive");
    assert.equal(activityStatusFromNote("uot qđ, uot box"), "inactive");
    assert.equal(activityStatusFromNote("tạm off"), "inactive");
    assert.equal(isOutOfGuildNote("đã out quân đoàn"), true);
    assert.equal(isOutOfGuildNote("tạm off"), false);
});
