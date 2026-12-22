/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// The enforcement paths in utils/autoMod: what gets deleted, what gets
// recorded, and what does NOT get recorded when Discord refuses the action.

jest.mock('../src/utils/moderationManager', () => ({
    tryRecordInfraction: jest.fn().mockResolvedValue(true),
    checkStrikeEscalation: jest.fn().mockResolvedValue(null),
}));

const { tryRecordInfraction, checkStrikeEscalation } = require('../src/utils/moderationManager');
const { evaluateContentFilter, enforceContentFilter, runAntiSpam, checkEditedLinks, messageWeight } = require('../src/utils/autoMod');
const { _clearAll: clearAntiSpam } = require('../src/utils/antiSpam');

let nextId = 1;

function makeChannel(id = 'c1') {
    const sent = [];
    return {
        id,
        sent,
        send: jest.fn(async (content) => {
            const m = { content, delete: jest.fn().mockResolvedValue() };
            sent.push(m);
            return m;
        }),
        messages: { delete: jest.fn().mockResolvedValue() },
    };
}

function makeMessage(overrides = {}) {
    const channel = overrides.channel || makeChannel();
    const guild = {
        id: 'g1',
        channels: { cache: new Map([[channel.id, channel]]) },
    };
    return {
        id: `m${nextId++}`,
        content: 'hello there',
        author: { id: 'u1', tag: 'user#0001', createdTimestamp: Date.now() - 365 * 86400000 },
        member: {
            permissions: { has: () => false },
            moderatable: true,
            timeout: jest.fn().mockResolvedValue(),
        },
        guild,
        channel,
        client: { user: { id: 'bot', tag: 'bot#0001' } },
        attachments: new Map(),
        stickers: new Map(),
        embeds: [],
        mentions: { users: new Map(), roles: new Map(), everyone: false },
        delete: jest.fn().mockResolvedValue(),
        ...overrides,
    };
}

beforeEach(() => {
    clearAntiSpam();
    jest.clearAllMocks();
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
});

describe('evaluateContentFilter', () => {
    test('clean text passes', () => {
        expect(evaluateContentFilter(makeMessage(), {})).toBeNull();
    });

    test('flags a slur, and honours the per-guild switch', () => {
        const msg = makeMessage({ content: 'you are a retard' });
        expect(evaluateContentFilter(msg, {})).toBe('Racism/Slurs');
        expect(evaluateContentFilter(msg, { contentFilterEnabled: false })).toBeNull();
    });

    test('looks inside embeds and attachment names', () => {
        const embed = makeMessage({ embeds: [{ title: 'vote trump', fields: [] }] });
        expect(evaluateContentFilter(embed, {})).toBe('American Politics');

        const file = makeMessage({ attachments: new Map([['a', { name: 'retard.png' }]]) });
        expect(evaluateContentFilter(file, {})).toBe('Racism/Slurs');
    });

    test('CJK only applies to young accounts outside exempt channels', () => {
        const old = makeMessage({ content: '你好' });
        expect(evaluateContentFilter(old, {})).toBeNull();

        const young = makeMessage({ content: '你好', author: { id: 'u2', tag: 'x', createdTimestamp: Date.now() - 86400000 } });
        expect(evaluateContentFilter(young, {})).toBe('Chinese/Korean/Japanese Characters');
        expect(evaluateContentFilter(young, { cjkExemptChannelIds: ['c1'] })).toBeNull();
    });
});

describe('forwarded messages', () => {
    // A forward has no content of its own, the text sits in messageSnapshots.
    const forward = snapshot => makeMessage({ content: '', messageSnapshots: new Map([['f1', snapshot]]) });

    test('the word filter reads the forwarded text, files and embeds', () => {
        expect(evaluateContentFilter(forward({ content: 'you are a retard' }), {})).toBe('Racism/Slurs');
        expect(evaluateContentFilter(forward({ content: '', attachments: new Map([['a', { name: 'retard.png' }]]) }), {})).toBe('Racism/Slurs');
        expect(evaluateContentFilter(forward({ content: '', embeds: [{ title: 'vote trump' }] }), {})).toBe('American Politics');
        expect(evaluateContentFilter(forward({ content: 'raid at eight' }), {})).toBeNull();
    });

    test.each(['https://discord.gg/abc', 'https://disc0rdnitro.com/x'])('a forwarded %s is removed', async link => {
        const msg = forward({ content: link });
        expect(await runAntiSpam(msg, {})).toBe(true);
        expect(msg.delete).toHaveBeenCalled();
    });

    test('the same text forwarded over and over is duplicate spam', async () => {
        const results = [];
        for (let i = 0; i < 3; i += 1) results.push(await runAntiSpam(forward({ content: 'sell your gold to me today' }), {}));
        expect(results).toEqual([false, false, true]);
    });
});

