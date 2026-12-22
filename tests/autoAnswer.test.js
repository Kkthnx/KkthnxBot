/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/TagSchema', () => ({ find: jest.fn(), updateOne: jest.fn(() => Promise.resolve()) }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));
jest.mock('../src/database/UnansweredSchema', () => ({ create: jest.fn(() => Promise.resolve({})) }));
jest.mock('../src/utils/githubReleases', () => ({ getLatestRelease: jest.fn() }));

const { ChannelType, PermissionFlagsBits } = require('discord.js');
const Tag = require('../src/database/TagSchema');
const auto = require('../src/utils/autoAnswer');
const Unanswered = require('../src/database/UnansweredSchema');
const { getLatestRelease } = require('../src/utils/githubReleases');

const TAGS = [
    { _id: 1, name: 'options', content: '**How do I open the options?**\nType `/kk`.' },
    { _id: 2, name: 'move-frames', content: '**How do I move or unlock frames?**\nType `/kk move`.' },
    { _id: 3, name: 'reset-positions', content: '**How do I put frames back where they were?**\nType `/kk resetpos`.' },
    { _id: 4, name: 'reset-settings', content: '**How do I reset my settings?**\nType `/kk reset`.' },
    { _id: 5, name: 'settings-file', content: '**Where are my settings saved?**\nIn KkthnxUIDB.' },
    { _id: 6, name: 'not-showing', content: '**KkthnxUI does not show up, load or appear in game.**\nCheck the folder name.' },
];

const decideName = text => {
    const d = auto.decide(text, TAGS);
    return d && (d.kind === 'faq' ? d.tag.name : d.kind);
};

describe('deciding what to answer', () => {
    test('the loot roll report from chat reads as a bug', () => {
        expect(decideName('I think i found a bug while in a group when loot drops you cant seem to use the need greed or pass button that comes across the top of the screen')).toBe('bug');
    });

    test.each([
        ['how do i move my frames?', 'move-frames'],
        ['How can I unlock the frames', 'move-frames'],
        ['where are my settings saved?', 'settings-file'],
        ['how do I reset my settings?', 'reset-settings'],
        ['anyone know how to put my frames back where they were', 'reset-positions'],
        ['kkthnxui is not showing up in game?', 'not-showing'],
    ])('%s -> %s', (text, name) => {
        expect(decideName(text)).toBe(name);
    });

    test.each([
        'lol nice ui',
        'anyone playing tonight?',
        'what class are you?',
        'thanks!',
        'how?',
    ])('stays quiet on chat: %s', (text) => {
        expect(auto.decide(text, TAGS)).toBeNull();
    });

    test('a short how/where question can match a one-word entry by name', () => {
        const tags = [...TAGS, { _id: 7, name: 'update', content: '**How do I update KkthnxUI to a new version?**\nReplace the folder.' }];
        expect(auto.decide('how do i update kkthnxui?', tags).tag.name).toBe('update');
        expect(auto.decide('how do i update my discord?', tags)).toBeNull();
        expect(auto.decide('any update coming?', tags)).toBeNull();
    });

    test('a statement that matches an FAQ is not answered unless it is a question', () => {
        expect(auto.decide('I moved my frames around today', TAGS)).toBeNull();
    });

    test('ignores very long pastes', () => {
        expect(auto.decide('how do i move frames? '.repeat(100), TAGS)).toBeNull();
    });
});

describe('handleAutoAnswer', () => {
    const CH = '400000000000000000';
    const env = { AUTO_ANSWER_CHANNEL_IDS: CH };
    let n = 0;

    function msg(content, { staff = false, user = 'u1', mentions = [] } = {}) {
        n += 1;
        return {
            content,
            channelId: CH,
            channel: { type: ChannelType.GuildText, name: 'help' },
            guild: { id: 'g1' },
            author: { id: user },
            member: { permissions: { has: p => staff && p === PermissionFlagsBits.ManageMessages } },
            mentions: { users: { some: fn => mentions.some(fn) }, repliedUser: null },
            reply: jest.fn().mockResolvedValue({ id: String(n) }),
        };
    }

    beforeEach(() => {
        auto._reset();
        Tag.find.mockReturnValue({ lean: () => Promise.resolve(TAGS) });
    });

    test('answers an FAQ question with the entry', async () => {
        const m = msg('how do i move my frames?');
        expect(await auto.handleAutoAnswer(m, env)).toBe(true);
        expect(m.reply.mock.calls[0][0].content).toContain('/kk move');
    });

    test('offers the bug button on a bug report', async () => {
        const m = msg('the bag frame is not working since the patch');
        expect(await auto.handleAutoAnswer(m, env)).toBe(true);
        expect(m.reply.mock.calls[0][0].components[0].components[0].data.custom_id).toBe('bug:start');
    });

    test('does nothing outside the configured channels', async () => {
        const m = msg('how do i move my frames?');
        expect(await auto.handleAutoAnswer(m, { AUTO_ANSWER_CHANNEL_IDS: '' })).toBe(false);
        expect(m.reply).not.toHaveBeenCalled();
    });

    test('never answers staff', async () => {
        const m = msg('how do i move my frames?', { staff: true });
        expect(await auto.handleAutoAnswer(m, env)).toBe(false);
    });

    test('stays out of a conversation with another member', async () => {
        const m = msg('how do i move my frames?', { mentions: [{ id: 'u2', bot: false }] });
        expect(await auto.handleAutoAnswer(m, env)).toBe(false);
    });

    test('answers the same member only once per cooldown', async () => {
        expect(await auto.handleAutoAnswer(msg('how do i move my frames?'), env)).toBe(true);
        expect(await auto.handleAutoAnswer(msg('where are my settings saved?'), env)).toBe(false);
    });

    test('limits replies per channel and per answer', () => {
        const now = 1_000_000;
        const a = { author: { id: 'a' }, channelId: CH };
        const b = { author: { id: 'b' }, channelId: CH };
        auto.remember(a, 'tag:options', now);
        expect(auto.allowed(b, 'tag:other', now + 30_000)).toBe(false); // channel cooldown
        expect(auto.allowed(b, 'tag:options', now + 5 * 60_000)).toBe(false); // same answer again
        expect(auto.allowed(b, 'tag:other', now + 5 * 60_000)).toBe(true);
    });
});

