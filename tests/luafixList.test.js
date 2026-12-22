/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// /luafix list promises every linked fix, so none may be cut off.

jest.mock('../src/database/TagSchema', () => ({}));
jest.mock('../src/utils/guildConfigCache', () => ({ getOrCreateGuildConfig: jest.fn(), invalidateGuildConfig: jest.fn() }));

const { MessageFlags } = require('discord.js');
const { getOrCreateGuildConfig } = require('../src/utils/guildConfigCache');
const luafix = require('../src/commands/support/luafix');

test('a full list is split over messages with every fix in it', async () => {
    const luaFixes = Array.from({ length: 50 }, (_, i) => ({ match: `${i}-`.padEnd(120, 'm'), tag: `tag${i}` }));
    getOrCreateGuildConfig.mockResolvedValue({ luaFixes });
    const i = { guild: { id: 'g' }, options: { getSubcommand: () => 'list' }, reply: jest.fn(async () => {}), followUp: jest.fn(async () => {}) };
    await luafix.execute(i);
    const sent = [...i.reply.mock.calls, ...i.followUp.mock.calls].map(c => c[0]);
    for (const fix of luaFixes) expect(sent.some(m => m.content.includes(`\`${fix.tag}\``))).toBe(true);
    for (const m of sent) {
        expect(m.content.length).toBeLessThanOrEqual(2000);
        expect(m.flags).toBe(MessageFlags.Ephemeral);
    }
});
