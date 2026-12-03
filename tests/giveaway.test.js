/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { pickWinners, drawPresentWinners, drawRerollWinners } = require('../src/utils/giveawayManager');

describe('pickWinners', () => {
    const entries = ['a', 'b', 'c', 'd', 'e'];

    test('returns the requested number of winners', () => {
        expect(pickWinners(entries, 3)).toHaveLength(3);
    });

    test('never returns more winners than entries', () => {
        expect(pickWinners(['a', 'b'], 5)).toHaveLength(2);
    });

    test('winners are unique and drawn from the pool', () => {
        const winners = pickWinners(entries, 5);
        expect(new Set(winners).size).toBe(winners.length);
        for (const w of winners) expect(entries).toContain(w);
    });

    test('deduplicates entries before drawing', () => {
        expect(pickWinners(['a', 'a', 'a'], 3)).toEqual(['a']);
    });

    test('handles empty pool and non-positive counts', () => {
        expect(pickWinners([], 3)).toEqual([]);
        expect(pickWinners(entries, 0)).toEqual([]);
    });

    test('uses the injected rng deterministically', () => {
        // rng always 0 -> Fisher-Yates swaps each i with index 0.
        const winners = pickWinners(['a', 'b', 'c'], 2, () => 0);
        expect(winners).toHaveLength(2);
        expect(new Set(winners).size).toBe(2);
    });
});

describe('drawRerollWinners', () => {
    test('leaves the previous winners out while others entered', async () => {
        for (let i = 0; i < 20; i += 1) {
            const winners = await drawRerollWinners(null, ['a', 'b', 'c'], ['a'], 1);
            expect(winners).toHaveLength(1);
            expect(winners[0]).not.toBe('a');
        }
    });

    test('draws from everyone when only previous winners entered', async () => {
        expect(await drawRerollWinners(null, ['a'], ['a'], 1)).toEqual(['a']);
    });

    test('returns fewer winners rather than repeating one', async () => {
        expect(await drawRerollWinners(null, ['a', 'b', 'c'], ['a', 'b'], 2)).toEqual(['c']);
    });

    test('falls back to previous winners when every other entrant left', async () => {
        const guild = makeGuild({ present: ['a'], gone: ['b', 'c'] });
        expect(await drawRerollWinners(guild, ['a', 'b', 'c'], ['a'], 1)).toEqual(['a']);
    });
});

// A guild where `present` are members (some cached, some only via fetch),
// everyone else answers Unknown Member, and `flaky` fail with an unrelated error.
function makeGuild({ present = [], flaky = [], cached = [] } = {}) {
    const fetch = jest.fn(async (id) => {
        if (present.includes(id)) return { id };
        const err = new Error(flaky.includes(id) ? 'rate limited' : 'Unknown Member');
        err.code = flaky.includes(id) ? 0 : 10007;
        throw err;
    });
    return { id: 'g1', members: { cache: new Set(cached), fetch } };
}

describe('drawPresentWinners', () => {
    test('skips entrants who left the server', async () => {
        const guild = makeGuild({ present: ['b'], gone: ['a', 'c'] });
        for (let i = 0; i < 10; i += 1) {
            expect(await drawPresentWinners(guild, ['a', 'b', 'c'], 1)).toEqual(['b']);
        }
    });

    test('returns nobody when every entrant left', async () => {
        const guild = makeGuild({ gone: ['a', 'b'] });
        expect(await drawPresentWinners(guild, ['a', 'b'], 2)).toEqual([]);
    });

    test('keeps an entrant whose check failed for another reason', async () => {
        const guild = makeGuild({ flaky: ['a'] });
        expect(await drawPresentWinners(guild, ['a'], 1)).toEqual(['a']);
    });

    test('cached members need no lookup, and the walk stops once enough are found', async () => {
        const guild = makeGuild({ cached: ['a', 'b', 'c'] });
        expect(await drawPresentWinners(guild, ['a', 'b', 'c'], 2)).toHaveLength(2);
        expect(guild.members.fetch).not.toHaveBeenCalled();

        const uncached = makeGuild({ present: ['a', 'b', 'c'] });
        await drawPresentWinners(uncached, ['a', 'b', 'c'], 1);
        expect(uncached.members.fetch).toHaveBeenCalledTimes(1);
    });
});
