/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// The release feed must post each release once, in order, never dump history
// on first run, and never lose a release to a missing permission.

jest.mock('../src/database/BotStateSchema', () => ({
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(async () => ({})),
}));
jest.mock('../src/utils/githubReleases', () => ({
    ...jest.requireActual('../src/utils/githubReleases'),
    getRecentReleases: jest.fn(),
}));
jest.mock('../src/utils/scheduler', () => ({ startPolling: jest.fn(() => 'handle') }));

const BotState = require('../src/database/BotStateSchema');
const { getRecentReleases } = require('../src/utils/githubReleases');
const { startPolling } = require('../src/utils/scheduler');
const { pickNewReleases, buildReleasePost, runReleaseFeed, startReleaseFeed, feedSettings } = require('../src/utils/releaseFeed');

const rel = (tag, prerelease = false) => ({ tag, name: tag, url: null, body: `notes ${tag}`, publishedAt: null, prerelease, zipUrl: null });
const ENV = { CHANGELOG_CHANNEL_ID: 'chan', RELEASE_PING_ROLE_ID: 'rel', BETA_PING_ROLE_ID: 'beta' };
const lean = value => ({ lean: async () => value });

function fakeClient({ canSend = true } = {}) {
    const channel = {
        id: 'chan',
        name: 'changelog',
        guild: { id: 'g1', members: { me: {} } },
        permissionsFor: () => ({ has: () => canSend }),
        send: jest.fn(async () => ({})),
    };
    return { client: { channels: { cache: new Map([['chan', channel]]) } }, channel };
}

beforeEach(() => jest.clearAllMocks());

const RETAIL = 'Kkthnx-Wow/KkthnxUI';
const FOREVER = 'Kkthnx-Wow/KkthnxUI-Forever';
const serve = byRepo => getRecentReleases.mockImplementation(async repo => {
    const list = byRepo[repo] || [];
    if (list instanceof Error) throw list;
    return list;
});

describe('pickNewReleases', () => {
    const list = [rel('3'), rel('2'), rel('1')];

    test('first run with no saved tag posts nothing', () => {
        expect(pickNewReleases(list, null)).toEqual([]);
    });
    test('nothing new when the saved tag is the newest', () => {
        expect(pickNewReleases(list, '3')).toEqual([]);
    });
    test('returns every newer release, oldest first', () => {
        expect(pickNewReleases(list, '1').map(r => r.tag)).toEqual(['2', '3']);
    });
    test('saved tag outside the window posts only the newest', () => {
        expect(pickNewReleases(list, '0.9').map(r => r.tag)).toEqual(['3']);
    });
    test('does not mutate the input', () => {
        pickNewReleases(list, '1');
        expect(list.map(r => r.tag)).toEqual(['3', '2', '1']);
    });
});

describe('buildReleasePost', () => {
    const feed = { betaRoleId: 'beta' };
    const settings = { repo: 'o/r', curseforgeUrl: 'https://cf', productName: 'KkthnxUI', releaseRoleId: 'rel' };

    test('full release pings only the release role', () => {
        const p = buildReleasePost(rel('2'), feed, settings);
        expect(p.content).toBe('<@&rel>');
        expect(p.allowedMentions).toEqual({ parse: [], roles: ['rel'] });
    });
    test('prerelease pings the beta role', () => {
        expect(buildReleasePost(rel('2-beta', true), feed, settings).allowedMentions.roles).toEqual(['beta']);
    });
    test('no role set means no ping at all', () => {
        const p = buildReleasePost(rel('2'), {}, { ...settings, releaseRoleId: '' });
        expect(p.content).toBeUndefined();
        expect(p.allowedMentions.roles).toEqual([]);
    });
});

