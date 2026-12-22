/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Reactions fire constantly, and fetching a partial one costs an HTTP round
// trip. These tests pin down that nothing is fetched until we know the reaction
// can actually affect the starboard.

jest.mock('../src/database/StarboardSchema', () => ({
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn(),
    create: jest.fn(),
    deleteOne: jest.fn(),
    deleteMany: jest.fn(),
}));
jest.mock('../src/utils/guildConfigCache', () => ({ getGuildConfig: jest.fn() }));

const Starboard = require('../src/database/StarboardSchema');
const { getGuildConfig } = require('../src/utils/guildConfigCache');
const { syncStarboard } = require('../src/utils/starboardManager');

// A partial reaction, exactly as the gateway hands one over for an uncached
// message: emoji and ids present, count unknown until fetched.
function partialReaction({ emoji = '⭐', channelId = 'chat' } = {}) {
    const fetch = jest.fn().mockResolvedValue(undefined);
    return {
        partial: true,
        count: null,
        emoji: { name: emoji, toString: () => emoji },
        fetch,
        message: { id: 'msg-1', guildId: 'guild-1', channelId, partial: true, fetch: jest.fn() },
    };
}

beforeEach(() => jest.clearAllMocks());

describe('syncStarboard gating', () => {
    test('does not fetch anything when the guild has no starboard', async () => {
        getGuildConfig.mockResolvedValue({});
        const reaction = partialReaction();

        await syncStarboard(reaction);

        expect(reaction.fetch).not.toHaveBeenCalled();
        expect(reaction.message.fetch).not.toHaveBeenCalled();
        expect(Starboard.findOne).not.toHaveBeenCalled();
    });

    test('does not fetch anything when the emoji is not the star emoji', async () => {
        getGuildConfig.mockResolvedValue({ starboardChannelId: 'stars' });
        const reaction = partialReaction({ emoji: '😀' });

        await syncStarboard(reaction);

        expect(reaction.fetch).not.toHaveBeenCalled();
        expect(Starboard.findOne).not.toHaveBeenCalled();
    });

    test('respects a custom starboard emoji', async () => {
        getGuildConfig.mockResolvedValue({ starboardChannelId: 'stars', starboardEmoji: '🔥' });

        const wrong = partialReaction({ emoji: '⭐' });
        await syncStarboard(wrong);
        expect(wrong.fetch).not.toHaveBeenCalled();

        const right = partialReaction({ emoji: '🔥' });
        await syncStarboard(right);
        expect(right.fetch).toHaveBeenCalled();
    });

    test('matches a server emoji by its id', async () => {
        getGuildConfig.mockResolvedValue({ starboardChannelId: 'stars', starboardEmoji: '<:kkui:123456789012345678>' });
        const right = partialReaction({ emoji: 'renamed' });
        right.emoji.id = '123456789012345678';
        await syncStarboard(right);
        expect(right.fetch).toHaveBeenCalled();

        const wrong = partialReaction({ emoji: 'kkui' });
        wrong.emoji.id = '999999999999999999';
        await syncStarboard(wrong);
        expect(wrong.fetch).not.toHaveBeenCalled();
    });

    test('ignores the invisible variation selector some keyboards add', async () => {
        getGuildConfig.mockResolvedValue({ starboardChannelId: 'stars', starboardEmoji: '⭐\uFE0F' });
        const reaction = partialReaction();
        await syncStarboard(reaction);
        expect(reaction.fetch).toHaveBeenCalled();
    });

    test('never re-stars a reaction on a message already in the starboard', async () => {
        getGuildConfig.mockResolvedValue({ starboardChannelId: 'stars' });
        const reaction = partialReaction({ channelId: 'stars' });

        await syncStarboard(reaction);

        expect(reaction.fetch).not.toHaveBeenCalled();
    });

    test('bails out on a reaction with no guild, e.g. a DM', async () => {
        const reaction = partialReaction();
        reaction.message.guildId = null;

        await syncStarboard(reaction);

        expect(getGuildConfig).not.toHaveBeenCalled();
        expect(reaction.fetch).not.toHaveBeenCalled();
    });

    test('fetches once the gates pass', async () => {
        getGuildConfig.mockResolvedValue({ starboardChannelId: 'stars' });
        const reaction = partialReaction();

        await syncStarboard(reaction);

        expect(reaction.fetch).toHaveBeenCalledTimes(1);
    });
});

describe('wouldExpose', () => {
    const { wouldExpose } = require('../src/utils/starboardManager');
    const { ChannelType, PermissionFlagsBits } = require('discord.js');
    const everyone = { id: 'everyone' };
    const channel = ({ publicView = true, type = ChannelType.GuildText, nsfw = false } = {}) => ({
        type, nsfw,
        permissionsFor: () => ({ has: p => p === PermissionFlagsBits.ViewChannel && publicView }),
    });

    test('public chat can go to a public starboard', () => {
        expect(wouldExpose(channel(), channel(), everyone)).toBe(false);
    });

    test('a staff-only channel or ticket never reaches a public starboard', () => {
        expect(wouldExpose(channel({ publicView: false }), channel(), everyone)).toBe(true);
    });

    test('a private starboard may take private messages', () => {
        expect(wouldExpose(channel({ publicView: false }), channel({ publicView: false }), everyone)).toBe(false);
    });

    test('private threads and age-restricted channels stay put', () => {
        expect(wouldExpose(channel({ type: ChannelType.PrivateThread }), channel(), everyone)).toBe(true);
        expect(wouldExpose(channel({ nsfw: true }), channel(), everyone)).toBe(true);
    });

    test('unreadable permissions count as private', () => {
        expect(wouldExpose({ type: ChannelType.GuildText, permissionsFor: () => null }, channel(), everyone)).toBe(true);
    });
});