describe('enforceContentFilter', () => {
    test('deletes, notifies and records a warn', async () => {
        const msg = makeMessage({ content: 'trump' });
        await enforceContentFilter(msg, 'American Politics', {});
        expect(msg.delete).toHaveBeenCalled();
        expect(msg.channel.send).toHaveBeenCalledTimes(1);
        expect(tryRecordInfraction).toHaveBeenCalledWith(expect.objectContaining({ type: 'warn', reason: 'Auto-mod: American Politics' }));
    });

    test('still records the warn when the channel notice cannot be sent', async () => {
        const channel = makeChannel();
        channel.send.mockRejectedValue(new Error('Missing Access'));
        const msg = makeMessage({ channel, content: 'retard' });
        await enforceContentFilter(msg, 'Racism/Slurs', {});
        expect(tryRecordInfraction).toHaveBeenCalledTimes(1);
    });

    test('records nothing when the delete is refused', async () => {
        const msg = makeMessage();
        msg.delete.mockRejectedValue(Object.assign(new Error('Missing Permissions'), { code: 50013 }));
        await enforceContentFilter(msg, 'American Politics', {});
        expect(tryRecordInfraction).not.toHaveBeenCalled();
    });

    test('a message someone else already removed is left alone', async () => {
        const msg = makeMessage();
        msg.delete.mockRejectedValue(Object.assign(new Error('Unknown Message'), { code: 10008 }));
        await enforceContentFilter(msg, 'American Politics', {});
        expect(tryRecordInfraction).not.toHaveBeenCalled();
        expect(msg.channel.send).not.toHaveBeenCalled();
    });

    test('strike escalation only runs when the guild opted in', async () => {
        await enforceContentFilter(makeMessage(), 'American Politics', {});
        expect(checkStrikeEscalation).not.toHaveBeenCalled();

        await enforceContentFilter(makeMessage(), 'American Politics', { autoModStrikes: true });
        expect(checkStrikeEscalation).toHaveBeenCalledTimes(1);
    });
});

