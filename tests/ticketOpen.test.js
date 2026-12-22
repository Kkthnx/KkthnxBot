/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Opening a ticket must always answer the member, and opening and closing in
// a loop must not keep making new staff channels.

jest.mock('../src/database/TicketSchema', () => ({
    findOne: jest.fn(() => ({ lean: async () => null })),
    updateOne: jest.fn(async () => ({})),
    create: jest.fn(),
    deleteOne: jest.fn(async () => ({})),
}));
jest.mock('../src/database/BotStateSchema', () => ({ findOneAndUpdate: jest.fn(async () => ({ ticketSeq: 7 })) }));
jest.mock('../src/utils/auditLog', () => ({ getModLogChannel: jest.fn(async () => null) }));
jest.mock('../src/utils/moderationManager', () => ({ logModAction: jest.fn(async () => {}) }));

const Ticket = require('../src/database/TicketSchema');
const cooldowns = require('../src/utils/commandCooldowns');
const tm = require('../src/utils/ticketManager');

function submit({ send = jest.fn(async () => {}) } = {}) {
    const channel = { id: 'c9', send };
    return {
        customId: `${tm.ID.modal}question`,
        user: { id: 'u1', tag: 'user#0001' },
        guild: {
            id: 'g',
            channels: { cache: new Map(), create: jest.fn(async () => channel) },
            roles: { everyone: { id: 'g' }, cache: new Map() },
            members: { me: { id: 'bot' } },
        },
        fields: { getTextInputValue: id => (id === 'ticket_summary' ? 'Bags will not open' : '') },
        deferReply: jest.fn(async () => {}),
        editReply: jest.fn(async () => {}),
        channel,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    cooldowns._clearAll();
    Ticket.create.mockImplementation(async doc => ({ ...doc, _id: 'x', save: jest.fn(async () => {}) }));
});

test('a failed opening message still answers the member', async () => {
    const i = submit({ send: jest.fn(async () => { throw new Error('Missing Access'); }) });
    await tm.handleModalSubmit(i);
    expect(i.editReply).toHaveBeenCalledWith('Ticket opened: <#c9>');
});

test('a second ticket within the cooldown is refused before any channel is made', async () => {
    await tm.handleModalSubmit(submit());
    const again = submit();
    await tm.handleModalSubmit(again);
    expect(again.editReply.mock.calls[0][0]).toMatch(/You just opened a ticket\. Try again in \d+s\./);
    expect(again.guild.channels.create).not.toHaveBeenCalled();
    expect(Ticket.create).toHaveBeenCalledTimes(1);
});

test('a second form while the first channel is being made leaves the first ticket open', async () => {
    Ticket.findOne.mockReturnValueOnce({ lean: async () => ({ _id: 'x', status: 'open', channelId: null, createdAt: new Date() }) });
    const again = submit();
    await tm.handleModalSubmit(again);
    expect(Ticket.updateOne).not.toHaveBeenCalled();
    expect(Ticket.create).not.toHaveBeenCalled();
    expect(again.editReply.mock.calls[0][0]).toMatch(/being opened/);
});