describe('the announcement', () => {
    const { supportSettings } = require('../src/utils/features');
    const { announcementNotes } = require('../src/utils/supportReplies');
    const post = (key, over) => {
        const p = buildReleasePost({ ...rel('1.1.24'), url: 'https://github.com/o/r/releases/tag/1.1.24', ...over }, {}, supportSettings({}, key));
        return { embed: p.embeds[0].toJSON(), buttons: p.components[0].toJSON().components };
    };

    test('names the addon, game and version, and links both sites', () => {
        const { embed, buttons } = post('forever', { publishedAt: new Date('2026-12-20T10:00:00Z') });
        expect(embed.title).toBe('KkthnxUI Forever 1.1.24');
        expect(embed.description).toMatch(/^A new version for \*\*WoW Forever\*\*/);
        expect(embed.timestamp).toBe('2026-12-20T10:00:00.000Z');
        expect(buttons.map(b => b.url)).toEqual(['https://www.curseforge.com/wow/addons/kkthnxui-forever', 'https://github.com/o/r/releases/tag/1.1.24']);
        expect(post('retail').buttons[0].url).toBe('https://www.curseforge.com/wow/addons/kkthnxui');
    });

    test('a beta says so, and a release without notes or page still posts', () => {
        const { embed, buttons } = post('retail', { prerelease: true, body: '', url: null });
        expect(embed.description).toBe('A new **beta** for **WoW Retail** is available.');
        expect(buttons[1].url).toBe('https://github.com/Kkthnx-Wow/KkthnxUI/releases');
    });

    test('packager headings and links are dropped', () => {
        const body = '# KkthnxUI\r\n\r\n## [11.1.1](https://github.com/x/tree/11.1.1) (2026-12-20)\r\n[Full Changelog](https://a) [Previous Releases](https://b)\r\n\r\n- Fix bags  \r\n- Fix chat';
        expect(announcementNotes(body, '11.1.1')).toBe('- Fix bags\n- Fix chat');
    });

    test('a changelog file shows only the new version', () => {
        const body = '# KkthnxUI 1.1.24\n\nRestart the game.\n\n## New\n\n### Bags\n\n- Search\n\n# KkthnxUI 1.1.23\n\n- Old';
        expect(announcementNotes(body, '1.1.24')).toBe('Restart the game.\n\n### New\n**Bags**\n- Search');
    });

    test('long notes are cut at a line and point to GitHub', () => {
        const notes = announcementNotes(`## New\n${'- A change with a few words in it\n'.repeat(500)}`, '1');
        expect(notes.length).toBeLessThan(1600);
        expect(notes).toMatch(/words in it\n\n\*The full list is on GitHub\.\*$/);
    });
});

