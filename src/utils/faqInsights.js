/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// What the automatic answers are missing. Unanswered questions and "Not it"
// votes go to the mod-log once a week, and staff can pull the same list any
// time with /tag unanswered, so the FAQ grows from real questions.

const Unanswered = require('../database/UnansweredSchema');
const Tag = require('../database/TagSchema');
const BotState = require('../database/BotStateSchema');
const { brandedEmbed, COLORS, footerFor } = require('./brand');
const { fitLines, LIMITS } = require('./embedText');
const { getModLogChannel } = require('./auditLog');
const { startPolling } = require('./scheduler');
const logger = require('./logger');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const LIST_LIMIT = 15;

function oneLine(text, max = 140) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** The digest embed: recent questions, then entries members said missed. */
function buildInsightsEmbed({ questions, weakTags, sinceLabel }) {
    const embed = brandedEmbed({ color: COLORS.primary, footer: footerFor('FAQ insights') })
        .setTitle(`Questions the FAQ did not answer ${sinceLabel}`);

    const lines = questions.map(q => {
        const when = `<t:${Math.floor(new Date(q.createdAt).getTime() / 1000)}:d>`;
        const missed = q.missedTag ? ` *(answered with \`${q.missedTag}\`, marked Not it)*` : '';
        return `• ${oneLine(q.text)} ${when} <#${q.channelId}>${missed}`;
    });
    embed.setDescription(lines.length
        ? fitLines(lines, LIMITS.description, { more: n => `_…and ${n} more, see \`/tag unanswered\`_` })
        : 'Nothing new. Every question either matched an FAQ entry or stayed quiet.');

    if (weakTags.length) {
        embed.addFields({
            name: 'Entries marked Not it most',
            value: weakTags.map(t => `\`${t.name}\` ${t.notHelpful} not it, ${t.helpful} helped`).join('\n').slice(0, LIMITS.fieldValue),
        });
    }
    embed.addFields({ name: 'Next step', value: 'Turn the common ones into answers with `/tag create`. The bot uses new entries within two minutes.' });
    return embed;
}

async function loadInsights(guildId, since = null) {
    const filter = { guildId, ...(since ? { createdAt: { $gt: since } } : {}) };
    const [questions, weakTags] = await Promise.all([
        Unanswered.find(filter).sort({ createdAt: -1 }).limit(LIST_LIMIT).lean(),
        Tag.find({ guildId, notHelpful: { $gt: 0 } }, { name: 1, helpful: 1, notHelpful: 1 })
            .sort({ notHelpful: -1 }).limit(5).lean(),
    ]);
    return { questions, weakTags };
}

/** Posts the weekly digest for one guild when a week has passed and there is news. */
async function runDigest(guild, now = Date.now()) {
    const state = await BotState.findOne({ guildId: guild.id }, { lastFaqDigestAt: 1 }).lean();
    const last = state?.lastFaqDigestAt ? new Date(state.lastFaqDigestAt) : null;
    if (last && now - last.getTime() < WEEK_MS) return false;

    // First run: start the clock without posting, so turning this on is quiet.
    if (!last) {
        await BotState.updateOne({ guildId: guild.id }, { lastFaqDigestAt: new Date(now) }, { upsert: true });
        return false;
    }

    const channel = await getModLogChannel(guild);
    if (!channel) return false;
    const insights = await loadInsights(guild.id, last);
    if (insights.questions.length) {
        await channel.send({ embeds: [buildInsightsEmbed({ ...insights, sinceLabel: 'this week' })], allowedMentions: { parse: [] } });
    }
    await BotState.updateOne({ guildId: guild.id }, { lastFaqDigestAt: new Date(now) }, { upsert: true });
    return insights.questions.length > 0;
}

function startFaqDigest(client) {
    return startPolling({
        name: 'FAQ_DIGEST',
        intervalMs: CHECK_INTERVAL_MS,
        immediate: true,
        delayMs: 2 * 60 * 1000,
        task: async () => {
            for (const guild of client.guilds.cache.values()) {
                await runDigest(guild).catch(err => logger.warn(`[FAQ_DIGEST] ${guild.id}: ${err.message}`));
            }
        },
    });
}

module.exports = { buildInsightsEmbed, loadInsights, runDigest, startFaqDigest, WEEK_MS };