describe('outdated version nudge', () => {
    test.each([
        ['im on kkthnxui 11.0.2 and my bags broke', '11.0.2'],
        ['KkthnxUI v10.9 keeps erroring', '10.9'],
        ['what ui version are you on? mine is 11.1.0', '11.1.0'],
    ])('%s -> %s', (text, version) => {
        expect(auto.outdatedVersionIn(text, 'v11.1.1')).toBe(version);
    });

    test.each([
        'kkthnxui 11.1.1 is great',
        'kkthnxui on 12.0.7 is broken',
        'my game is on 11.0.2',
        'kkthnxui classic 4.2 bug',
        'kkthnxui 2.5 from years ago',
    ])('no nudge: %s', (text) => {
        expect(auto.outdatedVersionIn(text, 'v11.1.1')).toBeNull();
    });

    test('compares versions part by part', () => {
        expect(auto.compareVersions([11, 0, 10], [11, 0, 9])).toBeGreaterThan(0);
        expect(auto.compareVersions(auto.parseVersion('v11.1'), [11, 1, 0])).toBe(0);
    });
});

describe('feedback buttons', () => {
    test('round-trips the asker and the entry', () => {
        const id = auto.feedbackId('n', '200000000000000000', 'abc123');
        expect(auto.parseFeedbackId(id)).toEqual({ helped: false, userId: '200000000000000000', tagId: 'abc123' });
        expect(id.length).toBeLessThanOrEqual(100);
    });

    test('rejects anything malformed', () => {
        expect(auto.parseFeedbackId('fb:x:200000000000000000:abc')).toBeNull();
        expect(auto.parseFeedbackId('fb:y:notanid:abc')).toBeNull();
    });

    test('only the asker can vote', async () => {
        const interaction = {
            customId: auto.feedbackId('y', '200000000000000000', 'abc'),
            user: { id: '300000000000000000' },
            reply: jest.fn().mockResolvedValue({}),
            update: jest.fn(),
        };
        await auto.handleAnswerFeedback(interaction);
        expect(interaction.reply).toHaveBeenCalled();
        expect(interaction.update).not.toHaveBeenCalled();
    });

    test('Not it removes the buttons and logs the question for staff', async () => {
        Tag.findOneAndUpdate = jest.fn(() => ({ lean: () => ({ catch: () => Promise.resolve({ name: 'move-frames' }) }) }));
        const interaction = {
            customId: auto.feedbackId('n', '200000000000000000', 'abc'),
            user: { id: '200000000000000000' },
            guild: { id: 'g1' },
            channelId: 'c1',
            message: {
                content: '**How do I move frames?**\nType /kk move.\n-# Automatic answer from the FAQ.',
                fetchReference: jest.fn().mockResolvedValue({ content: 'how do i move my raid frames?' }),
            },
            update: jest.fn().mockResolvedValue({}),
        };
        await auto.handleAnswerFeedback(interaction);
        const edit = interaction.update.mock.calls[0][0];
        expect(edit.components).toEqual([]);
        expect(edit.content).toContain('A helper will take a look');
        expect(edit.content.match(/Automatic answer from the FAQ/g)).toHaveLength(1);
        expect(Unanswered.create).toHaveBeenCalledWith(expect.objectContaining({ missedTag: 'move-frames', text: 'how do i move my raid frames?' }));
    });
});

