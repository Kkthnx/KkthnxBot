/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// These tests exist to keep the code and PRIVACY.md from drifting apart. An
// export that understates what's held, or a deletion that quietly leaves
// something behind, is the kind of bug you only find when somebody asks.

const MODELS = {
    InfractionSchema: 'Infraction',
    ReminderSchema: 'Reminder',
    GiveawaySchema: 'Giveaway',
    SuggestionSchema: 'Suggestion',
    TagSchema: 'Tag',
    TicketSchema: 'Ticket',
    BugReportSchema: 'BugReport',
    UnansweredSchema: 'Unanswered',
};

// One shared record of every call, so a test can assert which collections were
// touched and how.
const calls = [];

function fakeModel(name) {
    const query = (value) => {
        const q = { lean: () => Promise.resolve(value), sort: () => q, limit: jest.fn(() => q) };
        return q;
    };
    return {
        find: jest.fn((filter, projection) => { calls.push({ name, op: 'find', filter, projection }); return query([]); }),
        findOne: jest.fn((filter, projection) => { calls.push({ name, op: 'findOne', filter, projection }); return query(null); }),
        deleteOne: jest.fn(filter => { calls.push({ name, op: 'deleteOne', filter }); return Promise.resolve({ deletedCount: 1 }); }),
        deleteMany: jest.fn(filter => { calls.push({ name, op: 'deleteMany', filter }); return Promise.resolve({ deletedCount: 2 }); }),
        updateMany: jest.fn((filter, update) => { calls.push({ name, op: 'updateMany', filter, update }); return Promise.resolve({ modifiedCount: 1 }); }),
        countDocuments: jest.fn(filter => { calls.push({ name, op: 'countDocuments', filter }); return Promise.resolve(3); }),
    };
}

for (const [file, name] of Object.entries(MODELS)) {
    jest.doMock(`../src/database/${file}`, () => fakeModel(name));
}

const mockRefresh = jest.fn(async () => {});
jest.doMock('../src/utils/suggestionManager', () => ({ refreshSuggestionPosts: mockRefresh }));

const { exportUserData, deleteUserData, handleForgetConfirm } = require('../src/utils/privacyManager');

const GUILD = 'g1';
const USER = 'u1';

function touched(name, op) {
    return calls.filter(c => c.name === name && c.op === op);
}

beforeEach(() => { calls.length = 0; });

describe('exportUserData', () => {
    beforeEach(async () => { await exportUserData(GUILD, USER); });

    test('reads every collection that keys on a person', () => {
        // If a new user-keyed collection is added, this is the list to extend,
        // along with the PRIVACY.md table.
        for (const name of Object.values(MODELS)) {
            expect(calls.some(c => c.name === name)).toBe(true);
        }
    });

    test('scopes every read to the one guild', () => {
        for (const call of calls) {
            expect(call.filter.guildId).toBe(GUILD);
        }
    });

    test('returns the documented shape even when the user has nothing stored', async () => {
        const out = await exportUserData(GUILD, USER);
        expect(out).toMatchObject({
            guildId: GUILD,
            userId: USER,
            infractions: [],
            reminders: [],
            giveawayEntries: [],
            suggestions: [],
            tags: [],
            tickets: [],
            bugReports: [],
            unansweredQuestions: [],
        });
        expect(typeof out.exportedAt).toBe('string');
    });
});

describe('deleteUserData', () => {
    let result;
    beforeEach(async () => { result = await deleteUserData(GUILD, USER); });

    test('deletes reminders outright', () => {
        expect(touched('Reminder', 'deleteMany')).toHaveLength(1);
    });

    test('takes their votes off suggestions', () => {
        const [votes] = touched('Suggestion', 'updateMany');
        expect(votes.filter.$or).toEqual([{ upvotes: USER }, { downvotes: USER }]);
        expect(votes.update).toEqual({ $pull: { upvotes: USER, downvotes: USER } });
        expect(result.votesRemoved).toBe(1);
    });

    test('keeps giveaway wins, hosted giveaways and tags, and counts them', () => {
        expect(touched('Giveaway', 'countDocuments').map(c => c.filter)).toEqual(expect.arrayContaining([
            { guildId: GUILD, winners: USER }, { guildId: GUILD, hostId: USER },
        ]));
        expect(result).toMatchObject({ winsKept: 3, giveawaysHostedKept: 3, tagsKept: 3 });
    });

    test('the confirmation names everything that was kept', async () => {
        const editReply = jest.fn();
        await handleForgetConfirm({ guild: { id: GUILD }, user: { id: USER }, deferUpdate: jest.fn(), editReply });
        const text = editReply.mock.calls[0][0].embeds[0].data.description;
        for (const word of ['winner', 'hosted', 'tag', 'vote', 'moderation', 'suggestion', 'bug report', 'ticket']) {
            expect(text).toContain(word);
        }
        expect(text).not.toContain('Nothing was kept');
    });

    test('withdraws them from open giveaway entries', () => {
        const [giveaway] = touched('Giveaway', 'updateMany');
        expect(giveaway.update.$pull).toEqual({ entries: USER });
    });

    test('keeps moderation records, and only counts them', () => {
        // Deliberate: if a member could erase their own history the record would
        // be worthless. PRIVACY.md documents this.
        expect(touched('Infraction', 'countDocuments')).toHaveLength(1);
        expect(touched('Infraction', 'deleteOne')).toHaveLength(0);
        expect(touched('Infraction', 'deleteMany')).toHaveLength(0);
        expect(result.infractionsKept).toBe(3);
    });

    test('keeps published suggestions, bug reports and ticket records, and only counts them', () => {
        for (const name of ['Suggestion', 'BugReport', 'Ticket']) {
            expect(touched(name, 'countDocuments')).toHaveLength(1);
            expect(touched(name, 'deleteMany')).toHaveLength(0);
        }
        expect(result).toMatchObject({ suggestionsKept: 3, bugReportsKept: 3, ticketsKept: 3 });
    });

    test('deletes logged support questions outright', () => {
        expect(touched('Unanswered', 'deleteMany')).toHaveLength(1);
    });

    test('reports what it did so the confirmation can be specific', () => {
        expect(result).toMatchObject({ remindersDeleted: 2, giveawaysUpdated: 1, questionsDeleted: 2 });
    });

    test('never touches another guild', () => {
        for (const call of calls) {
            expect(call.filter.guildId).toBe(GUILD);
        }
    });
});

