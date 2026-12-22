/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Retail and Forever are two addons in two repositories. A report has to reach
// the right one, follow the right issue, and survive a failure on the way.

jest.mock('../src/database/BugReportSchema', () => {
    const Model = jest.fn(function Report(doc) { Object.assign(this, { _id: 'r1', status: 'new' }, doc); this.save = Model.save; });
    return Object.assign(Model, {
        save: jest.fn(async () => {}),
        findOneAndUpdate: jest.fn(),
        updateOne: jest.fn(async () => ({})),
        find: jest.fn(),
        findOne: jest.fn(),
        exists: jest.fn(async () => ({ _id: 'r1' })),
    });
});
jest.mock('../src/database/BotStateSchema', () => ({ findOneAndUpdate: jest.fn(async () => ({ bugSeq: 7 })) }));
jest.mock('../src/utils/auditLog', () => ({ getModLogChannel: jest.fn(async () => null) }));
jest.mock('../src/utils/moderationManager', () => ({ logModAction: jest.fn(async () => {}) }));
jest.mock('../src/utils/githubReleases', () => ({
    getLatestRelease: jest.fn(async repo => ({ tag: repo.endsWith('-Forever') ? '1.1.24' : '11.1.1' })),
}));
jest.mock('../src/utils/githubIssues', () => ({
    createIssue: jest.fn(async repo => ({ number: 5, url: `https://github.com/${repo}/issues/5` })),
    getIssueState: jest.fn(async () => ({ state: 'open', stateReason: null })),
    getRepoAccess: jest.fn(async () => ({ hasIssues: true, archived: false })),
    hasToken: jest.fn(() => true),
}));

const { ChannelType } = require('discord.js');
const BugReport = require('../src/database/BugReportSchema');
const gh = require('../src/utils/githubIssues');
const bug = require('../src/utils/bugReportManager');
const cooldowns = require('../src/utils/commandCooldowns');
const { parseInGameReport } = require('../src/utils/inGameReport');
const { readFullText } = require('../src/utils/textAttachment');

const RETAIL = 'Kkthnx-Wow/KkthnxUI';
const FOREVER = 'Kkthnx-Wow/KkthnxUI-Forever';
const FORUM = '111111111111111111';
const HELP = '222222222222222222';
const USER = '333333333333333333';
const ENV = { BUG_FORUM_CHANNEL_ID: FORUM, AUTO_ANSWER_CHANNEL_IDS: HELP };
const REPORT = {
    _id: 'r1', guildId: 'g', number: 3, reporterId: USER, flavor: 'forever', gameVersion: '1.60.1',
    addonVersion: '1.1.24', summary: 'Bags do not open', steps: '1. press B', status: 'new', threadId: 't1',
};
const query = value => ({ lean: () => Object.assign(Promise.resolve(value), {}) });
const findReturns = list => {
    const chain = { sort: () => chain, limit: () => chain, lean: async () => list };
    BugReport.find.mockReturnValue(chain);
};

// Copied from Module:Compose in the two addons.
const FOREVER_PASTE = `**What happened**
The bank window stays empty.

**Steps to reproduce**
1. Open the bank

**What you expected**
My items.

**Error text**
Interface/AddOns/KkthnxUI/Modules/Bags/Bank.lua:88: attempt to index a nil value

**Screenshots**
_(attach on GitHub if you have any)_

**Your setup**
- KkthnxUI Forever: 1.1.20 (build 2026.12.21.3)
- Game: WoW Forever 1.60.1 build 65001 (interface 16001)
- Locale: deDE
- Bug still happens with only KkthnxUI Forever enabled: yes

**Anything else**
_(not provided)_`;
const RETAIL_PASTE = FOREVER_PASTE
    .replace('- KkthnxUI Forever: 1.1.20', '- KkthnxUI: 11.1.1')
    .replace('WoW Forever 1.60.1 build 65001 (interface 16001)', '12.0.7 (patch 120007) Retail');

function fakeGuild({ create } = {}) {
    const thread = { id: 't9', delete: jest.fn(async () => {}) };
    const forum = {
        id: FORUM, type: ChannelType.GuildForum, availableTags: [{ id: 'f', name: 'Forever' }, { id: 'n', name: 'New' }],
        threads: { create: create || jest.fn(async () => thread) },
    };
    return { guild: { id: 'g', channels: { cache: new Map([[FORUM, forum]]), fetch: async () => null } }, forum, thread };
}