describe('runAntiSpam', () => {
    test('people who can manage messages are exempt', async () => {
        const msg = makeMessage({ content: 'discord.gg/abcdef' });
        msg.member.permissions.has = () => true;
        expect(await runAntiSpam(msg, {})).toBe(false);
        expect(msg.delete).not.toHaveBeenCalled();
    });

    test('a scam link is deleted and warned, and escalates when opted in', async () => {
        const msg = makeMessage({ content: 'free nitro at disc0rdnitro.com' });
        expect(await runAntiSpam(msg, { autoModStrikes: true })).toBe(true);
        expect(msg.delete).toHaveBeenCalled();
        expect(tryRecordInfraction).toHaveBeenCalledWith(expect.objectContaining({ type: 'warn', reason: 'Auto-mod: posted a phishing/scam link' }));
        expect(checkStrikeEscalation).toHaveBeenCalledTimes(1);
    });

    test('mass mentions delete the message and time the author out', async () => {
        const users = new Map(Array.from({ length: 6 }, (_, i) => [`m${i}`, {}]));
        const msg = makeMessage({ mentions: { users, roles: new Map(), everyone: false } });
        expect(await runAntiSpam(msg, {})).toBe(true);
        expect(msg.delete).toHaveBeenCalled();
        expect(msg.member.timeout).toHaveBeenCalled();
        expect(tryRecordInfraction).toHaveBeenCalledWith(expect.objectContaining({ type: 'timeout' }));
    });

    test('flooding times out, records and announces', async () => {
        let last;
        for (let i = 0; i < 6; i += 1) {
            last = makeMessage({ content: `message number ${i} different` });
            await runAntiSpam(last, {});
        }
        expect(last.delete).toHaveBeenCalled();
        expect(last.member.timeout).toHaveBeenCalled();
        expect(tryRecordInfraction).toHaveBeenCalledWith(expect.objectContaining({ type: 'timeout', reason: 'Auto-mod: message flooding' }));
        expect(last.channel.send).toHaveBeenCalledWith(expect.stringContaining('timed out for spamming'));
    });

    test('a flood takes the whole burst down, across channels, but not older messages', async () => {
        const a = makeChannel('a');
        const b = makeChannel('b');
        const guild = { id: 'g1', channels: { cache: new Map([['a', a], ['b', b]]) } };
        const post = async (channel, content) => {
            const msg = makeMessage({ channel, content });
            msg.guild = guild;
            await runAntiSpam(msg, {});
            return msg;
        };
        const old = await post(a, 'said this a while ago');
        jest.advanceTimersByTime(60000);
        const burst = [];
        for (let i = 0; i < 6; i += 1) burst.push(await post(i % 2 ? a : b, `burst line ${i}`));

        const removed = [...a.messages.delete.mock.calls, ...b.messages.delete.mock.calls].map(c => c[0]);
        expect(removed.sort()).toEqual(burst.slice(0, 5).map(m => m.id).sort());
        expect(removed).not.toContain(old.id);
        expect(burst[5].delete).toHaveBeenCalled();
    });

    test('messages that land while the timeout is on its way are removed too', async () => {
        const channel = makeChannel();
        const late = makeMessage({ channel, content: 'one more before the timeout' });
        for (let i = 0; i < 6; i += 1) {
            const msg = makeMessage({ channel, content: `burst line ${i}` });
            if (i === 5) msg.member.timeout.mockImplementation(async () => { await runAntiSpam(late, {}); });
            await runAntiSpam(msg, {});
        }
        expect(channel.messages.delete).toHaveBeenCalledWith(late.id);
    });

    test('a mention trip removes the recent messages before it as well', async () => {
        const channel = makeChannel();
        const before = makeMessage({ channel, content: 'look at this everyone' });
        await runAntiSpam(before, {});
        const users = new Map(Array.from({ length: 6 }, (_, i) => [`m${i}`, {}]));
        await runAntiSpam(makeMessage({ channel, mentions: { users, roles: new Map(), everyone: false } }), {});
        expect(channel.messages.delete.mock.calls).toEqual([[before.id]]);
    });

    test('a refused timeout is NOT recorded or announced as if it worked', async () => {
        let last;
        for (let i = 0; i < 6; i += 1) {
            last = makeMessage({ content: `message number ${i} different` });
            last.member.timeout.mockRejectedValue(new Error('Missing Permissions'));
            await runAntiSpam(last, {});
        }
        expect(last.member.timeout).toHaveBeenCalled();
        expect(tryRecordInfraction).not.toHaveBeenCalled();
        expect(last.channel.send).not.toHaveBeenCalled();
        // The flood message itself is still removed.
        expect(last.delete).toHaveBeenCalled();
    });

    test('a member the bot cannot moderate is not timed out or recorded', async () => {
        let last;
        for (let i = 0; i < 6; i += 1) {
            last = makeMessage({ content: `message number ${i} different` });
            last.member.moderatable = false;
            await runAntiSpam(last, {});
        }
        expect(last.member.timeout).not.toHaveBeenCalled();
        expect(tryRecordInfraction).not.toHaveBeenCalled();
    });

    test('duplicate spam deletes every copy, across channels', async () => {
        const channelA = makeChannel('a');
        const channelB = makeChannel('b');
        const spam = 'CLAIM YOUR FREE GIFT AT THE LINK IN MY PROFILE';
        const first = makeMessage({ channel: channelA, content: spam });
        const second = makeMessage({ channel: channelB, content: spam });
        const third = makeMessage({ channel: channelA, content: spam });
        // All three messages belong to one guild so refs can be resolved.
        const guild = { id: 'g1', channels: { cache: new Map([['a', channelA], ['b', channelB]]) } };
        for (const m of [first, second, third]) m.guild = guild;

        await runAntiSpam(first, {});
        await runAntiSpam(second, {});
        expect(await runAntiSpam(third, {})).toBe(true);

        expect(channelA.messages.delete).toHaveBeenCalledWith(first.id);
        expect(channelB.messages.delete).toHaveBeenCalledWith(second.id);
        expect(channelA.messages.delete).toHaveBeenCalledWith(third.id);
        expect(tryRecordInfraction).toHaveBeenCalledWith(expect.objectContaining({ reason: 'Auto-mod: duplicate message spam' }));
    });

    test('one message with several screenshots is not flooding', async () => {
        const shots = new Map([['a', {}], ['b', {}], ['c', {}]]);
        const msg = makeMessage({ content: 'here is my error', attachments: shots });
        expect(await runAntiSpam(msg, {})).toBe(false);
        expect(msg.delete).not.toHaveBeenCalled();
        expect(msg.member.timeout).not.toHaveBeenCalled();
    });

    test('heavy messages still add up to a flood', async () => {
        const images = () => new Map(Array.from({ length: 10 }, (_, i) => [`i${i}`, {}]));
        const results = [];
        for (let i = 0; i < 3; i += 1) {
            results.push(await runAntiSpam(makeMessage({ content: `raid ${i} post`, attachments: images() }), {}));
        }
        expect(results).toEqual([false, false, true]);
    });

    test('message weight is capped at half the limit', () => {
        const plain = makeMessage();
        const heavy = makeMessage({ attachments: new Map([['a', {}], ['b', {}], ['c', {}]]) });
        const emoji = makeMessage({ content: '<:a:1> <:b:2> <a:c:3> <:d:4> <:e:5> <:f:6>' });
        expect(messageWeight(plain, 5)).toBe(1);
        expect(messageWeight(heavy, 5)).toBe(2);
        expect(messageWeight(emoji, 5)).toBe(2);
        expect(messageWeight(heavy, 1)).toBe(1);
    });

    test('a few quick messages with one emoji, sticker or screenshot each are normal chat', async () => {
        const kinds = [
            { content: 'gg <:kek:123456789012345678>' },
            { stickers: new Map([['s', {}]]) },
            { attachments: new Map([['a', {}]]) },
        ];
        for (const kind of kinds) {
            clearAntiSpam();
            for (let i = 0; i < 3; i += 1) {
                expect(await runAntiSpam(makeMessage({ ...kind, content: `${kind.content ?? 'note'} ${i}` }), {})).toBe(false);
            }
        }
    });

    test('normal chat passes untouched', async () => {
        const msg = makeMessage({ content: 'anyone up for a raid tonight?' });
        expect(await runAntiSpam(msg, {})).toBe(false);
        expect(msg.delete).not.toHaveBeenCalled();
    });
});

