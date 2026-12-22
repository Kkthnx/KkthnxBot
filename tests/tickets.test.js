/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Tickets must stay private, never open twice for one member, and never lose
// the conversation when closing goes wrong.

jest.mock('../src/database/TicketSchema', () => ({
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(async () => ({})),
    create: jest.fn(),
    deleteOne: jest.fn(async () => ({})),
}));
jest.mock('../src/database/BotStateSchema', () => ({ findOneAndUpdate: jest.fn(async () => ({ ticketSeq: 7 })) }));
jest.mock('../src/utils/auditLog', () => ({ getModLogChannel: jest.fn(async () => null) }));
jest.mock('../src/utils/moderationManager', () => ({ logModAction: jest.fn(async () => {}) }));

const { PermissionFlagsBits } = require('discord.js');
const Ticket = require('../src/database/TicketSchema');
const { getModLogChannel } = require('../src/utils/auditLog');
const tm = require('../src/utils/ticketManager');

const lean = value => ({ lean: async () => value });
const OPEN = { _id: 'x', guildId: 'g', number: 7, openerId: 'u1', type: 'bug', status: 'open', channelId: 'c1', summary: 's' };

beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.TICKET_TRANSCRIPT_CHANNEL_ID;
});

describe('pure helpers', () => {
    test('channel names follow the lowercase hyphen rule', () => {
        expect(tm.channelNameFor('bug', 7)).toBe('bug-0007');
        expect(tm.channelNameFor('question', 12345)).toBe('question-12345');
    });

    test('settings keep only real role ids', () => {
        const s = tm.ticketSettings({ TICKET_STAFF_ROLE_IDS: '123456789012345678, nope ,234567890123456789' });
        expect(s.staffRoleIds).toEqual(['123456789012345678', '234567890123456789']);
    });

    test('overwrites hide the channel from everyone and skip deleted roles', () => {
        const ow = tm.buildOverwrites({
            everyoneId: 'g', openerId: 'u1', botId: 'bot', staffRoleIds: ['r1', 'gone'], existingRoleIds: new Set(['r1']),
        });
        expect(ow.find(o => o.id === 'g').deny).toContain(PermissionFlagsBits.ViewChannel);
        expect(ow.find(o => o.id === 'u1').allow).toContain(PermissionFlagsBits.ViewChannel);
        expect(ow.find(o => o.id === 'bot').allow).toContain(PermissionFlagsBits.ManageChannels);
        expect(ow.some(o => o.id === 'r1')).toBe(true);
        expect(ow.some(o => o.id === 'gone')).toBe(false);
        expect(ow.find(o => o.id === 'u1').allow).not.toContain(PermissionFlagsBits.ManageMessages);
    });

    test('staff is a staff role or Manage Messages', () => {
        const member = (roles, manage = false) => ({ roles: { cache: new Map(roles.map(r => [r, {}])) }, permissions: { has: () => manage } });
        expect(tm.isStaff(member(['r1']), ['r1'])).toBe(true);
        expect(tm.isStaff(member([]), ['r1'])).toBe(false);
        expect(tm.isStaff(member([], true), [])).toBe(true);
        expect(tm.isStaff(null, ['r1'])).toBe(false);
    });

    test('transcript is oldest first and keeps embeds and files', () => {
        const msgs = [
            { createdTimestamp: 2000, author: { tag: 'helper', id: 'h' }, content: 'try a reinstall', embeds: [], attachments: new Map() },
            { createdTimestamp: 1000, author: { tag: 'bot', id: 'b' }, content: '', embeds: [{ title: 'Ticket #7, Bug', description: 'broken bags' }], attachments: new Map() },
            { createdTimestamp: 3000, author: { tag: 'user', id: 'u1' }, content: 'ok', embeds: [], attachments: new Map([['a', { name: 'err.png', url: 'https://cdn/err.png' }]]) },
        ];
        const text = tm.formatTranscript({ ...OPEN, createdAt: new Date(0) }, msgs, 'KkthnxUI');
        const body = text.split('\n').slice(4).join('\n');
        expect(text.startsWith('Ticket #7 (Bug) in KkthnxUI')).toBe(true);
        expect(body.indexOf('broken bags')).toBeLessThan(body.indexOf('try a reinstall'));
        expect(body).toContain('[file] err.png https://cdn/err.png');
    });
});

