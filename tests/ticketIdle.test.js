/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/TicketSchema', () => ({
    find: jest.fn(),
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(async () => ({})),
}));
jest.mock('../src/database/BotStateSchema', () => ({}));
jest.mock('../src/utils/auditLog', () => ({ getModLogChannel: jest.fn(async () => ({ isTextBased: () => true, send: jest.fn(async () => ({})) })) }));
jest.mock('../src/utils/moderationManager', () => ({ logModAction: jest.fn(async () => {}) }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const { PermissionFlagsBits } = require('discord.js');
const Ticket = require('../src/database/TicketSchema');
const tm = require('../src/utils/ticketManager');

const lean = value => ({ lean: async () => value, limit: () => ({ lean: async () => value }) });
const CAT = '800000000000000000';
const NOW = 10_000_000_000;

beforeEach(() => jest.clearAllMocks());

describe('idle settings', () => {
    test('defaults to 3 days, 0 turns it off, and stays within a day to a month', () => {
        expect(tm.ticketSettings({}).idleHours).toBe(72);
        expect(tm.ticketSettings({ TICKET_IDLE_HOURS: '0' }).idleHours).toBe(0);
        expect(tm.ticketSettings({ TICKET_IDLE_HOURS: '2' }).idleHours).toBe(24);
        expect(tm.ticketSettings({ TICKET_IDLE_HOURS: '99999' }).idleHours).toBe(720);
    });

    test('warns after the quiet period and closes a day after the warning', () => {
        const q = tm.idleQueries(['g'], 72, NOW);
        expect(q.warn.lastActivityAt.$lt.getTime()).toBe(NOW - 72 * 3600 * 1000);
        expect(q.warn.idleWarnedAt).toBeNull();
        expect(q.close.idleWarnedAt.$lt.getTime()).toBe(NOW - 24 * 3600 * 1000);
    });
});

describe('activity', () => {
    const msg = (channelId, parentId) => ({ channelId, channel: { parentId } });

    test('ignores channels outside the ticket category', async () => {
        expect(await tm.noteTicketActivity(msg('c9', 'other'), NOW, { TICKET_CATEGORY_ID: CAT })).toBe(false);
        expect(Ticket.updateOne).not.toHaveBeenCalled();
    });

    test('records activity, clears a pending warning, and writes once a minute', async () => {
        const env = { TICKET_CATEGORY_ID: CAT };
        expect(await tm.noteTicketActivity(msg('c1', CAT), NOW, env)).toBe(true);
        expect(Ticket.updateOne.mock.calls[0][1]).toMatchObject({ idleWarnedAt: null });
        expect(await tm.noteTicketActivity(msg('c1', CAT), NOW + 30_000, env)).toBe(false);
        expect(await tm.noteTicketActivity(msg('c1', CAT), NOW + 61_000, env)).toBe(true);
    });
});

describe('claim', () => {
    function interaction({ staff = true } = {}) {
        return {
            customId: 'ticket:claim',
            channelId: 'c1',
            user: { id: 'staff1' },
            member: { permissions: { has: p => staff && p === PermissionFlagsBits.ManageMessages }, roles: { cache: new Map() } },
            reply: jest.fn(async () => ({})),
            deferUpdate: jest.fn(async () => ({})),
            editReply: jest.fn(async () => ({})),
            followUp: jest.fn(async () => ({})),
        };
    }

    test('members cannot claim', async () => {
        const i = interaction({ staff: false });
        await tm.handleTicketButton(i);
        expect(i.reply.mock.calls[0][0].content).toContain('Only support staff');
        expect(Ticket.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('staff claim marks the post as handled and disables the button', async () => {
        Ticket.findOneAndUpdate.mockReturnValue(lean({ number: 3, type: 'bug', openerId: 'u1', claimedById: 'staff1', summary: 's' }));
        const i = interaction();
        await tm.handleTicketButton(i);
        const { embeds, components } = i.editReply.mock.calls[0][0];
        expect(embeds[0].data.fields.some(f => f.name === 'Handled by' && f.value === '<@staff1>')).toBe(true);
        expect(components[0].components[0].data.disabled).toBe(true);
        expect(i.deferUpdate.mock.invocationCallOrder[0]).toBeLessThan(Ticket.findOneAndUpdate.mock.invocationCallOrder[0]);
    });

    test('a second claim names who already has it', async () => {
        Ticket.findOneAndUpdate.mockReturnValue(lean(null));
        Ticket.findOne.mockReturnValue(lean({ claimedById: 'staff2' }));
        const i = interaction();
        await tm.handleTicketButton(i);
        expect(i.followUp.mock.calls[0][0].content).toContain('<@staff2> is already handling');
    });
});

describe('idle sweep', () => {
    function client(channel) {
        return {
            user: { id: 'bot', tag: 'bot#1' },
            guilds: { cache: new Map([['g', { id: 'g', name: 'G', channels: { cache: new Map() } }]]) },
            channels: { cache: new Map([['c1', channel]]) },
        };
    }

    test('warns a quiet ticket once', async () => {
        const channel = { send: jest.fn(async () => ({})) };
        Ticket.find.mockReturnValueOnce(lean([{ _id: 't1', number: 3, openerId: 'u1', channelId: 'c1', guildId: 'g' }]))
            .mockReturnValueOnce(lean([]));
        await tm.sweepIdleTickets(client(channel), {}, NOW);
        expect(channel.send.mock.calls[0][0].content).toContain('closes in 24 hours');
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 't1', idleWarnedAt: null }, expect.any(Object));
    });

    test('closes a warned ticket with a transcript', async () => {
        jest.useFakeTimers();
        const channel = { send: jest.fn(async () => ({})), messages: { fetch: jest.fn(async () => new Map()) }, delete: jest.fn(async () => ({})) };
        const ticket = { _id: 't2', number: 4, type: 'question', openerId: 'u1', channelId: 'c1', guildId: 'g', summary: 's' };
        Ticket.find.mockReturnValueOnce(lean([])).mockReturnValueOnce(lean([ticket]));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...ticket, status: 'closed' }));
        await tm.sweepIdleTickets(client(channel), {}, NOW);
        expect(Ticket.findOneAndUpdate.mock.calls[0][0]).toEqual({ _id: 't2', status: 'open' });
        jest.runAllTimers();
        expect(channel.delete).toHaveBeenCalled();
        jest.useRealTimers();
    });

    test('closes the record of a ticket whose channel is gone, so it stops filling the batch', async () => {
        Ticket.updateOne.mockResolvedValueOnce({ modifiedCount: 1 });
        Ticket.find.mockReturnValueOnce(lean([{ _id: 'ghost', number: 9, openerId: 'u1', channelId: 'gone', guildId: 'g' }]))
            .mockReturnValueOnce(lean([{ _id: 'ghost2', number: 10, openerId: 'u2', channelId: 'gone2', guildId: 'g' }]));
        await tm.sweepIdleTickets(client({ send: jest.fn() }), {}, NOW);
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 'ghost', status: 'open' }, expect.objectContaining({ status: 'closed', closeReason: 'Channel missing' }));
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 'ghost2', status: 'open' }, expect.objectContaining({ status: 'closed' }));
        expect(Ticket.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('leaves records alone while their guild is unavailable', async () => {
        const c = client({});
        c.guilds.cache.get('g').available = false;
        Ticket.find.mockReturnValueOnce(lean([{ _id: 'ghost', number: 9, openerId: 'u1', channelId: 'gone', guildId: 'g' }]))
            .mockReturnValueOnce(lean([]));
        await tm.sweepIdleTickets(c, {}, NOW);
        expect(Ticket.updateOne).not.toHaveBeenCalled();
    });

    test('does nothing when turned off', async () => {
        await tm.sweepIdleTickets(client({}), { TICKET_IDLE_HOURS: '0' }, NOW);
        expect(Ticket.find).not.toHaveBeenCalled();
    });
});

