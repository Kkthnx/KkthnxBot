/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Announces new GitHub releases of every supported addon in the release
// channel. Both addon repositories turn a pushed tag into a release themselves. A full release pings that addon's release role and a prerelease
// pings the Beta Pings role, each only when that role is configured. The last
// posted tag of each addon is kept in BotState so a restart never posts a
// release twice.

const BotState = require('../database/BotStateSchema');
const { allSupportSettings, DEFAULT_PRODUCT } = require('./features');
const { getRecentReleases } = require('./githubReleases');
const { buildReleaseAnnouncement } = require('./supportReplies');
const { missingPermissions, describeMissing } = require('./channelAccess');
const { startPolling } = require('./scheduler');
const logger = require('./logger');
const { releaseChannelId } = require('../../config.json');

const POLL_INTERVAL_MS = 15 * 60 * 1000;
const FIRST_POLL_DELAY_MS = 30 * 1000;
const LOOKBACK = 5;

function feedSettings(env = process.env) {
    const channelId = (env.CHANGELOG_CHANNEL_ID || '').trim() || releaseChannelId;
    return {
        channelId: channelId.toLowerCase() === 'off' ? '' : channelId,
        betaRoleId: (env.BETA_PING_ROLE_ID || '').trim(),
    };
}

/**
 * Releases to post, oldest first. `releases` is newest first, as GitHub
 * returns it. With no saved tag the feed adopts the newest release silently,
 * so turning it on never dumps history.
 *
 * What counts as new is the publish date, not the place in the list. By place,
 * deleting a bad release announced the one before it a second time, and a
 * draft published late sat below the saved tag and was never announced. State
 * saved before the date was kept falls back to the place.
 */
function pickNewReleases(releases, lastTag, lastAt = null) {
    if (!Array.isArray(releases) || !releases.length || !lastTag) return [];
    if (lastAt) {
        return releases
            .filter(r => r.tag !== lastTag && r.publishedAt && r.publishedAt > lastAt)
            .sort((x, y) => x.publishedAt - y.publishedAt);
    }
    const idx = releases.findIndex(r => r.tag === lastTag);
    if (idx === 0) return [];
    const fresh = idx === -1 ? releases.slice(0, 1) : releases.slice(0, idx);
    return fresh.reverse();
}

/** Message payload for one release, pinging only the matching opt-in role. */
function buildReleasePost(release, feed, settings) {
    const roleId = release.prerelease ? feed.betaRoleId : settings.releaseRoleId;
    return {
        content: roleId ? `<@&${roleId}>` : undefined,
        ...buildReleaseAnnouncement(release, settings),
        allowedMentions: { parse: [], roles: roleId ? [roleId] : [] },
    };
}

// Retail keeps the field it had before there were two addons, so an upgrade
// never forgets what was already posted.
const tagField = key => (key === DEFAULT_PRODUCT ? 'lastReleaseTag' : `releaseTags.${key}`);

function savedTag(state, key) {
    if (!state) return null;
    return (key === DEFAULT_PRODUCT ? state.lastReleaseTag : state.releaseTags?.[key]) || null;
}

async function saveRelease(guildId, key, release) {
    const set = { [tagField(key)]: release.tag };
    if (release.publishedAt) set[`releaseDates.${key}`] = release.publishedAt;
    await BotState.findOneAndUpdate({ guildId }, set, { upsert: true });
}

async function runReleaseFeed(client, env = process.env) {
    const feed = feedSettings(env);
    if (!feed.channelId) return;
    const channel = client.channels.cache.get(feed.channelId);
    if (!channel || !channel.guild) return; // not on this shard, or the id is wrong
    const guildId = channel.guild.id;
    const state = await BotState.findOne({ guildId }, { lastReleaseTag: 1, releaseTags: 1, releaseDates: 1 }).lean();

    // One addon failing must not hold back the releases of the other. The first
    // error still surfaces so the scheduler logs it.
    let failure = null;
    for (const settings of allSupportSettings(env)) {
        try {
            await postNewReleases({ channel, guildId, feed, settings, lastTag: savedTag(state, settings.key), lastAt: state?.releaseDates?.[settings.key] || null });
        } catch (err) {
            failure ||= err;
        }
    }
    if (failure) throw failure;
}

async function postNewReleases({ channel, guildId, feed, settings, lastTag, lastAt }) {
    const releases = await getRecentReleases(settings.repo, LOOKBACK);
    if (!releases.length) return;

    if (!lastTag) {
        await saveRelease(guildId, settings.key, releases[0]);
        logger.info(`[RELEASES] ${settings.productName} feed started at ${releases[0].tag}, nothing posted.`);
        return;
    }

    const fresh = pickNewReleases(releases, lastTag, lastAt);
    if (!fresh.length) {
        // First run since dates are kept: note the date of what was posted last.
        const posted = !lastAt && releases.find(r => r.tag === lastTag);
        if (posted?.publishedAt) await saveRelease(guildId, settings.key, posted);
        return;
    }

    // Leave the saved tag alone when the bot cannot post, so the release goes
    // out once the permission is fixed instead of being skipped.
    const missing = missingPermissions(channel, 'embed');
    if (missing.includes('SendMessages') || missing.includes('ViewChannel')) {
        logger.warn(`[RELEASES] Cannot post ${fresh.length} ${settings.productName} release(s): ${describeMissing(channel, missing)}.`);
        return;
    }

    for (const release of fresh) {
        await channel.send(buildReleasePost(release, feed, settings));
        // Save after each post so a failure midway never reposts earlier ones.
        await saveRelease(guildId, settings.key, release);
        logger.info(`[RELEASES] Posted ${settings.productName} ${release.tag} to #${channel.name}.`);
    }
}

/** Starts the poller, unless it is turned off. */
function startReleaseFeed(client, env = process.env) {
    if (!feedSettings(env).channelId) {
        logger.info('[RELEASES] CHANGELOG_CHANNEL_ID is off, so no releases are announced.');
        return null;
    }
    return startPolling({
        name: 'RELEASES',
        task: () => runReleaseFeed(client, env),
        intervalMs: POLL_INTERVAL_MS,
        immediate: true,
        delayMs: FIRST_POLL_DELAY_MS,
    });
}

module.exports = { startReleaseFeed, runReleaseFeed, pickNewReleases, buildReleasePost, feedSettings };