test('the transcript header names the version the member gave', () => {
    expect(tm.formatTranscript({ ...OPEN, version: '11.1.1 Forever' }, [], 'G')).toContain('Version: 11.1.1 Forever');
    expect(tm.formatTranscript(OPEN, [], 'G')).toContain('Version: Not given');
});

describe('builders', () => {
    test('panel has one button per type and they route to open', () => {
        const json = tm.buildPanel().components[0].toJSON();
        expect(json.components.map(c => c.custom_id)).toEqual(['ticket:open:bug', 'ticket:open:install', 'ticket:open:profile', 'ticket:open:question']);
    });

    test('modal labels fit Discord limits', () => {
        for (const type of Object.keys(tm.TYPES)) {
            const json = tm.buildModal(type).toJSON();
            for (const row of json.components) {
                const input = row.components[0];
                expect(input.label.length).toBeLessThanOrEqual(45);
                expect((input.placeholder || '').length).toBeLessThanOrEqual(100);
            }
        }
    });

    test('opening message pings only the opener', () => {
        expect(tm.buildOpening(OPEN).allowedMentions).toEqual({ users: ['u1'] });
    });
});

function closeInteraction({ userId = 'u1', staff = false } = {}) {
    const channel = {
        id: 'c1',
        messages: { fetch: jest.fn(async () => Object.assign(new Map(), { last: () => null })) },
        delete: jest.fn(async () => {}),
        send: jest.fn(async () => {}),
    };
    return {
        channelId: 'c1',
        channel,
        guild: { id: 'g', name: 'KkthnxUI', channels: { cache: new Map() }, client: { users: { fetch: jest.fn(async () => opener) } } },
        user: { id: userId, tag: userId },
        member: { permissions: { has: () => staff }, roles: { cache: new Map() } },
        deferReply: jest.fn(async () => {}),
        editReply: jest.fn(async () => {}),
        followUp: jest.fn(async () => {}),
    };
}
const opener = { send: jest.fn(async () => {}) };

describe('closeTicket', () => {
    test('a stranger cannot close someone else\'s ticket', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        const i = closeInteraction({ userId: 'u2' });
        await tm.closeTicket(i);
        expect(i.editReply.mock.calls[0][0]).toMatch(/Only the member/);
        expect(Ticket.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('a second close while one is running is refused', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean(null));
        const i = closeInteraction();
        await tm.closeTicket(i);
        expect(i.editReply.mock.calls[0][0]).toMatch(/already closing/);
    });

    test('no transcript destination reopens the ticket and keeps the channel', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue(null);
        const i = closeInteraction();
        await tm.closeTicket(i);
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 'x' }, expect.objectContaining({ status: 'open' }));
        expect(i.channel.delete).not.toHaveBeenCalled();
    });

    test('a failed transcript post reopens the ticket', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue({ send: jest.fn(async () => { throw new Error('50013'); }) });
        const i = closeInteraction({ userId: 'staff', staff: true });
        await tm.closeTicket(i);
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 'x' }, expect.objectContaining({ status: 'open' }));
        expect(i.followUp.mock.calls[0][0]).toMatch(/could not be saved/);
    });

    test('a saved transcript deletes the channel after the delay', async () => {
        jest.useFakeTimers();
        const send = jest.fn(async () => {});
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue({ send });
        const i = closeInteraction();
        await tm.closeTicket(i, 'solved');
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0].files[0].name).toBe('ticket-0007.txt');
        expect(i.channel.delete).not.toHaveBeenCalled();
        jest.runAllTimers();
        expect(i.channel.delete).toHaveBeenCalled();
        jest.useRealTimers();
    });
});

