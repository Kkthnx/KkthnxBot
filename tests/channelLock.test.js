/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/GuildConfigSchema', () => ({ updateOne: jest.fn(), findOne: jest.fn() }));
jest.mock('../src/utils/guildConfigCache', () => ({ invalidateGuildConfig: jest.fn() }));

const { OverwriteType, PermissionsBitField } = require('discord.js');
const GuildConfig = require('../src/database/GuildConfigSchema');
const lock = require('../src/commands/moderation/lock');
const unlock = require('../src/commands/moderation/unlock');
const { overwriteState, lockChannel, unlockChannel } = require('../src/utils/channelLock');

const EVERYONE = '500000000000000000';

function channelWith({ allow = [], deny = [] } = {}) {
    const ow = { allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny) };
    return {
        id: '600000000000000000',
        guild: { id: 'g1', roles: { everyone: { id: EVERYONE } } },
        permissionOverwrites: { cache: new Map([[EVERYONE, ow]]), edit: jest.fn().mockResolvedValue({}) },
    };
}

beforeEach(() => jest.clearAllMocks());

describe('overwriteState', () => {
    test('reads allow, deny and neutral', () => {
        const state = overwriteState(channelWith({ allow: ['CreatePublicThreads'], deny: ['SendMessages'] }), EVERYONE);
        expect(state).toEqual({ SendMessages: false, SendMessagesInThreads: null, CreatePublicThreads: true });
    });
});

describe('lock and unlock', () => {
    test('lock saves what @everyone had, then denies posting and threads', async () => {
        GuildConfig.updateOne.mockResolvedValue({});
        const channel = channelWith({ deny: ['SendMessages'] });
        expect(await lockChannel(channel, 'r')).toBe('locked');
        const saved = GuildConfig.updateOne.mock.calls[0][1].$push.lockedChannels.previous;
        expect(saved.SendMessages).toBe(false);
        expect(channel.permissionOverwrites.edit.mock.calls[0][1]).toEqual({ SendMessages: false, SendMessagesInThreads: false, CreatePublicThreads: false });
    });

    test('a second lock reports already locked and changes nothing', async () => {
        GuildConfig.updateOne.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
        const channel = channelWith();
        expect(await lockChannel(channel, 'r')).toBe('already');
        expect(channel.permissionOverwrites.edit).not.toHaveBeenCalled();
    });

    test('a failed permission edit drops the saved record', async () => {
        GuildConfig.updateOne.mockResolvedValue({});
        const channel = channelWith();
        channel.permissionOverwrites.edit.mockRejectedValue(new Error('Missing Permissions'));
        await expect(lockChannel(channel, 'r')).rejects.toThrow('Missing Permissions');
        expect(GuildConfig.updateOne.mock.calls[1][1]).toEqual({ $pull: { lockedChannels: { channelId: channel.id } } });
    });

    test('unlock restores a channel that denied posting on purpose', async () => {
        const channel = channelWith();
        GuildConfig.findOne.mockReturnValue({ lean: () => Promise.resolve({
            lockedChannels: [{ channelId: channel.id, previous: { SendMessages: false, SendMessagesInThreads: null, CreatePublicThreads: null } }],
        }) });
        GuildConfig.updateOne.mockResolvedValue({});
        expect(await unlockChannel(channel, 'r')).toBe('unlocked');
        expect(channel.permissionOverwrites.edit.mock.calls[0][1]).toEqual({ SendMessages: false, SendMessagesInThreads: null, CreatePublicThreads: null });
    });

    test('unlock refuses a channel /lock never recorded', async () => {
        const channel = channelWith();
        GuildConfig.findOne.mockReturnValue({ lean: () => Promise.resolve(null) });
        expect(await unlockChannel(channel, 'r')).toBe('not-locked');
        expect(channel.permissionOverwrites.edit).not.toHaveBeenCalled();
    });
});

describe('the bot keeps its voice in a locked channel', () => {
    const withBot = (isAdmin) => {
        const channel = channelWith();
        channel.guild.members = { me: { id: 'bot', permissions: { has: p => isAdmin && p === 'Administrator' } } };
        return channel;
    };

    test('without Administrator the bot gets its own allow before @everyone is denied', async () => {
        const channel = withBot(false);
        expect(await lockChannel(channel, 'r')).toBe('locked');
        const calls = channel.permissionOverwrites.edit.mock.calls;
        expect(calls[0][0]).toBe('bot');
        expect(calls[0][1]).toEqual({ SendMessages: true, SendMessagesInThreads: true });
        expect(calls[1][0]).toEqual({ id: EVERYONE });
    });

    test('with Administrator nothing extra is written', async () => {
        const channel = withBot(true);
        await lockChannel(channel, 'r');
        expect(channel.permissionOverwrites.edit).toHaveBeenCalledTimes(1);
    });
});