describe('export contents', () => {
    const returns = (name, docs) => {
        const model = require(`../src/database/${name}Schema`);
        model.find.mockReturnValueOnce({ lean: async () => docs });
    };

    test('a bug report comes back with every field the player filled in or the bot derived', async () => {
        // Checked against the real schema, so a field added there later fails
        // here until it is exported or listed as internal on purpose.
        const { schema } = jest.requireActual('../src/database/BugReportSchema');
        const internal = ['_id', '__v', 'guildId', 'reporterId', 'draftChannelId', 'draftMessageId', 'reviewedById'];
        const fields = Object.keys(schema.paths);
        const doc = Object.fromEntries(fields.map(f => [f, `value of ${f}`]));
        returns('BugReport', [doc]);
        const [report] = (await exportUserData(GUILD, USER)).bugReports;
        for (const field of fields.filter(f => !internal.includes(f) && f !== 'createdAt')) {
            expect(report).toHaveProperty(field, doc[field]);
        }
        expect(report.at).toBe(doc.createdAt);
        for (const field of internal) expect(report).not.toHaveProperty(field);
    });

    test('giveaways entered, won after an erase, and hosted', async () => {
        returns('Giveaway', [
            { prize: 'Entered', entries: [USER], winners: [], hostId: 'x' },
            { prize: 'Won', entries: [], winners: [USER], hostId: 'x' },
            { prize: 'Hosted', entries: ['z'], winners: ['z'], hostId: USER },
        ]);
        const out = await exportUserData(GUILD, USER);
        expect(out.giveawayEntries.map(g => [g.prize, g.won])).toEqual([['Entered', false], ['Won', true]]);
        expect(out.giveawaysHosted.map(g => g.prize)).toEqual(['Hosted']);
        expect(JSON.stringify(out)).not.toContain('"z"');
    });

    test('suggestion votes and tag text', async () => {
        returns('Suggestion', [
            { authorId: USER, text: 'mine', upvotes: [], downvotes: [] },
            { authorId: 'x', text: 'liked', upvotes: [USER], downvotes: [] },
            { authorId: 'x', text: 'disliked', upvotes: [], downvotes: [USER] },
        ]);
        returns('Tag', [{ name: 'install', content: 'Unzip it', uses: 1 }]);
        const out = await exportUserData(GUILD, USER);
        expect(out.suggestions.map(s => s.text)).toEqual(['mine']);
        expect(out.suggestionVotes.map(v => [v.text, v.vote])).toEqual([['liked', 'up'], ['disliked', 'down']]);
        expect(out.tags[0]).toMatchObject({ name: 'install', content: 'Unzip it' });
    });
});

test('after an erase the open suggestions they voted on are redrawn, a bounded number of them', async () => {
    const Suggestion = require('../src/database/SuggestionSchema');
    const query = { sort: () => query, limit: jest.fn(() => query), lean: async () => [{ messageId: 'm1' }, { messageId: 'm2' }] };
    Suggestion.find.mockReturnValueOnce(query);
    const client = {};
    const order = [];
    mockRefresh.mockImplementationOnce(async () => { order.push('refresh'); });
    await handleForgetConfirm({
        client, guild: { id: GUILD }, user: { id: USER }, deferUpdate: jest.fn(), editReply: jest.fn(async () => { order.push('answer'); }),
    });
    expect(Suggestion.find.mock.lastCall[0]).toMatchObject({ guildId: GUILD, status: 'pending' });
    expect(query.limit).toHaveBeenCalledWith(25);
    expect(mockRefresh).toHaveBeenLastCalledWith(client, ['m1', 'm2']);
    // The member is not kept waiting for the edits.
    expect(order).toEqual(['answer', 'refresh']);
});