describe('closing inside the reply window', () => {
    test('close answers Discord before it touches the database', async () => {
        const i = closeInteraction();
        i.deferReply.mockRejectedValue(new Error('Unknown interaction'));
        await expect(tm.closeTicket(i)).rejects.toThrow('Unknown interaction');
        expect(Ticket.findOne).not.toHaveBeenCalled();
        expect(Ticket.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('a failed edit after the claim still saves the transcript', async () => {
        jest.useFakeTimers();
        const send = jest.fn(async () => {});
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue({ send });
        const i = closeInteraction();
        i.editReply.mockRejectedValue(new Error('network'));
        i.channel.send.mockRejectedValue(new Error('network'));
        await tm.closeTicket(i);
        expect(send).toHaveBeenCalledTimes(1);
        jest.runAllTimers();
        jest.useRealTimers();
    });

    test('the close button defers before the lookup', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        const i = { ...closeInteraction(), customId: tm.ID.close };
        await tm.handleTicketButton(i);
        expect(i.deferReply.mock.invocationCallOrder[0]).toBeLessThan(Ticket.findOne.mock.invocationCallOrder[0]);
        expect(i.editReply.mock.calls[0][0].components).toHaveLength(1);
    });

    test('a close marks itself pending, then records how far the transcript reached, then finishes', async () => {
        jest.useFakeTimers();
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue({ send: jest.fn(async () => {}) });
        const i = closeInteraction();
        const last = { id: '900', createdTimestamp: 1, content: 'bye', embeds: [] };
        i.channel.messages.fetch.mockResolvedValue(Object.assign(new Map([['900', last]]), { last: () => last }));
        await tm.closeTicket(i);
        expect(Ticket.findOneAndUpdate.mock.calls[0][1]).toMatchObject({ status: 'closed', closePending: true });
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 'x' }, { transcriptLastMessageId: '900' });
        expect(Ticket.updateOne).not.toHaveBeenCalledWith({ _id: 'x' }, { closePending: false });
        await jest.runAllTimersAsync();
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 'x' }, { closePending: false });
        jest.useRealTimers();
    });

    test('a channel that could not be deleted stays pending', async () => {
        jest.useFakeTimers();
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue({ send: jest.fn(async () => {}) });
        const i = closeInteraction();
        i.channel.delete.mockRejectedValue(new Error('500'));
        await tm.closeTicket(i);
        await jest.runAllTimersAsync();
        expect(Ticket.updateOne).not.toHaveBeenCalledWith({ _id: 'x' }, { closePending: false });
        jest.useRealTimers();
    });
});

describe('opening', () => {
    test('a ticket whose channel is still being made is left open', async () => {
        Ticket.findOne.mockReturnValue(lean({ ...OPEN, channelId: null, createdAt: new Date() }));
        const i = {
            customId: 'ticket:open:bug',
            user: { id: 'u1' },
            guild: { id: 'g', channels: { cache: new Map() } },
            reply: jest.fn(async () => {}),
            showModal: jest.fn(),
        };
        await tm.handleTicketButton(i);
        expect(Ticket.updateOne).not.toHaveBeenCalled();
        expect(i.showModal).not.toHaveBeenCalled();
        expect(i.reply.mock.calls[0][0].content).toMatch(/being opened/);
    });

    test('a ticket that never got its channel is closed once it is old', async () => {
        Ticket.findOne.mockReturnValue(lean({ ...OPEN, channelId: null, createdAt: new Date(Date.now() - 10 * 60 * 1000) }));
        const i = {
            customId: 'ticket:open:bug',
            user: { id: 'u1' },
            guild: { id: 'g', channels: { cache: new Map() } },
            reply: jest.fn(async () => {}),
            showModal: jest.fn(async () => {}),
        };
        await tm.handleTicketButton(i);
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 'x', status: 'open' }, expect.objectContaining({ status: 'closed' }));
        expect(i.showModal).toHaveBeenCalled();
    });

    test('a member with a live ticket is pointed at it instead of a new form', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        const i = {
            customId: 'ticket:open:bug',
            user: { id: 'u1' },
            guild: { id: 'g', channels: { cache: new Map([['c1', {}]]) } },
            reply: jest.fn(async () => {}),
            showModal: jest.fn(),
        };
        await tm.handleTicketButton(i);
        expect(i.showModal).not.toHaveBeenCalled();
        expect(i.reply.mock.calls[0][0].content).toContain('<#c1>');
    });

    test('a ticket whose channel vanished is closed and a new form opens', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        const i = {
            customId: 'ticket:open:bug',
            user: { id: 'u1' },
            guild: { id: 'g', channels: { cache: new Map() } },
            reply: jest.fn(async () => {}),
            showModal: jest.fn(async () => {}),
        };
        await tm.handleTicketButton(i);
        expect(Ticket.updateOne).toHaveBeenCalledWith({ _id: 'x', status: 'open' }, expect.objectContaining({ status: 'closed' }));
        expect(i.showModal).toHaveBeenCalled();
    });

    test('a slow database still opens the form inside the reply window', async () => {
        jest.useFakeTimers();
        Ticket.findOne.mockReturnValue({ lean: () => new Promise(() => {}) });
        const i = {
            customId: 'ticket:open:bug',
            user: { id: 'u1' },
            guild: { id: 'g', channels: { cache: new Map() } },
            reply: jest.fn(async () => {}),
            showModal: jest.fn(async () => {}),
        };
        const pending = tm.handleTicketButton(i);
        await jest.advanceTimersByTimeAsync(tm.OPEN_CHECK_BUDGET_MS);
        await pending;
        expect(i.showModal).toHaveBeenCalled();
        expect(i.reply).not.toHaveBeenCalled();
        jest.useRealTimers();
    });

    test('an unknown ticket type does nothing', async () => {
        const i = { customId: 'ticket:open:nope', reply: jest.fn(async () => {}), showModal: jest.fn() };
        await tm.handleTicketButton(i);
        expect(i.showModal).not.toHaveBeenCalled();
        expect(Ticket.findOne).not.toHaveBeenCalled();
    });
});

