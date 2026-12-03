/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/GuildConfigSchema', () => ({ updateOne: jest.fn(), findOne: jest.fn() }));
jest.mock('../src/utils/guildConfigCache', () => ({ invalidateGuildConfig: jest.fn() }));

const { PermissionsBitField } = require('discord.js');
const GuildConfig = require('../src/database/GuildConfigSchema');
const { everyoneState, lockChannel, unlockChannel } = require('../src/utils/channelLock');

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

describe('everyoneState', () => {
    test('reads allow, deny and neutral', () => {
        const state = everyoneState(channelWith({ allow: ['CreatePublicThreads'], deny: ['SendMessages'] }), EVERYONE);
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

