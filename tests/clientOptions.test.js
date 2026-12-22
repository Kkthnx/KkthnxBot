/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Runs real discord.js reaction events through the options the bot boots with.
// A hand-built reaction with count 3 hid that these options once kept no
// reactions at all, so the live count never passed 1 and nothing was starred.

jest.mock('../src/database/StarboardSchema', () => ({
    findOne: jest.fn(), create: jest.fn(), deleteOne: jest.fn(), find: jest.fn(), deleteMany: jest.fn(),
}));
jest.mock('../src/utils/guildConfigCache', () => ({
    getGuildConfig: jest.fn().mockResolvedValue({ starboardChannelId: '20', starboardThreshold: 3 }),
}));

const { ActivityType, Client, ClientUser } = require('discord.js');
const Starboard = require('../src/database/StarboardSchema');
const { syncStarboard } = require('../src/utils/starboardManager');
const { buildClientOptions } = require('../src/utils/clientOptions');

const EMOJI = { id: null, name: '⭐' };
let client;
let live;

const rawMessage = () => ({
    id: '500', channel_id: '10', type: 0, content: 'my layout', timestamp: new Date().toISOString(),
    author: { id: '5', username: 'a', discriminator: '0' },
    attachments: [], embeds: [], mentions: [], mention_roles: [],
    reactions: live
        ? [{ emoji: EMOJI, count: live, count_details: { burst: 0, normal: live }, burst_colors: [], me: false }]
        : [],
});

function setup() {
    live = 0;
    client = new Client(buildClientOptions(() => client.user?.id));
    client.user = new ClientUser(client, { id: '99', username: 'bot', discriminator: '0' });
    client.application = { emojis: { cache: new Map() } };
    client.rest.get = jest.fn(async () => rawMessage());
    const guild = client.guilds._add({
        id: '1', name: 'g', members: [], emojis: [],
        roles: [{ id: '1', name: '@everyone', permissions: String((1n << 50n) - 1n), position: 0, colors: {} }],
        channels: ['10', '20'].map(id => ({ id, type: 0, name: `c${id}`, permission_overwrites: [] })),
    });
    const stars = guild.channels.cache.get('20');
    stars.send = jest.fn(async () => ({ id: '900' }));
    return { chat: guild.channels.cache.get('10'), stars };
}

async function star(n) {
    live = n;
    const id = String(100 + n);
    const { reaction } = client.actions.MessageReactionAdd.handle({
        guild_id: '1', channel_id: '10', message_id: '500', user_id: id, emoji: EMOJI, burst: false, burst_colors: [], type: 0,
        member: { user: { id, username: `u${n}`, discriminator: '0' }, roles: [] },
    });
    await syncStarboard(reaction);
}

beforeEach(() => {
    jest.clearAllMocks();
    Starboard.findOne.mockResolvedValue(null);
});
afterEach(() => client.destroy());

test('a cached message reaches the starboard on its third star', async () => {
    const { chat, stars } = setup();
    chat.messages._add(rawMessage());
    await star(1);
    await star(2);
    expect(stars.send).not.toHaveBeenCalled();
    await star(3);
    expect(stars.send).toHaveBeenCalledTimes(1);
});

test('so does a message the bot has not cached', async () => {
    const { chat, stars } = setup();
    for (const n of [1, 2]) {
        chat.messages.cache.clear();
        await star(n);
    }
    expect(stars.send).not.toHaveBeenCalled();
    chat.messages.cache.clear();
    await star(3);
    expect(stars.send).toHaveBeenCalledTimes(1);
});

test('the status is part of the connect options, so a full reconnect keeps it', () => {
    setup();
    expect(client.options.presence).toMatchObject({
        status: 'online',
        activities: [{ type: ActivityType.Custom, state: expect.stringMatching(/KkthnxUI/) }],
    });
});

test('the user sweep spares the bot itself', () => {
    const { filter } = buildClientOptions(() => '99').sweepers.users;
    expect(filter()({ id: '99' })).toBe(false);
    expect(filter()({ id: '1' })).toBe(true);
});