describe('closes that were cut short', () => {
    const { getModLogChannel } = require('../src/utils/auditLog');
    const STUCK = {
        _id: 't5', number: 5, type: 'bug', openerId: 'u1', channelId: 'c1', guildId: 'g', summary: 's',
        status: 'closed', closedById: 'staff1', closePending: true, transcriptLastMessageId: null,
    };
    let posted;

    function setup(ticket, channelOver = {}) {
        const channel = {
            id: 'c1', lastMessageId: '900', send: jest.fn(async () => ({})),
            messages: { fetch: jest.fn(async () => new Map()) }, delete: jest.fn(async () => ({})), ...channelOver,
        };
        Ticket.find.mockReturnValueOnce(lean([ticket]));
        const guild = { id: 'g', name: 'G', channels: { cache: new Map() } };
        const client = { user: { id: 'bot', tag: 'bot#1' }, guilds: { cache: new Map([['g', guild]]) }, channels: { cache: new Map([['c1', channel]]) } };
        return { channel, client, guild };
    }

    beforeEach(() => {
        jest.useFakeTimers();
        posted = jest.fn(async () => ({}));
        getModLogChannel.mockResolvedValue({ send: posted });
    });
    afterEach(() => jest.useRealTimers());

    test('only closes marked pending are looked up, so older records are never touched', async () => {
        const { client } = setup(STUCK);
        await tm.finishStuckCloses(client, NOW);
        expect(Ticket.find.mock.calls[0][0]).toMatchObject({ status: 'closed', closePending: true });
        expect(Ticket.find.mock.calls[0][0].closedAt.$lt.getTime()).toBeLessThan(NOW);
        await jest.runAllTimersAsync();
    });

    test('an unsaved transcript is saved before the channel goes', async () => {
        const { client, channel } = setup(STUCK);
        await tm.finishStuckCloses(client, NOW);
        expect(posted).toHaveBeenCalledTimes(1);
        expect(channel.delete).not.toHaveBeenCalled();
        await jest.runAllTimersAsync();
        expect(channel.delete).toHaveBeenCalledTimes(1);
    });

    test('a transcript that still cannot be saved keeps the channel', async () => {
        const { client, channel } = setup(STUCK);
        posted.mockRejectedValue(new Error('50013'));
        await tm.finishStuckCloses(client, NOW);
        await jest.runAllTimersAsync();
        expect(channel.delete).not.toHaveBeenCalled();
    });

    test('a saved transcript is not posted twice', async () => {
        const { client, channel } = setup({ ...STUCK, transcriptLastMessageId: '900' });
        await tm.finishStuckCloses(client, NOW);
        expect(posted).not.toHaveBeenCalled();
        expect(channel.delete).toHaveBeenCalledTimes(1);
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 't5' }, { closePending: false });
    });

    test('messages written after the transcript are saved too', async () => {
        const { client, channel } = setup({ ...STUCK, transcriptLastMessageId: '900' }, { lastMessageId: '1000' });
        await tm.finishStuckCloses(client, NOW);
        expect(posted).toHaveBeenCalledTimes(1);
        await jest.runAllTimersAsync();
        expect(channel.delete).toHaveBeenCalledTimes(1);
    });

    test('a channel that is already gone ends the close, but not during an outage', async () => {
        const gone = setup(STUCK);
        gone.client.channels.cache.clear();
        await tm.finishStuckCloses(gone.client, NOW);
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 't5' }, { closePending: false });
        Ticket.updateOne.mockClear();
        const outage = setup(STUCK);
        outage.client.channels.cache.clear();
        outage.guild.available = false;
        await tm.finishStuckCloses(outage.client, NOW);
        expect(Ticket.updateOne).not.toHaveBeenCalled();
    });
});

describe('activity outside the ticket category', () => {
    test('a ticket channel without the category still records activity', async () => {
        const env = { TICKET_CATEGORY_ID: '' };
        expect(await tm.noteTicketActivity({ channelId: 'c77', channel: { parentId: null, name: 'install-0077' } }, NOW, env)).toBe(true);
        expect(Ticket.updateOne).toHaveBeenCalledWith({ channelId: 'c77', status: 'open' }, expect.any(Object));
    });

    test('ordinary channels are still ignored', () => {
        expect(tm.looksLikeTicket({ name: 'general', parentId: null }, 'cat')).toBe(false);
        expect(tm.looksLikeTicket({ name: 'bug-42', parentId: null }, '')).toBe(false);
        expect(tm.looksLikeTicket({ name: 'bug-0042', parentId: null }, '')).toBe(true);
    });
});
