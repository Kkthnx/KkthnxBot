/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// /purge leaves pinned posts alone, and /massban always gets a reply Discord
// will accept, however many IDs failed.

jest.mock('../src/utils/moderationManager', () => ({
    snapshotPurge: jest.fn(async () => {}),
    blockReason: jest.fn(),
    tryRecordInfraction: jest.fn(),
    auditReason: jest.fn(),
}));

const purge = require('../src/commands/moderation/purge');
const { massbanSummary } = require('../src/commands/moderation/massban');

test('purge skips pinned messages', async () => {
    const now = Date.now();
    const msgs = [
        { id: '1', pinned: false, createdTimestamp: now, author: { id: 'a' } },
        { id: '2', pinned: true, createdTimestamp: now, author: { id: 'a' } },
        { id: '3', pinned: false, createdTimestamp: now, author: { id: 'b' } },
    ];
    const bulkDelete = jest.fn(async (targets) => new Map(targets.map(m => [m.id, m])));
    const interaction = {
        options: { getInteger: () => 3, getUser: () => null },
        deferReply: jest.fn(async () => {}),
        editReply: jest.fn(async () => {}),
        channel: { messages: { fetch: async () => new Map(msgs.map(m => [m.id, m])) }, bulkDelete },
        guild: {}, user: {},
    };
    await purge.execute(interaction);
    expect(bulkDelete.mock.calls[0][0].map(m => m.id)).toEqual(['1', '3']);
    expect(interaction.editReply.mock.calls[0][0]).toMatch(/Pinned messages/);
});

describe('massbanSummary', () => {
    test('lists every failure when it fits', () => {
        expect(massbanSummary(['1'], ['2 (gone)', '3 (gone)'])).toBe('🔨 Mass-ban done: **1** banned, **2** failed.\nFailed: 2 (gone), 3 (gone)');
    });

    test('stays under Discord\'s 2000 character limit and says how many were left out', () => {
        const failed = Array.from({ length: 25 }, (_, n) => `${100000000000000000 + n} (${'x'.repeat(100)})`);
        const text = massbanSummary([], failed);
        expect(text.length).toBeLessThanOrEqual(2000);
        expect(text).toMatch(/and \d+ more$/);
    });
});
