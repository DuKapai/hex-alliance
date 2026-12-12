"use strict";

(function () {
    function normalizeGuildGameName(name) {
        return name.replace(/HAL\u03df(?:[^\p{L}\p{N}]*HAL\u03df)*/giu, "HAL\u03df");
    }

    function displayGameName(member) {
        const name = member.game_name || "";
        if (!name || Number(member.renamed_for_guild) !== 1) return name;
        const normalized = normalizeGuildGameName(name);
        return /HAL\u03df/iu.test(normalized) ? normalized : `HAL\u03df ${normalized}`;
    }

    const gameNames = { normalizeGuildGameName, displayGameName };
    if (typeof module === "object" && module.exports) module.exports = gameNames;
    else globalThis.HALGameNames = gameNames;
})();
