/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// /giveaway end, cancel and list. Ending early goes through the same draw as
// the timer, and cancelling can never lead to winners being pinged.

jest.mock('../src/database/GiveawaySchema', () => ({ find: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn() }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const { MessageFlags } = require('discord.js');
const Giveaway = require('../src/database/GiveawaySchema');
const command = require('../src/commands/giveaway');
const gm = require('../src/utils/giveawayManager');

let row;
let channel;
let client;
let edit;
let nextId = 0;

const matches = q => Object.entries(q).every(([field, want]) => {
    const has = row[field] ?? null;
    if (want instanceof Date || want === null || typeof want !== 'object') return String(has) === String(want);
    if ('$in' in want) return want.$in.includes(has);
    if ('$ne' in want) return has !== want.$ne;
    if ('$lte' in want) return has <= want.$lte;
    if ('$gte' in want) return has >= want.$gte;
    if ('$type' in want) return has === null;
    throw new Error(`unhandled filter on ${field}`);
});

beforeEach(() => {
    jest.clearAllMocks();
    row = {
        _id: `id${nextId += 1}`, guildId: 'g', channelId: 'c', messageId: 'm', hostId: 'h', prize: 'Mount', winnerCount: 1,
        endsAt: new Date(Date.now() + 3600000), entries: ['a'], ended: false, winners: [], updatedAt: new Date(), announcedAt: null,
    };
    const list = rows => Object.assign(Promise.resolve(rows), {
        sort: () => list(rows), limit: () => list(rows), lean: () => list(rows),
    });
    Giveaway.find.mockImplementation(q => list(matches(q) ? [{ ...row }] : []));
    Giveaway.findOne.mockImplementation(q => ({ lean: async () => (matches(q) ? { ...row } : null) }));
    Giveaway.findOneAndUpdate.mockImplementation(async (q, u) => {
        if (!matches(q)) return null;
        Object.assign(row, u.$set);
        return { ...row };
    });
    Giveaway.updateOne.mockImplementation(async (q, u) => { Object.assign(row, u.$set); return {}; });
    edit = jest.fn(async () => {});
    channel = { messages: { fetch: jest.fn(async () => ({ edit })) }, send: jest.fn(async () => {}) };
    client = {
        guilds: { cache: new Map([['g', { id: 'g', members: { cache: new Set(['a']) } }]]) },
        channels: { cache: new Map([['c', channel]]) },
    };
});

async function until(ready) {
    for (let i = 0; i < 50 && !ready(); i += 1) await new Promise(resolve => setImmediate(resolve));
    expect(ready()).toBeTruthy();
}

async function run(sub) {
    const out = [];
    const i = {
        client, user: { id: 'h' },
        guild: { ...client.guilds.cache.get('g'), channels: client.channels },
        options: { getSubcommand: () => sub, getString: () => 'm' },
        deferReply: jest.fn(async () => {}),
        reply: jest.fn(async (o) => { out.push(o); }),
        editReply: jest.fn(async (o) => { out.push(o); }),
    };
    await command.execute(i);
    return out[0];
}

test('end draws now, closes entries at the same moment, and announces once', async () => {
    const answer = await run('end');
    expect(row).toMatchObject({ ended: true, winners: ['a'] });
    expect(row.endsAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(answer.content).toMatch(/announced/i);

    await gm.processEndedGiveaways(client);
    expect(channel.send).toHaveBeenCalledTimes(1);
});

test('entries close before the draw reads them', async () => {
    let closed;
    client.guilds.cache.get('g').members = {
        cache: new Set(),
        fetch: async () => { closed = row.endsAt <= new Date(); return {}; },
    };
    await run('end');
    expect(closed).toBe(true);
});

test('the timer firing during a manual end neither draws nor pings twice', async () => {
    let release;
    channel.send.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const ending = run('end');
    await until(() => release);
    await gm.processEndedGiveaways(client);
    release();
    await ending;
    expect(channel.send).toHaveBeenCalledTimes(1);
});

test('a failed announcement is reported to staff as still to come', async () => {
    channel.send.mockRejectedValueOnce(new Error('HTTP 500'));
    expect((await run('end')).content).toMatch(/try again/i);
});

test('cancel closes it, redraws the post, and nobody is ever pinged', async () => {
    const answer = await run('cancel');
    expect(row).toMatchObject({ ended: true, cancelled: true, winners: [] });
    const [post] = edit.mock.calls[0];
    expect(post.embeds[0].data.footer.text).toMatch(/cancelled/i);
    expect(post.components[0].components[0].data).toMatchObject({ disabled: true, label: 'Giveaway cancelled' });
    expect(answer.content).toMatch(/cancelled/i);

    row.endsAt = new Date(0);
    await gm.processEndedGiveaways(client);
    expect(channel.send).not.toHaveBeenCalled();
});

test('cancel says when the post could not be updated', async () => {
    edit.mockRejectedValue(new Error('HTTP 500'));
    expect((await run('cancel')).content).toMatch(/could not update/i);
});

test('cancel during a draw wins or loses as a whole', async () => {
    let release;
    client.guilds.cache.get('g').members = { cache: new Set(), fetch: () => new Promise((resolve) => { release = resolve; }) };
    const ending = run('end');
    await until(() => release);
    await run('cancel');
    release({});
    const answer = await ending;
    expect(row).toMatchObject({ cancelled: true, winners: [] });
    expect(channel.send).not.toHaveBeenCalled();
    expect(answer.content).toMatch(/cancelled/i);
});

test.each(['end', 'cancel'])('%s refuses a giveaway that is over', async (sub) => {
    row.ended = true;
    row.announcedAt = new Date();
    expect((await run(sub)).content).toMatch(/already ended/i);
    expect(channel.send).not.toHaveBeenCalled();
});

test('a cancelled giveaway cannot be rerolled', async () => {
    Object.assign(row, { ended: true, cancelled: true });
    expect((await run('reroll')).content).toMatch(/cancelled/i);
});

test('list shows running giveaways privately, with a link and the entry count', async () => {
    const answer = await run('list');
    const text = answer.embeds[0].data.description;
    expect(text).toContain('https://discord.com/channels/g/c/m');
    expect(text).toMatch(/Mount.*1 entry/s);
    expect(answer.flags).toBe(MessageFlags.Ephemeral);
    row.ended = true;
    expect((await run('list')).content).toMatch(/no giveaways/i);
});

test.each([['end', false], ['cancel', false], ['reroll', true]])('%s offers only giveaways it can act on', async (sub, ended) => {
    await command.autocomplete({
        guild: { id: 'g' }, respond: jest.fn(),
        options: { getSubcommand: () => sub, getFocused: () => ({ name: 'message_id', value: '' }) },
    });
    expect(Giveaway.find.mock.calls[0][0].ended).toBe(ended);
});