describe('checkEditedLinks', () => {
    test('an edit that adds a scam link is removed and warned', async () => {
        const msg = makeMessage({ content: 'free nitro at disc0rdnitro.com' });
        expect(await checkEditedLinks(msg, {})).toBe(true);
        expect(msg.delete).toHaveBeenCalled();
        expect(tryRecordInfraction).toHaveBeenCalledWith(expect.objectContaining({ type: 'warn' }));
    });

    test('a clean edit is left alone', async () => {
        const msg = makeMessage({ content: 'fixed my typo' });
        expect(await checkEditedLinks(msg, {})).toBe(false);
        expect(msg.delete).not.toHaveBeenCalled();
    });

    test('staff and guilds with anti-spam off are skipped', async () => {
        const staff = makeMessage({ content: 'free nitro at disc0rdnitro.com' });
        staff.member.permissions.has = () => true;
        expect(await checkEditedLinks(staff, {})).toBe(false);

        const off = makeMessage({ content: 'free nitro at disc0rdnitro.com' });
        expect(await checkEditedLinks(off, { antiSpamEnabled: false })).toBe(false);
        expect(off.delete).not.toHaveBeenCalled();
    });

    test('edits never count toward the flood limit', async () => {
        for (let i = 0; i < 10; i++) await checkEditedLinks(makeMessage({ content: 'same text' }), {});
        expect(tryRecordInfraction).not.toHaveBeenCalled();
    });
});

