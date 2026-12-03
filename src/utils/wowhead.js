/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Reads Wowhead links that players paste into bug reports, so a report says
// which quest, item or NPC it happened on and reports on the same one can be
// grouped. Only the pasted text is read. The bot never contacts Wowhead.

const TYPES = {
    quest: 'Quest', item: 'Item', npc: 'NPC', spell: 'Spell', zone: 'Zone',
    achievement: 'Achievement', object: 'Object', currency: 'Currency', faction: 'Faction',
};

// Covers www.wowhead.com/quest=1, the edition and language folders such as
// /classic/ or /de/mop-classic/, and the older classic.wowhead.com hosts.
const LINK_RE = new RegExp(
    String.raw`https?:\/\/((?:[a-z0-9-]+\.)?wowhead\.com)\/((?:[a-z0-9-]+\/){0,3})\??(` +
    Object.keys(TYPES).join('|') + String.raw`)=(\d{1,9})`,
    'gi',
);

const MAX_REFS = 5;

/**
 * Wowhead links in the text, one per thing, in the order they appear.
 * @returns {{ type: string, id: number, url: string }[]}
 */
function findWowheadRefs(text, max = MAX_REFS) {
    const refs = [];
    const seen = new Set();
    for (const m of String(text || '').matchAll(LINK_RE)) {
        const type = m[3].toLowerCase();
        const id = Number(m[4]);
        const key = `${type}:${id}`;
        if (!id || seen.has(key)) continue;
        seen.add(key);
        // Rebuilt from the parts so tracking junk after the id is dropped.
        refs.push({ type, id, url: `https://${m[1].toLowerCase()}/${m[2].toLowerCase()}${type}=${id}` });
        if (refs.length >= max) break;
    }
    return refs;
}

function refLabel(ref) {
    return `${TYPES[ref.type] || ref.type} ${ref.id}`;
}

/** Whether two ref lists name the same thing, and which one. */
function sharedRef(a, b) {
    return (a || []).find(x => (b || []).some(y => y.type === x.type && y.id === x.id)) || null;
}

module.exports = { TYPES, MAX_REFS, findWowheadRefs, refLabel, sharedRef };
