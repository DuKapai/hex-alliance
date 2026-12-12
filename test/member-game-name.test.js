"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { normalizeGuildGameName, displayGameName } = require("../member-game-name");

test("guild names reuse decorated tags and collapse repeated tags without changing the name", () => {
    for (const [name, expected] of [
        ["Player\u2606", "HAL\u03df Player\u2606"],
        ["\u2605HAL\u03dfPlayer\u2606", "\u2605HAL\u03dfPlayer\u2606"],
        ["\u2605HAL\u03df\u2605HAL\u03df[t\u00ean]", "\u2605HAL\u03df[t\u00ean]"],
        ["\u2605hal\u03df \u2605HAL\u03df HAL\u03dfD\u0169ng\u2661", "\u2605HAL\u03dfD\u0169ng\u2661"],
        ["\u2726HAL\u03df\u2726HAL\u03df\u2726Name\u2726", "\u2726HAL\u03df\u2726Name\u2726"],
        ["HAL\u03df A\u2606B", "HAL\u03df A\u2606B"],
        ["", ""]
    ]) {
        const actual = displayGameName({ game_name: name, renamed_for_guild: 1 });
        assert.equal(actual, expected);
        assert.equal(displayGameName({ game_name: actual, renamed_for_guild: 1 }), expected);
    }
});

test("unchecked names stay untouched and normalization never adds a tag to the stored name", () => {
    const original = "\u2605HAL\u03df\u2605HAL\u03dfPlayer\u2606";
    assert.equal(displayGameName({ game_name: original, renamed_for_guild: 0 }), original);
    assert.equal(displayGameName({ game_name: "Player\u2606" }), "Player\u2606");
    assert.equal(normalizeGuildGameName("Player\u2606"), "Player\u2606");
    assert.equal(normalizeGuildGameName("HAL\u03df Name HAL\u03df"), "HAL\u03df Name HAL\u03df");
});
