/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Ending a giveaway: nobody enters after the deadline, and winners are pinged
// exactly once even when the first announcement does not go through.

jest.mock('../src/database/GiveawaySchema', () => ({ find: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn() }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const Giveaway = require('../src/database/GiveawaySchema');
const logger = require('../src/utils/logger');
const gm = require('../src/utils/giveawayManager');

let row;
let channel;
let client;

// Enough of Mongo for the queries this module makes.
const isDue = q => q.ended === false && !row.ended;
const isUnannounced = q => q.ended === true && row.ended && row.announcedAt === null && row.updatedAt >= q.updatedAt.$gte;

beforeEach(() => {
    jest.clearAllMocks();
    row = {
        _id: Math.random(), guildId: 'g', channelId: 'c', messageId: 'm', hostId: 'h', prize: 'Mount', winnerCount: 1,
        endsAt: new Date(Date.now() - 1000), entries: ['a'], ended: false, winners: [], updatedAt: new Date(),
    };
    Giveaway.find.mockImplementation(async q => (isDue(q) || isUnannounced(q) ? [{ ...row }] : []));
    Giveaway.findOneAndUpdate.mockImplementation(async (q, u) => {
        if (q.ended === false && row.ended) return null;
        Object.assign(row, u.$set);
        return { ...row };
    });
    Giveaway.updateOne.mockImplementation(async (q, u) => { Object.assign(row, u.$set); return {}; });
    channel = { messages: { fetch: jest.fn(async () => ({ edit: jest.fn(async () => {}) })) }, send: jest.fn(async () => {}) };
    client = {
        guilds: { cache: new Map([['g', { id: 'g', members: { cache: new Set(['a']) } }]]) },
        channels: { cache: new Map([['c', channel]]) },
    };
});

test('entering and leaving both stop at the deadline', async () => {
    Giveaway.findOneAndUpdate.mockResolvedValue(null);
    const reply = jest.fn();
    await gm.handleGiveawayEntry({ user: { id: 'late' }, message: { id: 'm' }, reply });
    expect(Giveaway.findOneAndUpdate).toHaveBeenCalledTimes(2);
    for (const [filter] of Giveaway.findOneAndUpdate.mock.calls) {
        expect(Math.abs(filter.endsAt.$gt - Date.now())).toBeLessThan(5000);
    }
    expect(reply.mock.calls[0][0].content).toMatch(/has ended/);
});

test('announces once and records it', async () => {
    await gm.processEndedGiveaways(client);
    await gm.processEndedGiveaways(client);
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(channel.send.mock.calls[0][0].allowedMentions).toEqual({ users: ['a'] });
    expect(row.announcedAt).toBeInstanceOf(Date);
});

test('a failed announcement is logged and sent again with the same winners', async () => {
    channel.send.mockRejectedValueOnce(new Error('HTTP 500'));
    await gm.processEndedGiveaways(client);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 500'));
    expect(row.announcedAt).toBeNull();

    await gm.processEndedGiveaways(client);
    expect(channel.send).toHaveBeenCalledTimes(2);
    expect(row.winners).toEqual(['a']);
    expect(row.announcedAt).toBeInstanceOf(Date);
});

test('gives up when the channel can never take the message', async () => {
    channel.send.mockRejectedValue(Object.assign(new Error('Missing Permissions'), { code: 50013 }));
    await gm.processEndedGiveaways(client);
    await gm.processEndedGiveaways(client);
    expect(channel.send).toHaveBeenCalledTimes(1);
});

test('does not ping again when only recording the announcement failed', async () => {
    Giveaway.updateOne.mockRejectedValueOnce(new Error('db down'));
    await gm.processEndedGiveaways(client);
    await gm.processEndedGiveaways(client);
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(row.announcedAt).toBeInstanceOf(Date);
});

test('the resend query cannot match giveaways from before announcedAt existed, or old ones', async () => {
    await gm.processEndedGiveaways(client);
    const query = Giveaway.find.mock.calls.map(([q]) => q).find(q => q.ended === true);
    // A plain null would also match rows that lack the field.
    expect(query.announcedAt).toEqual({ $type: 'null' });
    const age = Date.now() - query.updatedAt.$gte;
    expect(age).toBeGreaterThan(0);
    expect(age).toBeLessThanOrEqual(24 * 60 * 60 * 1000 + 5000);
});

test('the real schema accepts that query as written', () => {
    const Real = jest.requireActual('../src/database/GiveawaySchema');
    const query = Real.find({ ended: true, announcedAt: { $type: 'null' } });
    expect(query.cast(Real)).toMatchObject({ announcedAt: { $type: 'null' } });
});
