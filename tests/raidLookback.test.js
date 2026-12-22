/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/utils/channels', () => ({ modLog: 'log', roles: { member: '' } }));
jest.mock('../src/utils/guildConfigCache', () => ({ getGuildConfig: jest.fn().mockResolvedValue({}) }));

const joinFlood = require('../src/utils/joinFlood');
const raid = require('../src/utils/raidMode');
const { getGuildConfig } = require('../src/utils/guildConfigCache');
const { releaseHeldMembers, buildRaidAlert, handleRaidHoldButton, RAID_HOLD_ID, MAX_LISTED } = require('../src/utils/raidRelease');
const guildMemberAdd = require('../src/events/guildMemberAdd');
const interactionCreate = require('../src/events/interactionCreate');

const HOUR = 3600000;
const uid = n => String(100000000000000000n + BigInt(n));

function person(id, over = {}) {
    const m = {
        id, moderatable: true, communicationDisabledUntilTimestamp: null, roles: { highest: { comparePositionTo: () => -1 }, add: jest.fn() },
        isCommunicationDisabled: () => m.communicationDisabledUntilTimestamp > Date.now(),
        timeout: jest.fn(async ms => { m.communicationDisabledUntilTimestamp = ms === null ? null : Date.now() + ms; }),
        ...over,
    };
    return m;
}

function setup(people, { ids = people.map(p => p.id), allowed = true } = {}) {
    const byId = new Map(people.map(p => [p.id, p]));
    const log = { isTextBased: () => true, send: jest.fn().mockResolvedValue() };
    const guild = {
        id: 'g1', ownerId: 'owner', channels: { cache: new Map([['log', log]]) }, roles: { cache: new Map() },
        members: { fetch: jest.fn(async id => { if (byId.has(id)) return byId.get(id); throw Object.assign(new Error('Unknown Member'), { code: 10007 }); }) },
    };
    const alert = buildRaidAlert(ids);
    return {
        customId: RAID_HOLD_ID, guild, log, user: { id: 'mod', tag: 'mod#1' }, client: { user: { id: 'bot' } },
        member: { roles: { highest: { comparePositionTo: () => 1 } } },
        memberPermissions: { has: () => allowed },
        message: { id: 'msg', embeds: [{ description: alert.description }], edit: jest.fn().mockResolvedValue() },
        isChatInputCommand: () => false, isAutocomplete: () => false, isModalSubmit: () => false, isStringSelectMenu: () => false, isButton: () => true,
        reply: jest.fn().mockResolvedValue(), deferReply: jest.fn().mockResolvedValue(), editReply: jest.fn().mockResolvedValue(),
    };
}

beforeEach(() => { joinFlood._clearAll(); raid._clearAll(); jest.clearAllMocks(); getGuildConfig.mockResolvedValue({}); });

describe('the raid alert', () => {
    test('lists who joined in the window and acts on nobody', async () => {
        const i = setup([]);
        const joiners = Array.from({ length: 12 }, (_, n) => ({
            ...person(uid(n)), guild: i.guild, client: i.client, send: jest.fn(), user: { tag: `t${n}`, createdTimestamp: 0 },
        }));
        for (const m of joiners) await guildMemberAdd.execute(m);
        expect(i.log.send).toHaveBeenCalledTimes(1);
        const { embeds, components } = i.log.send.mock.calls[0][0];
        const text = JSON.stringify(embeds[0].toJSON());
        expect(text).toContain('**11**');
        for (let n = 0; n < 11; n += 1) expect(text).toContain(uid(n));
        expect(JSON.stringify(components[0].toJSON())).toContain(RAID_HOLD_ID);
        for (const m of joiners) expect(m.timeout).not.toHaveBeenCalled();
    });

    test('joins outside the window are left out, and repeats count once', () => {
        const opts = { windowMs: 1000 };
        joinFlood.recordJoin('g', 0, { ...opts, memberId: 'old' });
        for (const id of ['a', 'b', 'a']) joinFlood.recordJoin('g', 5000, { ...opts, memberId: id });
        expect(joinFlood.recentJoiners('g', 5000, 1000)).toEqual(['a', 'b']);
        expect(joinFlood.recentJoiners('g', 9000, 1000)).toEqual([]);
        expect(joinFlood.recentJoiners('nobody')).toEqual([]);
    });

    test('a huge wave stays inside the embed limit and says what it left out', () => {
        const { description } = buildRaidAlert(Array.from({ length: 900 }, (_, n) => uid(n)));
        expect(description.length).toBeLessThan(4096);
        expect(description.match(/<@\d+>/g)).toHaveLength(MAX_LISTED);
        expect(description).toContain('**900**');
        expect(description).toContain(`${900 - MAX_LISTED} more`);
    });
});