describe('unanswered log', () => {
    beforeEach(() => { auto._reset(); Unanswered.create.mockClear(); });
    const m = text => ({ content: text, author: { id: 'u9' }, guild: { id: 'g1' }, channelId: 'c1' });

    test('logs a real support question the FAQ missed', async () => {
        expect(await auto.logUnanswered(m('how do i change the nameplate font size?'), null)).toBe(true);
    });

    test('skips small talk and statements', async () => {
        expect(await auto.logUnanswered(m('you good?'), null)).toBe(false);
        expect(await auto.logUnanswered(m('the nameplate font looks great today'), null)).toBe(false);
    });

    test('logs one question per member per cooldown', async () => {
        expect(await auto.logUnanswered(m('how do i change the nameplate font size?'), null)).toBe(true);
        expect(await auto.logUnanswered(m('how do i hide the minimap clock button?'), null)).toBe(false);
    });
});

describe('handleAutoAnswer with a version', () => {
    const CH = '400000000000000000';
    beforeEach(() => {
        auto._reset();
        Tag.find.mockReturnValue({ lean: () => Promise.resolve(TAGS) });
        getLatestRelease.mockResolvedValue({ tag: 'v11.1.1', url: 'https://example.invalid/r', publishedAt: new Date(0) });
    });

    test('nudges an outdated version ahead of the bug reply', async () => {
        const reply = jest.fn().mockResolvedValue({});
        const message = {
            content: 'kkthnxui 11.0.2 bags not working',
            channelId: CH,
            channel: { type: ChannelType.GuildText, name: 'help' },
            guild: { id: 'g1' },
            author: { id: 'u5' },
            member: { permissions: { has: () => false } },
            mentions: { users: { some: () => false }, repliedUser: null },
            reply,
        };
        expect(await auto.handleAutoAnswer(message, { AUTO_ANSWER_CHANNEL_IDS: CH })).toBe(true);
        expect(reply.mock.calls[0][0].content).toContain('The latest is **11.1.1**');
    });
});

describe('versions of two addons', () => {
    const LATESTS = [
        { settings: { key: 'retail', label: 'Retail', productName: 'KkthnxUI' }, release: { tag: '11.1.1' } },
        { settings: { key: 'forever', label: 'Forever', productName: 'KkthnxUI Forever' }, release: { tag: '1.1.24' } },
    ];
    const found = text => {
        const r = auto.findOutdated(text, LATESTS);
        return r && `${r.settings.key} ${r.mentioned}`;
    };

    test.each([
        ['kkthnxui forever 1.1.20 bags broken', 'forever 1.1.20'],
        ['im on kkthnxui 1.1.20 and the bags broke', 'forever 1.1.20'],
        ['kkthnxui retail 11.0.5 nameplates gone', 'retail 11.0.5'],
        ['kkthnxui 11.0.5 nameplates gone', 'retail 11.0.5'],
        ['KkthnxUI 11.1.0 takes forever to load my bags', 'retail 11.1.0'],
        // The WoW build next to an old addon version does not hide it.
        ['kkthnxui 1.1.20 on forever 1.60.1 is broken', 'forever 1.1.20'],
    ])('%s -> %s', (text, expected) => expect(found(text)).toBe(expected));

    test.each([
        'kkthnxui forever 1.1.24 bags broken',
        'kkthnxui forever with scale 1.1 looks odd',
        'I updated KkthnxUI from 11.0.5 to 11.1.1 and now my bags do not open',
        'KkthnxUI 11.1.1 broke my nameplates, 11.1.0 was fine',
        'kkthnxui on retail 11.0.7 is broken',
    ])('stays quiet: %s', text => expect(found(text)).toBeNull());
});

describe('how people really type', () => {
    test.each([
        'The minimap doesn\u2019t show on Forever',
        'can\u2019t open the bags on Retail',
        'chat isn\u2019t working for me',
        'my bags are broken on forever',
        'action bars broke after todays update',
    ])('reads as a bug: %s', text => expect(auto.decide(text, [])).toEqual({ kind: 'bug' }));

    test('small talk is not a bug', () => {
        expect(auto.decide('im so broke this month lol', [])).toBeNull();
    });

    test('a greeting does not hide the question', () => {
        expect(auto.looksLikeQuestion('hey how do i move the unit frames')).toBe(true);
        expect(auto.looksLikeQuestion('Hello, how do I open the options')).toBe(true);
        expect(auto.looksLikeQuestion('hidden bars look great')).toBe(false);
    });

    test.each([['moving', 'move'], ['installed', 'install'], ['updating', 'updated'], ['scaling', 'scale'], ['frames', 'frame']])(
        '%s and %s are one word', (a, b) => expect([...auto.tokens(a)]).toEqual([...auto.tokens(b)]));

    test('an entry typed on one line is not matched by the words of its answer', () => {
        const tags = [{ _id: 1, name: 'install', content: 'Close the game, open your World of Warcraft folder, go to Retail or Forever, and drop the folder in AddOns.' }];
        expect(auto.matchTag('why does my game freeze when I open the world map in Retail?', tags)).toBeNull();
        expect(auto.matchTag('how do i install it?', tags)).toBe(tags[0]);
    });
});
