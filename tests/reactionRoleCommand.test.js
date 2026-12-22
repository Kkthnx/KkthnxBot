/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// These subcommands make several Discord calls, which can outlast the 3 second
// reply window, so they acknowledge before the first one.

jest.mock('../src/database/ReactionRoleSchema', () => ({ findOne: jest.fn(), deleteOne: jest.fn(async () => ({})) }));

const { PermissionsBitField } = require('discord.js');
const ReactionRole = require('../src/database/ReactionRoleSchema');
const command = require('../src/commands/roles/reactionrole');

test.each(['add', 'remove', 'delete'])('/reactionrole %s acknowledges before touching the menu', async (sub) => {
    const order = [];
    const role = { id: 'r', managed: false, permissions: new PermissionsBitField(), toString: () => '<@&r>' };
    const message = {
        react: async () => {}, edit: async () => {}, delete: async () => {},
        reactions: { cache: { find: () => undefined } },
    };
    ReactionRole.findOne.mockResolvedValue({
        _id: 1, channelId: 'c', messageId: 'm', title: 'Games', save: async () => {},
        pairs: sub === 'remove' ? [{ emoji: '🎮', label: '🎮', roleId: 'x' }] : [],
    });
    const interaction = {
        options: { getSubcommand: () => sub, getString: n => (n === 'emoji' ? '🎮' : 'm'), getRole: () => role },
        guild: {
            id: 'g', ownerId: 'u', members: { me: { roles: { highest: { comparePositionTo: () => 1 } } } },
            channels: { cache: new Map([['c', { messages: { fetch: async () => { order.push('fetch'); return message; } } }]]) },
        },
        member: { id: 'u' },
        deferReply: jest.fn(async () => { order.push('defer'); }),
        editReply: jest.fn(async () => {}),
        reply: jest.fn(async () => {}),
    };
    await command.execute(interaction);
    expect(order).toEqual(['defer', 'fetch']);
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
});