describe('roles allowed to post past the @everyone deny', () => {
    const OPEN = { SendMessages: null, SendMessagesInThreads: null, CreatePublicThreads: null };
    const VERIFIED = { roleId: 'verified', SendMessages: true, SendMessagesInThreads: null, CreatePublicThreads: false };

    function channelWithRoles() {
        const channel = channelWith();
        const add = (id, type, allow, deny = []) => channel.permissionOverwrites.cache.set(id, {
            id, type, allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny),
        });
        add('verified', OverwriteType.Role, ['ViewChannel', 'SendMessages'], ['CreatePublicThreads']);
        add('viewer', OverwriteType.Role, ['ViewChannel']);
        add('mods', OverwriteType.Role, ['SendMessages']);
        add('helpers', OverwriteType.Role, ['SendMessages', 'ManageMessages']);
        add('someone', OverwriteType.Member, ['SendMessages']);
        const role = (id, perms) => [id, { id, permissions: new PermissionsBitField(perms) }];
        channel.guild.roles.cache = new Map([role('verified', []), role('viewer', []), role('mods', ['ManageMessages']), role('helpers', [])]);
        return channel;
    }

    const editsFor = (channel, id) => channel.permissionOverwrites.edit.mock.calls.filter(c => (c[0].id ?? c[0]) === id).map(c => c[1]);
    const stored = record => GuildConfig.findOne.mockReturnValue({ lean: () => Promise.resolve({ lockedChannels: [record] }) });

    beforeEach(() => GuildConfig.updateOne.mockReset().mockResolvedValue({}));

    test('lock clears only non-staff allows and saves the exact state', async () => {
        const channel = channelWithRoles();
        await lockChannel(channel, 'r');
        expect(editsFor(channel, 'verified')).toEqual([{ SendMessages: null }]);
        for (const id of ['viewer', 'mods', 'helpers', 'someone']) expect(editsFor(channel, id)).toEqual([]);
        expect(GuildConfig.updateOne.mock.calls[0][1].$push.lockedChannels.roles).toEqual([VERIFIED]);
    });

    test('unlock puts the role back, and skips one deleted meanwhile', async () => {
        const channel = channelWithRoles();
        stored({ channelId: channel.id, previous: OPEN, roles: [VERIFIED, { ...VERIFIED, roleId: 'gone' }] });
        expect(await unlockChannel(channel, 'r')).toBe('unlocked');
        expect(editsFor(channel, 'verified')).toEqual([{ SendMessages: true, SendMessagesInThreads: null, CreatePublicThreads: false }]);
        expect(editsFor(channel, 'gone')).toEqual([]);
    });

    test('a role edit that fails undoes the part that went through', async () => {
        const channel = channelWithRoles();
        channel.permissionOverwrites.edit.mockImplementation(async target => {
            if (target === 'verified') throw new Error('Missing Access');
        });
        await expect(lockChannel(channel, 'r')).rejects.toThrow('Missing Access');
        expect(editsFor(channel, EVERYONE)[1]).toEqual(OPEN);
        expect(GuildConfig.updateOne.mock.calls[1][1]).toEqual({ $pull: { lockedChannels: { channelId: channel.id } } });
    });

    test('the record stays when the undo fails too, so /unlock can still restore', async () => {
        const channel = channelWithRoles();
        channel.permissionOverwrites.edit.mockResolvedValueOnce({}).mockRejectedValue(new Error('down'));
        await expect(lockChannel(channel, 'r')).rejects.toThrow('down');
        expect(GuildConfig.updateOne).toHaveBeenCalledTimes(1);
    });

    test('the schema keeps the role state', () => {
        const Real = jest.requireActual('../src/database/GuildConfigSchema');
        const doc = new Real({ guildId: 'g', lockedChannels: [{ channelId: 'c', previous: OPEN, roles: [VERIFIED] }] });
        expect(doc.toObject().lockedChannels[0].roles).toEqual([VERIFIED]);
    });
});

describe('threads', () => {
    test.each([['lock', lock], ['unlock', unlock]])('/%s refuses a thread and says where to run it', async (_name, command) => {
        const i = {
            options: { getChannel: () => null, getString: () => null },
            channel: { id: 't', parentId: 'p', isThread: () => true },
            user: { id: 'm', tag: 'm' }, guild: { id: 'g1' },
            reply: jest.fn().mockResolvedValue(), deferReply: jest.fn(), editReply: jest.fn(),
        };
        await command.execute(i);
        expect(i.deferReply).not.toHaveBeenCalled();
        expect(i.reply.mock.calls[0][0].content).toContain('<#p>');
    });
});