beforeAll(() => { process.env.BUG_FORUM_CHANNEL_ID = FORUM; });
afterAll(() => { delete process.env.BUG_FORUM_CHANNEL_ID; });
beforeEach(() => {
    jest.clearAllMocks();
    BugReport.save.mockImplementation(async () => {});
    bug._resetDrafts();
    cooldowns._clearAll();
    findReturns([]);
});

describe('which repository', () => {
    const staff = id => ({
        customId: id, user: { id: 'staff' }, member: { permissions: { has: () => true } },
        guild: { id: 'g', channels: { fetch: async () => null } },
        reply: jest.fn(), deferUpdate: jest.fn(), editReply: jest.fn(), followUp: jest.fn(),
    });

    test.each([['forever', FOREVER], ['retail', RETAIL], ['classic', RETAIL]])('an approved %s report files to %s', async (flavor, repo) => {
        BugReport.findOneAndUpdate.mockReturnValue(query({ ...REPORT, flavor }));
        await bug.handleReview(staff('bug:approve:r1'), true);
        expect(gh.createIssue.mock.calls[0][0]).toBe(repo);
    });

    test('a filed report follows the repository in its own link', async () => {
        // Filed before Forever had its own routing, so the issue is on Retail.
        findReturns([{ ...REPORT, status: 'filed', issueNumber: 42, issueUrl: `https://github.com/${RETAIL}/issues/42` }]);
        await bug.syncFiledIssues({ guilds: { cache: new Map() } });
        expect(gh.getIssueState).toHaveBeenCalledWith(RETAIL, 42);
    });

    test('duplicates are only looked for in the same addon', async () => {
        await bug.findRelatedReports({ ...REPORT, errorAt: 'Modules/Bags/Core.lua:1' });
        expect(BugReport.find.mock.calls[0][0].flavor).toEqual({ $in: ['forever'] });
        await bug.draftPrompt('g', { ...REPORT, flavor: 'retail' });
        expect(BugReport.find.mock.calls[1][0].flavor).toEqual({ $in: ['retail', 'classic'] });
    });

    test('the staff draft offers to move a report whose version is from the other addon', async () => {
        BugReport.findOneAndUpdate.mockReturnValue(query(REPORT));
        const i = staff('bug:game:forever:r1');
        await bug.handleBugButton(i);
        expect(BugReport.findOneAndUpdate.mock.calls[0][1]).toEqual({ $set: { flavor: 'forever' } });
        expect(i.editReply.mock.calls[0][0].embeds[0].toJSON().description).toContain(`**Files to:** ${FOREVER}`);

        const other = { kind: 'other', settings: { key: 'forever', label: 'Forever', productName: 'KkthnxUI Forever' } };
        const row = bug.buildReviewMessage({ ...REPORT, flavor: 'retail' }, 'https://x', [], other).components[0].toJSON();
        expect(row.components.map(c => c.custom_id)).toContain('bug:game:forever:r1');
    });
});

describe('what the reporter sees first', () => {
    test('an old version is pointed out', async () => {
        expect((await bug.draftPrompt('g', { ...REPORT, addonVersion: 'KkthnxUI 1.1.20' })).content).toMatch(/latest KkthnxUI Forever is \*\*1\.1\.24\*\*/);
    });
    test('a version of the other addon is pointed out', async () => {
        expect((await bug.draftPrompt('g', { ...REPORT, flavor: 'retail' })).content).toMatch(/looks like \*\*KkthnxUI Forever\*\*, but you picked \*\*Retail\*\*/);
    });
    test('a current version gets no note', async () => {
        expect((await bug.draftPrompt('g', REPORT)).content).not.toMatch(/latest|looks like \*\*/);
    });
});

describe('a failure never loses the report', () => {
    const member = guild => ({ guild, user: { id: USER, tag: 'u' }, editReply: jest.fn(async p => p) });
    const draft = () => ({ flavor: 'forever', gameVersion: '', addonVersion: '1.1.24', summary: 'Bags', steps: '', luaError: 'x' });

    test('a screenshot too big to upload is linked instead', async () => {
        const create = jest.fn().mockRejectedValueOnce(new Error('Request entity too large')).mockResolvedValueOnce({ id: 't9' });
        const { guild } = fakeGuild({ create });
        const i = member(guild);
        await bug.fileReport(i, { ...draft(), screenshotUrl: 'https://cdn.discordapp.com/a/b/shot.png' });
        expect(create.mock.calls[1][0].message.files).toEqual([]);
        expect(JSON.stringify(create.mock.calls[1][0].message.embeds[0].toJSON())).toContain('https://cdn.discordapp.com/a/b/shot.png');
        expect(i.editReply.mock.calls[0][0].content).toMatch(/your report is up/);
    });

    test('when the post fails the draft is kept and can be sent again', async () => {
        const { guild } = fakeGuild({ create: jest.fn().mockRejectedValue(new Error('500')) });
        const i = member(guild);
        await bug.fileReport(i, draft());
        expect(i.editReply.mock.calls[0][0].components).toHaveLength(1);
        expect(bug.takeDraft(USER)).toMatchObject({ summary: 'Bags' });
    });

    test('a post that cannot be saved is removed, not left without a record', async () => {
        const { guild, thread } = fakeGuild();
        BugReport.save.mockRejectedValueOnce(new Error('mongo down'));
        await bug.fileReport(member(guild), draft());
        expect(thread.delete).toHaveBeenCalled();
        expect(bug.takeDraft(USER)).not.toBeNull();
    });
});

