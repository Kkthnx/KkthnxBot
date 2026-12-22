/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Approve and deny take an optional reason, tell the author, and end the vote.

jest.mock('../src/database/SuggestionSchema', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const { PermissionFlagsBits, PermissionsBitField } = require('discord.js');
const Suggestion = require('../src/database/SuggestionSchema');
const sm = require('../src/utils/suggestionManager');

let row;
let author;
const matches = q => q.messageId === row.messageId && (!q.status || q.status === row.status);

beforeEach(() => {
    jest.clearAllMocks();
    row = { guildId: 'g', channelId: 'c', messageId: 'm', authorId: 'author', text: 'Add a clock', upvotes: ['u'], downvotes: [], status: 'pending' };
    Suggestion.findOne.mockImplementation(q => ({ lean: async () => (matches(q) ? { ...row } : null) }));
    Suggestion.findOneAndUpdate.mockImplementation((q, u) => ({
        lean: async () => {
            if (!matches(q)) return null;
            Object.assign(row, u.$set);
            if (u.$addToSet?.upvotes) row.upvotes = [...row.upvotes, u.$addToSet.upvotes];
            return { ...row };
        },
    }));
    author = { tag: 'author#1', displayAvatarURL: () => 'https://cdn/a.png', send: jest.fn(async () => {}) };
});

function interaction(customId, { staff = true, reason = '' } = {}) {
    return {
        customId, message: { id: 'm' }, user: { id: 'mod' }, guild: { id: 'g', name: 'KkthnxUI' },
        member: { permissions: new PermissionsBitField(staff ? PermissionFlagsBits.ManageGuild : 0n) },
        client: { users: { fetch: jest.fn(async () => author) } },
        fields: { getTextInputValue: () => reason },
        showModal: jest.fn(async () => {}), reply: jest.fn(async () => {}), deferUpdate: jest.fn(async () => {}),
        editReply: jest.fn(async () => {}), followUp: jest.fn(async () => {}),
    };
}

/** Clicks Approve or Deny, then submits the form it opens. */
async function decide(action, opts) {
    const click = interaction(sm.BTN[action], opts);
    await sm.handleSuggestionButton(click);
    const modal = click.showModal.mock.calls[0][0].toJSON();
    const submit = interaction(modal.custom_id, opts);
    await sm.handleSuggestionModal(submit);
    return { modal, submit };
}

test('the form asks for an optional reason and fits the suggest: route', async () => {
    const { modal } = await decide('approve');
    expect(modal.custom_id).toMatch(/^suggest:/);
    expect(modal.components[0].components[0].required).toBe(false);
});

test('a decision stores the reason, shows it, and disables every button', async () => {
    const { submit } = await decide('deny', { reason: '  Blizzard blocks this  ' });
    expect(row).toMatchObject({ status: 'denied', decisionReason: 'Blizzard blocks this', decidedById: 'mod' });
    const [post] = submit.editReply.mock.calls[0];
    expect(JSON.stringify(post.embeds[0])).toContain('Blizzard blocks this');
    expect(post.components[0].components.every(b => b.data.disabled)).toBe(true);
});

test('the author gets a DM with the result, the reason and a link', async () => {
    await decide('approve', { reason: 'Great idea' });
    const text = JSON.stringify(author.send.mock.calls[0][0]);
    for (const part of ['approved', 'Great idea', 'Add a clock', 'https://discord.com/channels/g/c/m']) expect(text).toContain(part);
});

test('closed DMs change nothing for staff', async () => {
    author.send.mockRejectedValue(Object.assign(new Error('Cannot send messages to this user'), { code: 50007 }));
    const { submit } = await decide('approve');
    expect(row.status).toBe('approved');
    expect(submit.followUp).not.toHaveBeenCalled();
});

test('a second decision is refused and does not DM again', async () => {
    await decide('approve');
    const { submit } = await decide('deny');
    expect(row.status).toBe('approved');
    expect(author.send).toHaveBeenCalledTimes(1);
    expect(submit.followUp.mock.calls[0][0].content).toMatch(/already approved/i);
});

test('members cannot decide, by button or by form', async () => {
    const click = interaction(sm.BTN.approve, { staff: false });
    await sm.handleSuggestionButton(click);
    expect(click.showModal).not.toHaveBeenCalled();
    const { modal } = await decide('approve');
    row.status = 'pending';
    await sm.handleSuggestionModal(interaction(modal.custom_id, { staff: false }));
    expect(row.status).toBe('pending');
});

test('a vote counts while open and is acknowledged first', async () => {
    const i = interaction(sm.BTN.up);
    await sm.handleSuggestionButton(i);
    expect(row.upvotes).toEqual(['u', 'mod']);
    expect(i.deferUpdate.mock.invocationCallOrder[0]).toBeLessThan(Suggestion.findOne.mock.invocationCallOrder[0]);
});

test('a vote that lands after the decision is refused by the update itself', async () => {
    // Decided between the read and the write.
    Suggestion.findOne.mockImplementationOnce(() => ({
        lean: async () => { const seen = { ...row }; row.status = 'approved'; return seen; },
    }));
    const i = interaction(sm.BTN.up);
    await sm.handleSuggestionButton(i);
    expect(row.upvotes).toEqual(['u']);
    expect(i.followUp.mock.calls[0][0].content).toMatch(/voting is closed/i);
    // A post decided before buttons were disabled gets them disabled now.
    expect(i.editReply.mock.calls[0][0].components[0].components[0].data.disabled).toBe(true);
});

describe('refreshSuggestionPosts', () => {
    const embeds = [{ author: { name: 'author#1', iconURL: 'https://cdn/a.png' } }];

    test('redraws the counts and keeps the author line', async () => {
        const edit = jest.fn(async () => {});
        const client = { channels: { cache: new Map([['c', { messages: { fetch: async () => ({ embeds, edit }) } }]]) } };
        row.upvotes = [];
        await sm.refreshSuggestionPosts(client, ['m']);
        const json = edit.mock.calls[0][0].embeds[0].toJSON();
        expect(json.author.name).toBe('author#1');
        expect(json.fields.find(f => f.name === 'Votes').value).toContain('👍 0');
    });

    test('one failure does not stop the rest, and decided posts are left alone', async () => {
        const fetch = jest.fn(async () => { throw new Error('HTTP 500'); });
        const client = { channels: { cache: new Map([['c', { messages: { fetch } }]]) } };
        await sm.refreshSuggestionPosts(client, ['m', 'm']);
        expect(fetch).toHaveBeenCalledTimes(2);
        row.status = 'denied';
        await sm.refreshSuggestionPosts(client, ['m']);
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});

test('the bot routes the button and the submitted form to the decision', async () => {
    const { execute } = require('../src/events/interactionCreate');
    // A real interaction answers yes to one kind only.
    const kinds = kind => Object.fromEntries(['ChatInputCommand', 'Autocomplete', 'ModalSubmit', 'StringSelectMenu', 'Button'].map(k => [`is${k}`, () => k === kind]));

    const click = Object.assign(interaction(sm.BTN.approve), kinds('Button'));
    await execute(click, {});
    const modal = click.showModal.mock.calls[0][0].toJSON();

    await execute(Object.assign(interaction(modal.custom_id, { reason: 'Yes' }), kinds('ModalSubmit')), {});
    expect(row).toMatchObject({ status: 'approved', decisionReason: 'Yes' });
});
