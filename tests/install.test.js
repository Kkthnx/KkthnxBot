/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/TagSchema', () => ({ findOneAndUpdate: jest.fn() }));
const Tag = require('../src/database/TagSchema');
const install = require('../src/commands/support/install');

async function run(game, tags = {}) {
    Tag.findOneAndUpdate.mockImplementation(({ name }) => ({ lean: async () => (tags[name] ? { content: tags[name] } : null) }));
    const reply = jest.fn();
    await install.execute({ guild: { id: 'g' }, options: { getString: () => game }, reply });
    return reply.mock.calls[0][0].content;
}

test('each game gets its own folder and page', async () => {
    const forever = await run('forever');
    expect(forever).toContain('World of Warcraft\\_forever_\\Interface\\AddOns\\KkthnxUI');
    expect(forever).toContain('/kkthnxui-forever>');
    expect(forever).not.toContain('_retail_');
    expect(await run('retail')).not.toContain('forever');
});

test('without a game both are shown, within one message', async () => {
    const both = await run(null);
    expect(both).toContain('_retail_');
    expect(both).toContain('_forever_');
    expect(both.length).toBeLessThan(2000);
});

test('a staff tag replaces the built-in text for its own game only', async () => {
    const tags = { install: 'staff text', 'install-forever': 'forever text' };
    expect(await run(null, tags)).toBe('staff text');
    expect(await run('forever', tags)).toBe('forever text');
    expect(await run('retail', tags)).toContain('_retail_');
});
