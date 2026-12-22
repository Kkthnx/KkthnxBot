/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// The wizard must produce complete, tagged reports, never reach GitHub without
// a reviewer, never file one report twice, and follow the issue when it closes.

jest.mock('../src/database/BugReportSchema', () => ({
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(async () => ({})),
    find: jest.fn(),
    findOne: jest.fn(),
    exists: jest.fn(async () => ({ _id: 'r1' })),
}));
jest.mock('../src/database/BotStateSchema', () => ({ findOneAndUpdate: jest.fn(async () => ({ bugSeq: 3 })) }));
jest.mock('../src/utils/auditLog', () => ({ getModLogChannel: jest.fn(async () => null) }));
jest.mock('../src/utils/moderationManager', () => ({ logModAction: jest.fn(async () => {}) }));
jest.mock('../src/utils/githubReleases', () => ({
    getLatestRelease: jest.fn(async repo => ({ tag: repo.endsWith('-Forever') ? '1.1.24' : '11.1.1' })),
}));
jest.mock('../src/utils/githubIssues', () => ({
    getRepoAccess: jest.fn(async () => ({ hasIssues: true, archived: false })),
    createIssue: jest.fn(),
    getIssueState: jest.fn(),
    hasToken: jest.fn(() => true),
}));

const { PermissionFlagsBits } = require('discord.js');
const BugReport = require('../src/database/BugReportSchema');
const gh = require('../src/utils/githubIssues');
const bug = require('../src/utils/bugReportManager');
const cooldowns = require('../src/utils/commandCooldowns');

const REPORT = {
    _id: 'r1', guildId: 'g', number: 3, reporterId: 'u1', flavor: 'retail',
    gameVersion: '12.0.7', addonVersion: '11.1.1', summary: 'Bags   do not\nopen', steps: '1. press B',
    luaError: '', screenshotUrl: null, status: 'new', threadId: 't1',
};
const lean = value => ({ lean: () => ({ catch: async () => value, then: (r) => Promise.resolve(value).then(r) }) });

beforeEach(() => {
    jest.clearAllMocks();
    bug._resetDrafts();
    cooldowns._clearAll();
    gh.hasToken.mockReturnValue(true);
});