describe('runReleaseFeed', () => {
    test('first run records the newest tag without posting', async () => {
        const { client, channel } = fakeClient();
        serve({ [RETAIL]: [rel('3'), rel('2')] });
        BotState.findOne.mockReturnValue(lean(null));
        await runReleaseFeed(client, ENV);
        expect(channel.send).not.toHaveBeenCalled();
        expect(BotState.findOneAndUpdate).toHaveBeenCalledWith({ guildId: 'g1' }, { lastReleaseTag: '3' }, { upsert: true });
    });

    test('posts new releases in order and saves each tag', async () => {
        const { client, channel } = fakeClient();
        serve({ [RETAIL]: [rel('3'), rel('2'), rel('1')] });
        BotState.findOne.mockReturnValue(lean({ lastReleaseTag: '1' }));
        await runReleaseFeed(client, ENV);
        expect(channel.send).toHaveBeenCalledTimes(2);
        const saved = BotState.findOneAndUpdate.mock.calls.map(c => c[1].lastReleaseTag);
        expect(saved).toEqual(['2', '3']);
    });

    test('a failed send keeps the earlier tag so the rest retry next tick', async () => {
        const { client, channel } = fakeClient();
        channel.send.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('boom'));
        serve({ [RETAIL]: [rel('3'), rel('2'), rel('1')] });
        BotState.findOne.mockReturnValue(lean({ lastReleaseTag: '1' }));
        await expect(runReleaseFeed(client, ENV)).rejects.toThrow('boom');
        expect(BotState.findOneAndUpdate.mock.calls.map(c => c[1].lastReleaseTag)).toEqual(['2']);
    });

    test('missing permission posts nothing and keeps the saved tag', async () => {
        const { client, channel } = fakeClient({ canSend: false });
        serve({ [RETAIL]: [rel('2'), rel('1')] });
        BotState.findOne.mockReturnValue(lean({ lastReleaseTag: '1' }));
        await runReleaseFeed(client, ENV);
        expect(channel.send).not.toHaveBeenCalled();
        expect(BotState.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('channel on another shard is a quiet no-op', async () => {
        await runReleaseFeed({ channels: { cache: new Map() } }, ENV);
        expect(getRecentReleases).not.toHaveBeenCalled();
    });
});

describe('two addons in one feed', () => {
    const at = (tag, day) => ({ ...rel(tag), publishedAt: new Date(Date.UTC(2026, 11, day)) });

    test('a Forever release posts by itself, without the Retail ping', async () => {
        const { client, channel } = fakeClient();
        serve({ [RETAIL]: [rel('11.1.1')], [FOREVER]: [rel('1.1.24'), rel('1.1.23')] });
        BotState.findOne.mockReturnValue(lean({ lastReleaseTag: '11.1.1', releaseTags: { forever: '1.1.23' } }));
        await runReleaseFeed(client, ENV);
        expect(channel.send).toHaveBeenCalledTimes(1);
        const post = channel.send.mock.calls[0][0];
        expect(post.embeds[0].toJSON().title).toBe('KkthnxUI Forever 1.1.24');
        expect(post.content).toBeUndefined();
        expect(BotState.findOneAndUpdate).toHaveBeenCalledWith({ guildId: 'g1' }, { 'releaseTags.forever': '1.1.24' }, { upsert: true });
    });

    test('its own role is pinged when set', async () => {
        const { client, channel } = fakeClient();
        serve({ [FOREVER]: [rel('1.1.24'), rel('1.1.23')] });
        BotState.findOne.mockReturnValue(lean({ releaseTags: { forever: '1.1.23' } }));
        await runReleaseFeed(client, { ...ENV, FOREVER_RELEASE_PING_ROLE_ID: 'fr' });
        expect(channel.send.mock.calls[0][0].content).toBe('<@&fr>');
    });

    test('upgrading a Retail-only feed adopts Forever without posting its history', async () => {
        const { client, channel } = fakeClient();
        serve({ [RETAIL]: [rel('11.1.1')], [FOREVER]: [rel('1.1.24'), rel('1.1.23')] });
        BotState.findOne.mockReturnValue(lean({ lastReleaseTag: '11.1.1' }));
        await runReleaseFeed(client, ENV);
        expect(channel.send).not.toHaveBeenCalled();
        expect(BotState.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    test('one repository failing does not hold back the other', async () => {
        const { client, channel } = fakeClient();
        serve({ [RETAIL]: new Error('GitHub API 503'), [FOREVER]: [rel('1.1.24'), rel('1.1.23')] });
        BotState.findOne.mockReturnValue(lean({ lastReleaseTag: '11.1.1', releaseTags: { forever: '1.1.23' } }));
        await expect(runReleaseFeed(client, ENV)).rejects.toThrow('503');
        expect(channel.send).toHaveBeenCalledTimes(1);
    });

    test('deleting the newest release never announces the one before again', () => {
        expect(pickNewReleases([at('11.1.1', 1)], '11.1.2', new Date(Date.UTC(2026, 11, 5)))).toEqual([]);
    });

    test('a draft published late is announced although it sits lower in the list', () => {
        const list = [at('3', 10), at('2.1', 12), at('2', 1)];
        expect(pickNewReleases(list, '3', new Date(Date.UTC(2026, 11, 10))).map(r => r.tag)).toEqual(['2.1']);
    });

    test('the update for tag and date is valid for the real schema', () => {
        const Real = jest.requireActual('../src/database/BotStateSchema');
        const q = Real.findOneAndUpdate({ guildId: 'g' }, { 'releaseTags.forever': '1.1.24', 'releaseDates.forever': '2026-12-22T00:00:00Z' });
        q._castUpdate ? q._update = q._castUpdate(q._update, false) : null;
        expect(q.getUpdate().$set['releaseTags.forever']).toBe('1.1.24');
        expect(q.getUpdate().$set['releaseDates.forever']).toBeInstanceOf(Date);
    });
});

describe('startReleaseFeed', () => {
    test('can be turned off', () => {
        expect(startReleaseFeed({}, { CHANGELOG_CHANNEL_ID: 'off' })).toBeNull();
        expect(startPolling).not.toHaveBeenCalled();
    });
    test('without a setting it uses the channel from config.json', () => {
        expect(startReleaseFeed({}, {})).toBe('handle');
        expect(feedSettings({}).channelId).toBe('889546292685049856');
        expect(feedSettings({ CHANGELOG_CHANNEL_ID: '5' }).channelId).toBe('5');
    });
    test('starts polling when a channel is set', () => {
        expect(startReleaseFeed({}, ENV)).toBe('handle');
        expect(startPolling).toHaveBeenCalledWith(expect.objectContaining({ name: 'RELEASES', immediate: true }));
    });
});