describe('reports from the in-game form', () => {
    test('reads a Forever report', () => {
        expect(parseInGameReport(FOREVER_PASTE)).toEqual({
            flavor: 'forever', addonVersion: '1.1.20 (build 2026.12.21.3)', gameVersion: '1.60.1 build 65001',
            summary: 'The bank window stays empty.', steps: '1. Open the bank', expected: 'My items.',
            luaError: 'Interface/AddOns/KkthnxUI/Modules/Bags/Bank.lua:88: attempt to index a nil value',
            context: '', setup: 'Locale deDE. Happens with only this addon enabled: yes',
        });
    });
    test('reads a Retail report', () => {
        expect(parseInGameReport(RETAIL_PASTE)).toMatchObject({ flavor: 'retail', addonVersion: '11.1.1 (build 2026.12.21.3)', gameVersion: '12.0.7' });
    });
    test('ignores anything else', () => {
        expect(parseInGameReport('kkthnxui bags broken')).toBeNull();
        expect(parseInGameReport(FOREVER_PASTE.replace('The bank window stays empty.', '_(not provided)_'))).toBeNull();
        expect(parseInGameReport(RETAIL_PASTE.replace(') Retail', ') TBC'))).toBeNull();
    });

    const paste = (over = {}) => ({
        content: FOREVER_PASTE, channelId: HELP, author: { id: USER }, guild: fakeGuild().guild, attachments: new Map(), reply: jest.fn(async () => {}), ...over,
    });

    test('is offered for filing, in the configured channels only', async () => {
        const m = paste();
        expect(await bug.offerPastedReport(m, ENV)).toBe(true);
        expect(m.reply.mock.calls[0][0].components[0].toJSON().components[0].custom_id).toBe(`bug:paste:${USER}`);
        expect(await bug.offerPastedReport(paste({ channelId: '9' }), ENV)).toBe(false);
        expect(await bug.offerPastedReport(paste({ content: 'hello there' }), ENV)).toBe(false);
    });

    test('the button turns it into a complete draft for its author', async () => {
        const press = id => ({
            customId: `bug:paste:${USER}`, user: { id }, guild: fakeGuild().guild,
            message: { fetchReference: async () => paste() }, reply: jest.fn(), deferReply: jest.fn(), editReply: jest.fn(),
        });
        const stranger = press('444444444444444444');
        await bug.handleBugButton(stranger);
        expect(stranger.reply.mock.calls[0][0].content).toMatch(/Only the person who pasted/);

        const i = press(USER);
        await bug.handleBugButton(i);
        expect(i.editReply.mock.calls[0][0].content).toMatch(/ready to post/);
        expect(bug.takeDraft(USER)).toMatchObject({ flavor: 'forever', expected: 'My items.' });
    });

    test('a long paste that Discord turned into message.txt is read', async () => {
        const originalFetch = global.fetch;
        global.fetch = jest.fn(async () => ({ ok: true, text: async () => FOREVER_PASTE }));
        const file = url => new Map([['1', { url, size: 3000, contentType: 'text/plain; charset=utf-8' }]]);
        try {
            const m = paste({ content: '', attachments: file('https://cdn.discordapp.com/attachments/1/2/message.txt') });
            expect(await bug.offerPastedReport(m, ENV)).toBe(true);
            await readFullText(m);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            // Never fetch from a host that is not Discord's.
            expect(await readFullText(paste({ content: 'x', attachments: file('https://evil.example/message.txt') }))).toBe('x');
            expect(global.fetch).toHaveBeenCalledTimes(1);
        } finally {
            global.fetch = originalFetch;
        }
    });

    test('a full-size report stays inside the embed limits', () => {
        const big = n => 'x'.repeat(n);
        const embed = bug.buildReportMessage({
            ...REPORT, summary: big(1000), steps: big(1000), expected: big(500), context: big(300), luaError: big(900), setup: big(100),
        }).embeds[0];
        expect(embed.length).toBeLessThanOrEqual(6000);
    });
});

