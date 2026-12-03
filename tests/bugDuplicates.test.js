/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { rankSimilar, promptWithDuplicates } = require('../src/utils/bugReportManager');

const OPEN = [
    { number: 4, threadId: '700000000000000004', summary: 'Need greed pass buttons on the loot roll frame cannot be clicked' },
    { number: 7, threadId: '700000000000000007', summary: 'Bags do not show new items after looting' },
    { number: 9, threadId: '700000000000000009', summary: 'Minimap clock overlaps the calendar button' },
];

describe('duplicate bug check', () => {
    test('finds the loot roll report from a differently worded summary', () => {
        const found = rankSimilar('cant click need or greed on loot rolls in a group', OPEN);
        expect(found.map(r => r.number)).toEqual([4]);
    });

    test('one shared word is not enough', () => {
        expect(rankSimilar('bags are too small', OPEN)).toEqual([]);
    });

    test('unrelated summaries match nothing', () => {
        expect(rankSimilar('nameplate font is blurry on 4k', OPEN)).toEqual([]);
    });

    test('the prompt links the matches and stays plain without them', () => {
        expect(promptWithDuplicates([OPEN[0]])).toContain('Bug #4, <#700000000000000004>');
        expect(promptWithDuplicates([])).not.toContain('look similar');
    });
});