describe('transcript copy for the member', () => {
    test('a closed ticket DMs the opener the transcript', async () => {
        jest.useFakeTimers();
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue({ send: jest.fn(async () => {}) });
        const i = closeInteraction();
        await tm.closeTicket(i, 'solved');
        expect(i.guild.client.users.fetch).toHaveBeenCalledWith('u1');
        expect(opener.send.mock.calls[0][0].files[0].name).toBe('ticket-0007.txt');
        jest.runAllTimers();
        jest.useRealTimers();
    });

    test('closed DMs never fail the close', async () => {
        const guild = { name: 'KkthnxUI', client: { users: { fetch: async () => ({ send: async () => { throw new Error('50007'); } }) } } };
        expect(await tm.sendTranscriptToOpener(guild, OPEN, 'text')).toBe(false);
    });

    test('no transcript is sent when the close failed', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue(null);
        const i = closeInteraction();
        await tm.closeTicket(i);
        expect(i.guild.client.users.fetch).not.toHaveBeenCalled();
    });
});

describe('screenshots outlive the ticket channel', () => {
    const MB = 1024 * 1024;
    let n = 0;
    const msg = (...files) => ({
        id: String(++n), createdTimestamp: n, content: '', author: { id: 'u1' },
        attachments: new Map(files.map((f, k) => [String(k), { name: 'a.png', url: `https://cdn/${n}/${k}`, contentType: 'image/png', size: MB, ...f }])),
    });

    test('only images are kept, oldest first', () => {
        const kept = tm.imagesToKeep([msg({ name: 'one.png' }), msg({ name: 'log.txt', contentType: 'text/plain' }, { name: 'x', contentType: null }), msg({ name: 'two.png' })]);
        expect(kept.map(a => a.name)).toEqual(['one.png', 'two.png']);
    });

    test('at most ten files and 9 MB, and one huge file does not crowd out the rest', () => {
        expect(tm.imagesToKeep(Array.from({ length: 14 }, () => msg({ size: 1000 })))).toHaveLength(10);
        expect(tm.imagesToKeep(Array.from({ length: 14 }, () => msg({})))).toHaveLength(9);
        expect(tm.imagesToKeep([msg({ name: 'small.png' }), msg({ name: 'huge.png', size: 50 * MB })]).map(a => a.name)).toEqual(['small.png']);
        expect(tm.imagesToKeep([])).toEqual([]);
    });

    test.each([['saved', false], ['refused by Discord', true]])('the ticket still closes when images are %s', async (_, fails) => {
        const send = jest.fn(async (m) => { if (fails && /^Images/.test(m.content || '')) throw new Error('Request entity too large'); });
        getModLogChannel.mockResolvedValue({ send });
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        const i = closeInteraction();
        const shot = msg({});
        i.channel.messages.fetch = jest.fn(async () => Object.assign(new Map([[shot.id, shot]]), { last: () => shot }));
        jest.useFakeTimers();
        try {
            await tm.closeTicket(i);
        } finally {
            jest.useRealTimers();
        }
        expect(send.mock.calls[1][0].files).toHaveLength(1);
        expect(Ticket.updateOne).toHaveBeenLastCalledWith({ _id: 'x' }, { transcriptLastMessageId: shot.id });
    });
});