describe('findings from review', () => {
    test.each(['WoW Forever a' + ' '.repeat(60000) + 'b', '1' + '('.repeat(60000), ' '.repeat(60000)])('a hostile paste cannot stall the bot (%#)', junk => {
        const started = Date.now();
        parseInGameReport(FOREVER_PASTE.replace('WoW Forever 1.60.1 build 65001 (interface 16001)', junk));
        parseInGameReport(RETAIL_PASTE.replace('12.0.7 (patch 120007) Retail', junk));
        expect(Date.now() - started).toBeLessThan(200);
    });

    const press = (customId, over = {}) => ({
        customId, user: { id: USER, tag: 'u' }, guild: fakeGuild().guild,
        update: jest.fn(async () => {}), editReply: jest.fn(async () => {}), reply: jest.fn(async () => {}), ...over,
    });
    const draft = summary => ({ flavor: 'forever', gameVersion: '', addonVersion: '1.1.24', summary, steps: '' });

    test('an older prompt cannot post the newer report', async () => {
        const first = bug.putDraft(USER, draft('A'));
        const second = bug.putDraft(USER, draft('B'));
        const old = press(`bug:submit:${first}`);
        await bug.handleBugButton(old);
        expect(old.update.mock.calls[0][0].content).toMatch(/newer report/);
        expect(BugReport).not.toHaveBeenCalled();
        await bug.handleBugButton(press(`bug:submit:${second}`));
        expect(BugReport.mock.calls[0][0].summary).toBe('B');
    });

    test('a database error before the post keeps the draft', async () => {
        require('../src/database/BotStateSchema').findOneAndUpdate.mockRejectedValueOnce(new Error('mongo down'));
        const i = press(`bug:submit:${bug.putDraft(USER, draft('A'))}`);
        await bug.handleBugButton(i);
        expect(i.editReply.mock.calls[0][0].content).toMatch(/Nothing is lost/);
        expect(bug.takeDraft(USER)).toMatchObject({ summary: 'A' });
    });

    test('a failed answer to Discord keeps the button working', async () => {
        const id = bug.putDraft(USER, draft('A'));
        await expect(bug.handleBugButton(press(`bug:submit:${id}`, { update: jest.fn().mockRejectedValue(new Error('10062')) }))).rejects.toThrow('10062');
        expect(bug.takeDraft(USER, Date.now(), id)).toMatchObject({ summary: 'A' });
    });

    test('a slow refresh does not reopen a draft reviewed meanwhile', async () => {
        BugReport.findOneAndUpdate.mockReturnValue(query(REPORT));
        BugReport.exists.mockResolvedValueOnce(null);
        const i = press('bug:game:forever:r1', { member: { permissions: { has: () => true } }, deferUpdate: jest.fn(), followUp: jest.fn() });
        await bug.handleBugButton(i);
        expect(i.editReply).not.toHaveBeenCalled();
    });

    test('a failed file download is tried again next time', async () => {
        const originalFetch = global.fetch;
        global.fetch = jest.fn().mockResolvedValueOnce({ ok: false, status: 503 }).mockResolvedValueOnce({ ok: true, text: async () => 'hello' });
        const m = { content: '', attachments: new Map([['1', { url: 'https://cdn.discordapp.com/a/message.txt', size: 5, contentType: 'text/plain' }]]) };
        try {
            expect(await readFullText(m)).toBe('');
            expect(await readFullText(m)).toBe('hello');
        } finally {
            global.fetch = originalFetch;
        }
    });
});

