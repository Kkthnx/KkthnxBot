/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// A deleted role leaves the reaction-role menus too, in the database and in
// the posted message.

jest.mock('../src/database/GuildConfigSchema', () => ({ findOne: jest.fn() }));
jest.mock('../src/database/ReactionRoleSchema', () => ({ find: jest.fn(), updateMany: jest.fn() }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const GuildConfig = require('../src/database/GuildConfigSchema');
const ReactionRole = require('../src/database/ReactionRoleSchema');
const { execute } = require('../src/events/roleDelete');

test('menus are pruned and redrawn even when the server has no saved settings', async () => {
    GuildConfig.findOne.mockResolvedValue(null);
    ReactionRole.updateMany.mockResolvedValue({ modifiedCount: 1 });
    ReactionRole.find.mockReturnValue({
        lean: async () => [{
            channelId: 'c', messageId: 'm', title: 'Games', description: null,
            pairs: [{ emoji: 'a', label: 'a', roleId: 'dead' }, { emoji: 'b', label: 'b', roleId: 'kept' }],
        }],
    });
    const edit = jest.fn(async () => {});
    const channels = { cache: new Map([['c', { messages: { fetch: async () => ({ edit }) } }]]) };

    await execute({ id: 'dead', guild: { id: 'g', channels } });

    expect(ReactionRole.updateMany).toHaveBeenCalledWith(
        { guildId: 'g', 'pairs.roleId': 'dead' }, { $pull: { pairs: { roleId: 'dead' } } },
    );
    const text = edit.mock.calls[0][0].embeds[0].data.description;
    expect(text).toContain('<@&kept>');
    expect(text).not.toContain('dead');
});
