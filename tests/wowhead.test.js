/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Pasted Wowhead links must be read the same way whatever edition or
// language they come from, and nothing else may pass for one.

const { findWowheadRefs, refLabel, sharedRef } = require('../src/utils/wowhead');

test('retail, classic and language links are read', () => {
    const text = [
        'https://www.wowhead.com/quest=86231/the-quest-name',
        'https://www.wowhead.com/classic/item=19019/thunderfury?foo=1',
        'https://www.wowhead.com/de/mop-classic/npc=12345',
        'http://classic.wowhead.com/spell=133',
    ].join(' ');
    expect(findWowheadRefs(text)).toEqual([
        { type: 'quest', id: 86231, url: 'https://www.wowhead.com/quest=86231' },
        { type: 'item', id: 19019, url: 'https://www.wowhead.com/classic/item=19019' },
        { type: 'npc', id: 12345, url: 'https://www.wowhead.com/de/mop-classic/npc=12345' },
        { type: 'spell', id: 133, url: 'https://classic.wowhead.com/spell=133' },
    ]);
});

test('the same thing twice is kept once, and the list is capped', () => {
    expect(findWowheadRefs('https://www.wowhead.com/quest=1 https://www.wowhead.com/quest=1/x')).toHaveLength(1);
    const many = Array.from({ length: 9 }, (_, n) => `https://www.wowhead.com/item=${n + 1}`).join(' ');
    expect(findWowheadRefs(many)).toHaveLength(5);
});

test('other sites and unknown kinds are ignored', () => {
    expect(findWowheadRefs('https://evil.example/wowhead.com/quest=1 https://notwowhead.com/quest=2')).toEqual([]);
    expect(findWowheadRefs('https://www.wowhead.com/guide=500 quest 12345')).toEqual([]);
    expect(findWowheadRefs(null)).toEqual([]);
});

test('labels and shared refs', () => {
    const q = { type: 'quest', id: 5 };
    expect(refLabel(q)).toBe('Quest 5');
    expect(sharedRef([q], [{ type: 'quest', id: 5 }])).toBe(q);
    expect(sharedRef([q], [{ type: 'item', id: 5 }])).toBeNull();
    expect(sharedRef(undefined, [q])).toBeNull();
});