describe('after the fix', () => {
    const FIXED = { ...REPORT, status: 'fixed', fixedAt: new Date('2026-12-20T00:00:00Z'), shippedIn: null };
    const run = async publishedAt => {
        const { getLatestRelease } = require('../src/utils/githubReleases');
        getLatestRelease.mockResolvedValueOnce({ tag: '1.1.25', url: 'https://x/1.1.25', publishedAt: new Date(publishedAt) });
        findReturns([FIXED]);
        BugReport.findOneAndUpdate.mockReturnValue(query(FIXED));
        const send = jest.fn(async () => {});
        const guild = { id: 'g', channels: { fetch: async () => ({ archived: false, parent: null, send }) } };
        await bug.announceShippedFixes({ guilds: { cache: new Map([['g', guild]]) } });
        expect(getLatestRelease).toHaveBeenCalledWith(FOREVER);
        return send;
    };

    test('the reporter hears when the release with the fix is out', async () => {
        const send = await run('2026-12-21T00:00:00Z');
        expect(BugReport.findOneAndUpdate).toHaveBeenCalledWith({ _id: 'r1', shippedIn: null }, { shippedIn: '1.1.25' });
        expect(send.mock.calls[0][0].content).toMatch(/KkthnxUI Forever 1\.1\.25\*\* is out/);
    });

    test('a release from before the fix says nothing', async () => {
        expect(await run('2026-12-19T00:00:00Z')).not.toHaveBeenCalled();
        expect(BugReport.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('someone reporting it again sees that it is fixed', async () => {
        const luaError = 'Interface/AddOns/KkthnxUI/Modules/Bags/Bank.lua:88: attempt to index a nil value';
        findReturns([{ number: 4, threadId: '44', summary: 'other words', status: 'fixed', shippedIn: '1.1.24', errorAt: 'Modules/Bags/Bank.lua:88' }]);
        const { content } = await bug.draftPrompt('g', { ...REPORT, summary: 'totally different', luaError });
        expect(content).toContain('Bug #4, <#44> (fixed in 1.1.24, update to get it)');
    });

    test('the overview splits games and fits an embed', async () => {
        findReturns(Array.from({ length: 500 }, (_, n) => ({
            number: n, flavor: n % 2 ? 'forever' : 'retail', status: 'new', module: n % 3 ? 'Bags' : 'Chat', threadId: USER, createdAt: new Date(),
        })));
        const json = (await bug.buildOverview('g')).toJSON();
        expect(json.fields.map(f => f.name)).toEqual(['Retail, 250 open', 'Forever, 250 open', 'Waiting for review longest']);
        expect(json.fields[0].value).toMatch(/Most errors: Bags \d+, Chat \d+/);
    });
});

describe('reporting from a Lua error thread', () => {
    const { buildThreadBody, parseLuaError } = require('../src/utils/luaErrors');
    const short = 'Interface/AddOns/KkthnxUI/Modules/Bags/Bank.lua:88: attempt to index a nil value';
    const long = `${short}\n${'Stack: a line of the stack trace\n'.repeat(80)}`.trim();

    test.each([['inline', short], ['attached', long]])('an %s error comes along by itself', async (_, error) => {
        const post = buildThreadBody(parseLuaError(error), USER, [])[0];
        const file = post.files?.[0];
        const originalFetch = global.fetch;
        global.fetch = jest.fn(async () => ({ ok: true, text: async () => file.attachment.toString('utf8') }));
        const values = { bug_game: '', bug_addon: '1.1.24', bug_summary: 'Bank is empty', bug_steps: 'open it' };
        const i = {
            customId: bug.ID.luaModal, user: { id: USER }, guild: fakeGuild().guild,
            message: {
                content: post.content,
                attachments: new Map(file ? [['1', { url: 'https://cdn.discordapp.com/a/lua-error.txt', size: 3000, contentType: 'text/plain; charset=utf-8' }]] : []),
            },
            fields: { getStringSelectValues: () => ['forever'], getTextInputValue: id => values[id] },
            deferReply: jest.fn(), editReply: jest.fn(),
        };
        try {
            await bug.handleBugModal(i);
        } finally {
            global.fetch = originalFetch;
        }
        expect(i.editReply.mock.calls[0][0].content).toMatch(/ready to post/);
        expect(bug.takeDraft(USER).luaError).toBe(error);
    });

    test('the thread button opens the form that keeps the error', async () => {
        const showModal = jest.fn();
        await bug.handleBugButton({ customId: 'bug:lua', user: { id: USER }, guild: fakeGuild().guild, showModal, reply: jest.fn() });
        expect(showModal.mock.calls[0][0].toJSON().custom_id).toBe('bug:modal:main:lua');
    });
});

describe('/bug check', () => {
    test('names what is missing for each game', async () => {
        const { guild } = fakeGuild();
        guild.roles = { cache: new Map() };
        gh.getRepoAccess.mockImplementation(async repo => {
            if (repo === FOREVER) throw Object.assign(new Error('404'), { status: 404 });
            return { hasIssues: true, archived: false };
        });
        const text = (await bug.checkSetup(guild, ENV)).map(r => `${r.ok} ${r.text}`).join('\n');
        expect(text).toMatch(/false Forum tags to create: Retail, Needs Info, Filed, Fixed, Closed/);
        expect(text).toMatch(/false No review channel/);
        expect(text).toMatch(/true KkthnxUI reports file to Kkthnx-Wow\/KkthnxUI\./);
        expect(text).toMatch(/false KkthnxUI Forever: GitHub cannot see Kkthnx-Wow\/KkthnxUI-Forever/);
    });
});