describe('the hold button', () => {
    test('is staff only', async () => {
        const p = person(uid(1));
        const i = setup([p], { allowed: false });
        await interactionCreate.execute(i, {});
        expect(p.timeout).not.toHaveBeenCalled();
        expect(i.reply).toHaveBeenCalledTimes(1);
    });

    test('times out those still here, skips the gone and the outranking, and logs once', async () => {
        const a = person(uid(1));
        const staff = person(uid(2), { moderatable: false });
        const i = setup([a, staff], { ids: [uid(1), uid(2), uid(3)] });
        await interactionCreate.execute(i, {});
        expect(a.timeout).toHaveBeenCalledWith(HOUR, expect.any(String));
        expect(staff.timeout).not.toHaveBeenCalled();
        const answer = i.editReply.mock.calls[0][0].content;
        expect(answer).toMatch(/Timed out \*\*1\*\*/);
        expect(answer).toContain('1 already left');
        expect(answer).toContain('1 skipped');
        expect(i.log.send).toHaveBeenCalledTimes(1);
        expect(raid.heldCount('g1')).toBe(1);
        expect(i.message.edit).toHaveBeenCalled();
    });

    test('uses the hold length the server set, and never shortens a longer timeout', async () => {
        getGuildConfig.mockResolvedValue({ newAccountHoldMinutes: 120 });
        const a = person(uid(1));
        const until = Date.now() + 48 * HOUR;
        const b = person(uid(2), { communicationDisabledUntilTimestamp: until });
        await handleRaidHoldButton(setup([a, b]));
        expect(a.timeout).toHaveBeenCalledWith(2 * HOUR, expect.any(String));
        expect(b.timeout).not.toHaveBeenCalled();
    });

    test('two clicks at once act once', async () => {
        const a = person(uid(1));
        const i = setup([a]);
        await Promise.all([handleRaidHoldButton(i), handleRaidHoldButton(i)]);
        expect(a.timeout).toHaveBeenCalledTimes(1);
    });

    test('a failure keeps the button for another try, which leaves the held ones alone', async () => {
        const a = person(uid(1));
        const b = person(uid(2));
        const works = b.timeout.getMockImplementation();
        b.timeout.mockRejectedValueOnce(new Error('down')).mockImplementation(works);
        const i = setup([a, b]);
        await handleRaidHoldButton(i);
        expect(i.message.edit).not.toHaveBeenCalled();
        await handleRaidHoldButton(i);
        expect(a.timeout).toHaveBeenCalledTimes(1);
        expect(b.timeout).toHaveBeenCalledTimes(2);
        expect(i.message.edit).toHaveBeenCalledTimes(1);
    });
});

describe('/raidmode release after the button', () => {
    test('lifts the hold timeout even with no member role, but not one a moderator set later', async () => {
        const a = person(uid(1));
        const b = person(uid(2));
        const i = setup([a, b]);
        await handleRaidHoldButton(i);
        b.communicationDisabledUntilTimestamp = Date.now() + 72 * HOUR;
        const result = await releaseHeldMembers(i.guild);
        expect(result).toMatchObject({ noRole: true, lifted: 1 });
        expect(a.timeout).toHaveBeenLastCalledWith(null, expect.any(String));
        expect(b.timeout).toHaveBeenCalledTimes(1);
    });

    test('a lift that failed is tried again on the next release', async () => {
        const a = person(uid(1));
        const i = setup([a]);
        await handleRaidHoldButton(i);
        i.guild.members.fetch.mockRejectedValueOnce(new Error('network'));
        expect((await releaseHeldMembers(i.guild)).lifted).toBe(0);
        a.timeout.mockRejectedValueOnce(new Error('down'));
        expect((await releaseHeldMembers(i.guild)).lifted).toBe(0);
        expect((await releaseHeldMembers(i.guild)).lifted).toBe(1);
    });
});
