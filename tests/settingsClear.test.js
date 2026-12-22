/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// /settings clear turns an optional channel off, and /settings set only takes
// a starboard emoji the starboard can match.

jest.mock('../src/utils/guildConfigCache', () => ({ getOrCreateGuildConfig: jest.fn(), invalidateGuildConfig: jest.fn() }));
jest.mock('../src/utils/channels', () => ({ announcements: '', modLog: 'env-log', roles: {} }));

const { getOrCreateGuildConfig, invalidateGuildConfig } = require('../src/utils/guildConfigCache');
const settings = require('../src/commands/settings');

let cfg;
async function run(sub, options) {
    const reply = jest.fn(async () => {});
    await settings.execute({
        guild: { id: 'g', channels: { cache: new Map() } },
        options: { getSubcommand: () => sub, getString: name => options[name] },
        reply,
    });
    return reply.mock.calls[0][0].content;
}

beforeEach(() => {
    jest.clearAllMocks();
    cfg = { starboardChannelId: '1', modLogChannelId: '2', suggestionChannelId: '3', announcementsChannelId: '4', save: jest.fn(async () => {}) };
    getOrCreateGuildConfig.mockResolvedValue(cfg);
});

test('clears a channel, saves, and refreshes the cached settings', async () => {
    expect(await run('clear', { key: 'starboardChannelId' })).toMatch(/starboard is off/i);
    expect(cfg.starboardChannelId).toBeNull();
    expect(cfg.save).toHaveBeenCalled();
    expect(invalidateGuildConfig).toHaveBeenCalledWith('g');
});

test('says so when the environment still names a channel', async () => {
    expect(await run('clear', { key: 'modLogChannelId' })).toContain('<#env-log>');
    expect(cfg.modLogChannelId).toBeNull();
});

test('offers exactly the optional channels', () => {
    const clear = settings.data.toJSON().options.find(o => o.name === 'clear');
    expect(clear.options[0].choices.map(c => c.value).sort()).toEqual(
        ['announcementsChannelId', 'modLogChannelId', 'starboardChannelId', 'suggestionChannelId'],
    );
});

test('refuses a starboard emoji that is not an emoji', async () => {
    expect(await run('set', { key: 'starboardEmoji', value: 'star' })).toMatch(/not an emoji/i);
    expect(cfg.save).not.toHaveBeenCalled();
});

test('stores a server emoji for the starboard', async () => {
    await run('set', { key: 'starboardEmoji', value: ' <:kkui:123456789012345678> ' });
    expect(cfg.starboardEmoji).toBe('<:kkui:123456789012345678>');
});