describe('ticket add and remove', () => {
    function guestInteraction({ staff = true } = {}) {
        return {
            channelId: 'c1',
            channel: { send: jest.fn(async () => {}), permissionOverwrites: { edit: jest.fn(async () => {}), delete: jest.fn(async () => {}) } },
            user: { id: 'staff', tag: 'staff' },
            deferReply: jest.fn(async () => {}),
            editReply: jest.fn(async () => {}),
            member: { permissions: { has: () => staff }, roles: { cache: new Map() } },
            reply: jest.fn(async () => {}),
        };
    }

    test('staff can add a member, who gets view and send', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        const i = guestInteraction();
        await tm.setTicketGuest(i, { id: 'dev', bot: false }, true);
        expect(i.channel.permissionOverwrites.edit).toHaveBeenCalledWith('dev', expect.objectContaining({ ViewChannel: true, SendMessages: true }), expect.any(Object));
        const posted = i.channel.send.mock.calls[0][0];
        expect(posted.content).toMatch(/<@dev> was added/);
        expect(posted.allowedMentions).toEqual({ users: ['dev'] });
        // The database is asked only after Discord has its answer.
        expect(i.deferReply.mock.invocationCallOrder[0]).toBeLessThan(Ticket.findOne.mock.invocationCallOrder.at(-1));
    });

    test('non-staff cannot change who is in a ticket', async () => {
        const i = guestInteraction({ staff: false });
        await tm.setTicketGuest(i, { id: 'dev', bot: false }, true);
        expect(i.channel.permissionOverwrites.edit).not.toHaveBeenCalled();
        expect(i.reply.mock.calls[0][0].content).toMatch(/Only support staff/);
    });

    test('the opener cannot be removed from their own ticket', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        const i = guestInteraction();
        await tm.setTicketGuest(i, { id: 'u1', bot: false }, false);
        expect(i.channel.permissionOverwrites.delete).not.toHaveBeenCalled();
    });

    test('removing someone deletes their overwrite', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        const i = guestInteraction();
        await tm.setTicketGuest(i, { id: 'dev', bot: false }, false);
        expect(i.channel.permissionOverwrites.delete).toHaveBeenCalledWith('dev', expect.any(String));
    });
});


describe('closing when the opener leaves', () => {
    function leaver({ channel = { id: 'c1', messages: { fetch: jest.fn(async () => Object.assign(new Map(), { last: () => null })) }, delete: jest.fn(async () => {}), send: jest.fn(async () => {}) } } = {}) {
        return {
            id: 'u1',
            guild: {
                id: 'g', name: 'KkthnxUI',
                channels: { cache: new Map(channel ? [['c1', channel]] : []) },
                client: { user: { id: 'bot', tag: 'bot' }, users: { fetch: jest.fn(async () => null) } },
            },
            channel,
        };
    }

    test('the ticket closes with a transcript', async () => {
        jest.useFakeTimers();
        const send = jest.fn(async () => {});
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue({ send });
        const m = leaver();
        expect(await tm.closeTicketForLeaver(m)).toBe(true);
        expect(Ticket.findOneAndUpdate.mock.calls[0][1]).toMatchObject({ closedById: 'bot', closeReason: 'The member left the server' });
        expect(send).toHaveBeenCalledTimes(1);
        jest.runAllTimers();
        expect(m.channel.delete).toHaveBeenCalled();
        jest.useRealTimers();
    });

    test('members without an open ticket are a no-op', async () => {
        Ticket.findOne.mockReturnValue(lean(null));
        expect(await tm.closeTicketForLeaver(leaver())).toBe(false);
        expect(Ticket.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('a failed transcript keeps the ticket open and says why', async () => {
        Ticket.findOne.mockReturnValue(lean(OPEN));
        Ticket.findOneAndUpdate.mockReturnValue(lean({ ...OPEN, status: 'closed' }));
        getModLogChannel.mockResolvedValue(null);
        const m = leaver();
        expect(await tm.closeTicketForLeaver(m)).toBe(false);
        expect(m.channel.send).toHaveBeenCalledWith(expect.stringMatching(/stays open/));
    });
});