describe('pure helpers', () => {
    test('a report with neither error nor screenshot needs info', () => {
        expect(bug.initialStatus({ luaError: '', screenshotUrl: null })).toBe('needs_info');
        expect(bug.initialStatus({ luaError: 'x', screenshotUrl: null })).toBe('new');
        expect(bug.initialStatus({ luaError: '', screenshotUrl: 'https://cdn/a.png' })).toBe('new');
    });

    test('post title is one line, numbered, tagged with the flavor and capped', () => {
        expect(bug.postTitle(REPORT)).toBe('#3 [Retail] Bags do not open');
        const long = bug.postTitle({ ...REPORT, summary: 'x'.repeat(300) });
        expect(long.length).toBeLessThanOrEqual(90);
        expect(long.endsWith('…')).toBe(true);
    });

    test('tags are matched by name and missing ones are skipped', () => {
        const available = [{ id: '1', name: 'Retail' }, { id: '2', name: 'needs info' }, { id: '3', name: 'Fixed' }];
        expect(bug.pickTags(available, bug.tagNamesFor({ flavor: 'retail', status: 'needs_info' }))).toEqual(['1', '2']);
        expect(bug.pickTags(available, bug.tagNamesFor({ flavor: 'forever', status: 'fixed' }))).toEqual(['3']);
    });

    test('old Classic reports keep their label, new ones are Retail or Forever', () => {
        expect(bug.postTitle({ ...REPORT, flavor: 'classic', summary: 'x' })).toBe('#3 [Classic] x');
        expect(bug.postTitle({ ...REPORT, flavor: 'forever', summary: 'x' })).toBe('#3 [Forever] x');
        expect(Object.keys(bug.FLAVORS)).toEqual(['retail', 'forever']);
    });

    test('closed issues map to fixed only when completed', () => {
        expect(bug.statusForClosedIssue('completed')).toBe('fixed');
        expect(bug.statusForClosedIssue('not_planned')).toBe('closed');
        expect(bug.statusForClosedIssue(null)).toBe('closed');
    });

    test('issue body carries every field and fences the Lua error safely', () => {
        const issue = bug.buildIssue({ ...REPORT, luaError: 'boom ``` end' }, { postUrl: 'https://discord.com/channels/g/t1' });
        expect(issue.title).toBe('[Retail] Bags do not open');
        expect(issue.body).toContain('**KkthnxUI version:** 11.1.1');
        expect(issue.body).toContain('### Steps to reproduce');
        expect(issue.body).toContain('Reported on Discord: https://discord.com/channels/g/t1');
        expect(issue.body.match(/```/g)).toHaveLength(2);
        expect(issue.labels).toEqual(['bug']);
    });

    test('issue never links an expiring Discord file', () => {
        const issue = bug.buildIssue({ ...REPORT, screenshotUrl: 'https://cdn.discordapp.com/x.png?ex=1' });
        expect(issue.body).not.toContain('cdn.discordapp.com');
    });

    test('screenshot keeps its real extension', () => {
        expect(bug.imageExtension('https://cdn/x/shot.JPG?ex=1')).toBe('jpg');
        expect(bug.imageExtension('https://cdn/x/shot')).toBe('png');
        expect(bug.imageExtension('not a url')).toBe('png');
    });

    test('approvers are listed roles or Manage Server', () => {
        const member = (roles, manage = false) => ({
            roles: { cache: new Map(roles.map(r => [r, {}])) },
            permissions: { has: flag => manage && flag === PermissionFlagsBits.ManageGuild },
        });
        expect(bug.canApprove(member(['dev']), ['dev'])).toBe(true);
        expect(bug.canApprove(member(['helper']), ['dev'])).toBe(false);
        expect(bug.canApprove(member([], true), [])).toBe(true);
        expect(bug.canApprove(null, ['dev'])).toBe(false);
    });
});

describe('drafts', () => {
    test('a draft is taken once and expires', () => {
        bug.putDraft('u1', { a: 1 }, 0);
        expect(bug.takeDraft('u1', 1000)).toEqual({ a: 1 });
        expect(bug.takeDraft('u1', 1000)).toBeNull();
        bug.putDraft('u2', { b: 1 }, 0);
        expect(bug.takeDraft('u2', 16 * 60 * 1000)).toBeNull();
    });
});

describe('builders', () => {
    test('main form has five labelled fields within Discord limits', () => {
        const json = bug.buildMainModal().toJSON();
        expect(json.components).toHaveLength(5);
        for (const c of json.components) expect(c.label.length).toBeLessThanOrEqual(45);
        expect(json.components[0].component.options.map(o => o.value)).toEqual(['retail', 'forever']);
    });

    test('report message attaches a long Lua error as a file and pings only the reporter', () => {
        const msg = bug.buildReportMessage({ ...REPORT, luaError: 'e'.repeat(2000), status: 'new' });
        expect(msg.files[0].name).toBe('bug-3-error.txt');
        expect(msg.allowedMentions).toEqual({ users: ['u1'] });
    });

    test('needs info reports ask the reporter for the missing piece', () => {
        expect(bug.buildReportMessage({ ...REPORT, status: 'needs_info' }).content).toMatch(/Needs Info/);
    });

    test('review draft has approve and reject buttons for this report', () => {
        const json = bug.buildReviewMessage(REPORT, 'https://x').components[0].toJSON();
        expect(json.components.map(c => c.custom_id)).toEqual(['bug:approve:r1', 'bug:reject:r1']);
    });
});

function reviewInteraction({ approver = true, id = 'bug:approve:r1' } = {}) {
    return {
        customId: id,
        member: { permissions: { has: () => approver }, roles: { cache: new Map() } },
        user: { id: 'staff' },
        guild: { id: 'g', channels: { fetch: jest.fn(async () => null) } },
        reply: jest.fn(async () => {}),
        deferUpdate: jest.fn(async () => {}),
        editReply: jest.fn(async () => {}),
        followUp: jest.fn(async () => {}),
    };
}

describe('staff review', () => {
    test('a member without approval rights cannot file', async () => {
        const i = reviewInteraction({ approver: false });
        await bug.handleReview(i, true);
        expect(i.reply.mock.calls[0][0].content).toMatch(/Only Developers and Moderators/);
        expect(gh.createIssue).not.toHaveBeenCalled();
    });

    test('nothing is filed without a token', async () => {
        gh.hasToken.mockReturnValue(false);
        const i = reviewInteraction();
        await bug.handleReview(i, true);
        expect(i.reply.mock.calls[0][0].content).toMatch(/GITHUB_TOKEN/);
        expect(BugReport.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('a draft already reviewed is not filed again', async () => {
        BugReport.findOneAndUpdate.mockReturnValue(lean(null));
        const i = reviewInteraction();
        await bug.handleReview(i, true);
        expect(i.reply.mock.calls[0][0].content).toMatch(/already reviewed/);
        expect(gh.createIssue).not.toHaveBeenCalled();
    });

    test('approve files the issue and stores its number', async () => {
        BugReport.findOneAndUpdate.mockReturnValue(lean(REPORT));
        gh.createIssue.mockResolvedValue({ number: 42, url: 'https://github.com/o/r/issues/42' });
        const i = reviewInteraction();
        await bug.handleReview(i, true);
        expect(gh.createIssue).toHaveBeenCalledTimes(1);
        expect(BugReport.updateOne).toHaveBeenCalledWith({ _id: 'r1' }, { issueNumber: 42, issueUrl: 'https://github.com/o/r/issues/42' });
        expect(i.editReply.mock.calls[0][0].content).toContain('issues/42');
    });

    test('a GitHub failure puts the draft back so it can be retried', async () => {
        BugReport.findOneAndUpdate.mockReturnValue(lean(REPORT));
        gh.createIssue.mockRejectedValue(new Error('GitHub API 401'));
        const i = reviewInteraction();
        await bug.handleReview(i, true);
        expect(BugReport.updateOne).toHaveBeenCalledWith({ _id: 'r1' }, { status: 'new', reviewedById: null });
        expect(i.followUp.mock.calls[0][0].content).toMatch(/still open/);
    });

    test('a GitHub failure explains what to fix', async () => {
        BugReport.findOneAndUpdate.mockReturnValue(lean(REPORT));
        gh.createIssue.mockRejectedValue(Object.assign(new Error('GitHub API 403'), { status: 403 }));
        const i = reviewInteraction();
        await bug.handleReview(i, true);
        expect(i.followUp.mock.calls[0][0].content).toMatch(/Issues: Read and write/);
    });

    test('reject never calls GitHub', async () => {
        BugReport.findOneAndUpdate.mockReturnValue(lean(REPORT));
        const i = reviewInteraction({ id: 'bug:reject:r1' });
        await bug.handleReview(i, false);
        expect(gh.createIssue).not.toHaveBeenCalled();
        expect(i.editReply.mock.calls[0][0].content).toMatch(/Not filed/);
    });

    test('reject tells the reporter in their post', async () => {
        BugReport.findOneAndUpdate.mockReturnValue(lean(REPORT));
        const send = jest.fn(async () => {});
        const thread = { archived: false, parent: null, send };
        const i = reviewInteraction({ id: 'bug:reject:r1' });
        i.guild.channels.fetch = jest.fn(async () => thread);
        await bug.handleReview(i, false);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0].content).toMatch(/^<@u1> staff reviewed this report/);
        expect(send.mock.calls[0][0].allowedMentions).toEqual({ users: ['u1'] });
    });
});

describe('GitHub close sync', () => {
    const client = (thread) => ({
        guilds: { cache: new Map([['g', { id: 'g', channels: { fetch: jest.fn(async () => thread) } }]]) },
    });
    const filed = { ...REPORT, status: 'filed', issueNumber: 42 };
    const findReturns = list => BugReport.find.mockReturnValue({ sort: () => ({ limit: () => ({ lean: async () => list }) }) });

    test('a completed issue marks the report fixed and tells the reporter', async () => {
        findReturns([filed]);
        gh.getIssueState.mockResolvedValue({ state: 'closed', stateReason: 'completed' });
        BugReport.findOneAndUpdate.mockReturnValue({ lean: async () => filed });
        const thread = { archived: true, setArchived: jest.fn(async () => {}), setAppliedTags: jest.fn(async () => {}), send: jest.fn(async () => {}), parent: { availableTags: [{ id: 'f', name: 'Fixed' }] } };
        await bug.syncFiledIssues(client(thread));
        expect(BugReport.findOneAndUpdate).toHaveBeenCalledWith({ _id: 'r1', status: 'filed' }, { status: 'fixed', fixedAt: expect.any(Date) });
        expect(thread.setArchived).toHaveBeenCalledWith(false);
        expect(thread.setAppliedTags).toHaveBeenCalledWith(['f']);
        expect(thread.send.mock.calls[0][0].content).toMatch(/<@u1> this bug is fixed/);
    });

    test('an open issue only moves to the back of the queue', async () => {
        findReturns([filed]);
        gh.getIssueState.mockResolvedValue({ state: 'open', stateReason: null });
        await bug.syncFiledIssues(client(null));
        expect(BugReport.findOneAndUpdate).not.toHaveBeenCalled();
        expect(BugReport.updateOne.mock.calls[0][2]).toEqual({ timestamps: false });
    });

    test('a failed check also moves the report back, so it cannot block the rest', async () => {
        findReturns([filed]);
        gh.getIssueState.mockRejectedValue(Object.assign(new Error('GitHub API 404'), { status: 404 }));
        await bug.syncFiledIssues(client(null));
        expect(BugReport.updateOne).toHaveBeenCalledWith({ _id: 'r1' }, { $set: { updatedAt: expect.any(Date) } }, { timestamps: false });
    });

    test('does nothing without a token', async () => {
        gh.hasToken.mockReturnValue(false);
        await bug.syncFiledIssues(client(null));
        expect(BugReport.find).not.toHaveBeenCalled();
    });
});

describe('githubFailureHint', () => {
    test('maps each status to what the owner should change', () => {
        expect(bug.githubFailureHint({ status: 401 }, 'o/r')).toMatch(/rejected the token/);
        expect(bug.githubFailureHint({ status: 403 }, 'o/r')).toMatch(/Issues: Read and write/);
        expect(bug.githubFailureHint({ status: 404 }, 'o/r')).toMatch(/cannot see o\/r/);
        expect(bug.githubFailureHint({ status: 404 }, 'Kkthnx-Wow/KkthnxUI-Forever')).toMatch(/SUPPORT_FOREVER_GITHUB_REPO/);
        expect(bug.githubFailureHint({ status: 500, message: 'GitHub API 500' }, 'o/r')).toBe('GitHub API 500');
    });
});

describe('Needs Info follow-ups', () => {
    const LUA = 'Message: Interface/AddOns/KkthnxUI/Modules/Bags.lua:12: attempt to index a nil value' + '\n' + 'Stack: ...';
    const env = { BUG_FORUM_CHANNEL_ID: 'forum' };
    const draftEdit = jest.fn(async () => {});
    function reply({ content = '', images = [], parentId = 'forum' } = {}) {
        const attachments = new Map(images.map((url, n) => [String(n), { url, contentType: 'image/png' }]));
        const thread = { archived: false, parent: { availableTags: [{ id: 'n', name: 'New' }, { id: 'r', name: 'Retail' }] }, setAppliedTags: jest.fn(async () => {}), send: jest.fn(async () => {}) };
        return {
            content, attachments, channelId: 't1', channel: { parentId },
            guild: { id: 'g', channels: { fetch: jest.fn(async () => thread), cache: new Map([['review', { messages: { edit: draftEdit } }]]) } },
            thread,
        };
    }
    const needsInfo = { ...REPORT, status: 'needs_info', draftChannelId: 'review', draftMessageId: 'd1' };

    test('plain chat in a bug post never touches the database', async () => {
        expect(await bug.noteBugReply(reply({ content: 'same here' }), env)).toBe(false);
        expect(BugReport.findOne).not.toHaveBeenCalled();
    });

    test('messages outside the bug forum are ignored', async () => {
        expect(await bug.noteBugReply(reply({ content: LUA, parentId: 'other' }), env)).toBe(false);
        expect(BugReport.findOne).not.toHaveBeenCalled();
    });

    test('a pasted Lua error fills the report, retags it New and refreshes the draft', async () => {
        BugReport.findOne.mockReturnValue({ lean: async () => needsInfo });
        BugReport.findOneAndUpdate.mockReturnValue({ lean: async () => ({ ...needsInfo, status: 'new', luaError: LUA }) });
        const msg = reply({ content: LUA });
        expect(await bug.noteBugReply(msg, env)).toBe(true);
        const [filter, update] = BugReport.findOneAndUpdate.mock.calls[0];
        expect(filter).toEqual({ _id: 'r1', status: 'needs_info' });
        expect(update.$set).toEqual({ status: 'new', luaError: LUA, module: 'Bags', errorAt: 'Modules/Bags.lua:12' });
        expect(msg.thread.setAppliedTags).toHaveBeenCalledWith(['r', 'n']);
        expect(draftEdit).toHaveBeenCalledWith('d1', expect.objectContaining({ embeds: expect.any(Array) }));
    });

    test('a screenshot counts, and an existing error is never replaced', async () => {
        BugReport.findOne.mockReturnValue({ lean: async () => ({ ...needsInfo, luaError: 'first' }) });
        BugReport.findOneAndUpdate.mockReturnValue({ lean: async () => ({ ...needsInfo, status: 'new' }) });
        await bug.noteBugReply(reply({ content: LUA, images: ['https://cdn/x.png'] }), env);
        expect(BugReport.findOneAndUpdate.mock.calls[0][1].$set).toEqual({ status: 'new', screenshotUrl: 'https://cdn/x.png' });
    });

    test('a report that is not Needs Info is left alone', async () => {
        BugReport.findOne.mockReturnValue({ lean: async () => null });
        expect(await bug.noteBugReply(reply({ content: LUA }), env)).toBe(false);
        expect(BugReport.findOneAndUpdate).not.toHaveBeenCalled();
    });
});

describe('panel button cooldown', () => {
    const press = () => ({
        customId: bug.ID.start,
        user: { id: 'u9' },
        guild: { channels: { cache: new Map() } },
        reply: jest.fn(async () => {}),
        showModal: jest.fn(async () => {}),
    });

    test('a second press within the cooldown is refused', async () => {
        const first = press();
        await bug.handleBugButton(first);
        expect(first.reply.mock.calls[0][0].content).not.toMatch(/just opened/);
        const second = press();
        await bug.handleBugButton(second);
        expect(second.reply.mock.calls[0][0].content).toMatch(/You just opened a report\. Try again in \d+s\./);
    });

    test('the button shares the /bug command bucket', async () => {
        cooldowns.consume('bug', 'u9', bug.START_COOLDOWN_S);
        const i = press();
        await bug.handleBugButton(i);
        expect(i.reply.mock.calls[0][0].content).toMatch(/just opened/);
    });
});

describe('deleted bug posts', () => {
    const env = { BUG_FORUM_CHANNEL_ID: '111111111111111111' };

    test('an open report on a deleted post is closed', async () => {
        BugReport.updateOne.mockResolvedValueOnce({ modifiedCount: 1 });
        expect(await bug.handleThreadDelete({ id: 't1', parentId: env.BUG_FORUM_CHANNEL_ID }, env)).toBe(true);
        expect(BugReport.updateOne).toHaveBeenCalledWith(
            { threadId: 't1', status: { $in: ['new', 'needs_info', 'filed'] } }, { $set: { status: 'closed' } },
        );
    });

    test('a thread outside the bug forum is ignored', async () => {
        expect(await bug.handleThreadDelete({ id: 't1', parentId: 'other' }, env)).toBe(false);
        expect(BugReport.updateOne).not.toHaveBeenCalled();
    });

    test('a post with no open report reports nothing closed', async () => {
        BugReport.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
        expect(await bug.handleThreadDelete({ id: 't2', parentId: env.BUG_FORUM_CHANNEL_ID }, env)).toBe(false);
    });
});

describe('game context and grouping', () => {
    const QUEST = { type: 'quest', id: 86231, url: 'https://www.wowhead.com/quest=86231' };

    test('the error origin names the module and the file line', () => {
        expect(bug.errorOrigin('Interface/AddOns/KkthnxUI/Modules/Bags/Core.lua:120: attempt to index a nil value'))
            .toEqual({ module: 'Bags', errorAt: 'Modules/Bags/Core.lua:120' });
        expect(bug.errorOrigin('[string "@Interface\\AddOns\\KkthnxUI\\Libraries\\oUF\\ouf.lua"]:55: bad argument #1'))
            .toEqual({ module: 'Library oUF', errorAt: 'Libraries/oUF/ouf.lua:55' });
        expect(bug.errorOrigin('KkthnxUI/Core/Functions.lua:9: attempt to call a nil value').module).toBe('Core');
    });

    test('an error from another addon gives no module', () => {
        expect(bug.errorOrigin('Interface/AddOns/Questie/Modules/QuestieQuest.lua:3: attempt to index a nil value'))
            .toEqual({ module: '', errorAt: '' });
        expect(bug.errorOrigin('')).toEqual({ module: '', errorAt: '' });
    });

    test('Wowhead links anywhere in the report are collected', () => {
        const out = bug.enrichReport({ summary: 'Tracker breaks', steps: 'Take https://www.wowhead.com/quest=86231/a-quest', context: '' });
        expect(out.gameRefs).toEqual([QUEST]);
    });

    test('the issue and the post show the module and context', () => {
        const report = { ...REPORT, module: 'Bags', errorAt: 'Modules/Bags/Core.lua:120', context: 'Turning in a quest', gameRefs: [QUEST] };
        const issue = bug.buildIssue(report);
        expect(issue.title).toBe('[Retail] Bags: Bags do not open');
        expect(issue.body).toContain('**Module:** Bags (`Modules/Bags/Core.lua:120`)');
        expect(issue.body).toContain('### Game context\nTurning in a quest\n[Quest 86231](https://www.wowhead.com/quest=86231)');
        const names = bug.buildReportMessage(report).embeds[0].toJSON().fields.map(f => f.name);
        expect(names).toEqual(expect.arrayContaining(['Game context', 'Module']));
    });

    test('a report without context keeps the old issue layout', () => {
        const issue = bug.buildIssue(REPORT);
        expect(issue.title).toBe('[Retail] Bags do not open');
        expect(issue.body).not.toMatch(/Module|Game context/);
    });

    test('related reports say why they look the same', () => {
        const report = { errorAt: 'Modules/Bags/Core.lua:120', gameRefs: [QUEST] };
        expect(bug.relatedReason(report, { errorAt: 'Modules/Bags/Core.lua:120' })).toBe('same error line');
        expect(bug.relatedReason(report, { gameRefs: [QUEST] })).toBe('same Quest 86231');
        expect(bug.relatedReason(report, { errorAt: 'x', gameRefs: [] })).toBeNull();
    });

    test('the related lookup asks only for open reports and skips the report itself', async () => {
        const chain = { sort: () => chain, limit: () => chain, lean: async () => [{ number: 4, threadId: 't4', errorAt: 'Modules/Bags/Core.lua:120' }] };
        BugReport.find.mockReturnValue(chain);
        const related = await bug.findRelatedReports({ _id: 'r1', guildId: 'g', errorAt: 'Modules/Bags/Core.lua:120', gameRefs: [] });
        const [query] = BugReport.find.mock.calls[0];
        expect(query._id).toEqual({ $ne: 'r1' });
        expect(query.$or).toEqual([{ errorAt: 'Modules/Bags/Core.lua:120' }]);
        expect(related).toEqual([expect.objectContaining({ number: 4, reason: 'same error line' })]);
        const desc = bug.buildReviewMessage(REPORT, 'https://x', related).embeds[0].toJSON().description;
        expect(desc).toMatch(/^\*\*Possibly the same bug:\*\* #4 <#t4> \(same error line\)/);
    });

    test('a report with nothing to group on skips the lookup', async () => {
        expect(await bug.findRelatedReports({ _id: 'r1', guildId: 'g', errorAt: '', gameRefs: [] })).toEqual([]);
        expect(BugReport.find).not.toHaveBeenCalled();
    });

    test('a shared quest counts as a duplicate even with different words', () => {
        const others = [{ number: 9, summary: 'Objective text missing', gameRefs: [QUEST] }];
        expect(bug.rankSimilar('Tracker vanished', others, 3, [QUEST])).toEqual(others);
        expect(bug.rankSimilar('Tracker vanished', others, 3, [])).toEqual([]);
    });
});

describe('second form', () => {
    test('a form opened before the context field existed still goes through', async () => {
        bug.putDraft('u5', { flavor: 'retail', summary: 's', steps: '', gameVersion: '', addonVersion: '1' });
        const missing = id => { throw new Error(`no field ${id}`); };
        const i = {
            customId: bug.ID.extraModal,
            user: { id: 'u5' },
            guild: { channels: { cache: new Map() } },
            fields: {
                fields: new Map([['bug_lua', { value: '' }]]),
                getTextInputValue: id => (id === 'bug_lua' ? '' : missing(id)),
                getUploadedFiles: () => null,
            },
            isFromMessage: () => true,
            update: jest.fn(async () => {}),
            editReply: jest.fn(async () => {}),
        };
        await bug.handleBugModal(i);
        // No forum in this test, so it stops at the setup message, past the field reads.
        expect(i.editReply.mock.calls[0][0].content).toMatch(/not set up/);
    });
});
