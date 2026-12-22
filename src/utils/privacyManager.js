/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const Infraction = require('../database/InfractionSchema');
const Reminder = require('../database/ReminderSchema');
const Giveaway = require('../database/GiveawaySchema');
const Suggestion = require('../database/SuggestionSchema');
const Tag = require('../database/TagSchema');
const Ticket = require('../database/TicketSchema');
const BugReport = require('../database/BugReportSchema');
const Unanswered = require('../database/UnansweredSchema');
const { refreshSuggestionPosts } = require('./suggestionManager');
const { brandedEmbed, COLORS, footerFor } = require('./brand');
const logger = require('./logger');

// The most suggestion posts one erase redraws, newest first. The rest catch up
// on their next vote.
const MAX_REFRESHED_POSTS = 25;

// Bug report fields that are bookkeeping or name staff, not the member's data.
// Every other field is exported, so one added later is never forgotten.
const INTERNAL_BUG_FIELDS = new Set(['_id', '__v', 'guildId', 'reporterId', 'draftChannelId', 'draftMessageId', 'reviewedById', 'createdAt']);

function exportBugReport(report) {
    const fields = Object.entries(report).filter(([name]) => !INTERNAL_BUG_FIELDS.has(name));
    return { ...Object.fromEntries(fields), at: report.createdAt };
}

const includes = (list, userId) => (list || []).includes(userId);

/** Suggestions the member voted on, either way. */
const votedOn = (guildId, userId) => ({ guildId, $or: [{ upvotes: userId }, { downvotes: userId }] });

/**
 * Gathers everything the bot stores about a user in one guild, for a
 * self-service data export.
 *
 * This has to cover every collection that keys on a user, or the export quietly
 * understates what's held. Anything added here needs a matching row in
 * PRIVACY.md and, unless there's a reason to keep it, in deleteUserData below.
 */
async function exportUserData(guildId, userId) {
    const [infractions, reminders, giveaways, suggestions, tags, tickets, bugs, questions] = await Promise.all([
        Infraction.find({ guildId, userId }).lean(),
        Reminder.find({ guildId, userId }, { message: 1, remindAt: 1 }).lean(),
        Giveaway.find(
            { guildId, $or: [{ entries: userId }, { winners: userId }, { hostId: userId }] },
            { prize: 1, endsAt: 1, entries: 1, winners: 1, hostId: 1 },
        ).lean(),
        Suggestion.find(
            { guildId, $or: [{ authorId: userId }, { upvotes: userId }, { downvotes: userId }] },
            { authorId: 1, text: 1, status: 1, decisionReason: 1, upvotes: 1, downvotes: 1, createdAt: 1 },
        ).lean(),
        Tag.find({ guildId, authorId: userId }, { name: 1, content: 1, uses: 1, createdAt: 1 }).lean(),
        Ticket.find({ guildId, openerId: userId }, { number: 1, type: 1, status: 1, summary: 1, version: 1, closeReason: 1, createdAt: 1, closedAt: 1 }).lean(),
        BugReport.find({ guildId, reporterId: userId }).lean(),
        Unanswered.find({ guildId, userId }, { text: 1, missedTag: 1, createdAt: 1 }).lean(),
    ]);

    return {
        exportedAt: new Date().toISOString(),
        guildId,
        userId,
        infractions: infractions.map(i => ({ type: i.type, reason: i.reason, durationMs: i.durationMs, at: i.createdAt })),
        reminders: reminders.map(r => ({ message: r.message, remindAt: r.remindAt })),
        giveawayEntries: giveaways
            // A win stays on record after an erase takes the entry away.
            .filter(g => includes(g.entries, userId) || includes(g.winners, userId))
            .map(g => ({ prize: g.prize, endsAt: g.endsAt, won: includes(g.winners, userId) })),
        giveawaysHosted: giveaways.filter(g => g.hostId === userId).map(g => ({ prize: g.prize, endsAt: g.endsAt })),
        suggestions: suggestions.filter(s => s.authorId === userId).map(s => ({ text: s.text, status: s.status, decisionReason: s.decisionReason, at: s.createdAt })),
        suggestionVotes: suggestions
            .filter(s => includes(s.upvotes, userId) || includes(s.downvotes, userId))
            .map(s => ({ text: s.text, vote: includes(s.upvotes, userId) ? 'up' : 'down' })),
        tags: tags.map(t => ({ name: t.name, content: t.content, uses: t.uses, at: t.createdAt })),
        tickets: tickets.map(t => ({ number: t.number, type: t.type, status: t.status, summary: t.summary, version: t.version, closeReason: t.closeReason, at: t.createdAt, closedAt: t.closedAt })),
        bugReports: bugs.map(exportBugReport),
        unansweredQuestions: questions.map(q => ({ text: q.text, missedTag: q.missedTag, at: q.createdAt })),
    };
}

/**
 * Erases the user's personal data and removes them from entry lists.
 *
 * Kept on purpose, and reported back so the request stays transparent:
 *   - Moderation infractions, as server records. Erasing them on request would
 *     let anyone clear their own history.
 *   - Suggestions and bug reports, which are content they published to the
 *     server, the same way a message is. Staff can remove an individual post.
 *   - Ticket records. The transcripts are support history the staff rely on.
 *   - Giveaway wins and giveaways they hosted, the record of who won what.
 *   - Tags they wrote, which are saved answers that belong to the server.
 */
async function deleteUserData(guildId, userId) {
    // Read before the votes go, since afterwards nothing links the two.
    const votedOpen = await Suggestion.find({ ...votedOn(guildId, userId), status: 'pending' }, { messageId: 1 })
        .sort({ createdAt: -1 }).limit(MAX_REFRESHED_POSTS).lean();

    const [reminderRes, giveawayRes, infractionCount, suggestionCount, ticketCount, bugCount, questionRes, voteRes, winCount, hostedCount, tagCount] = await Promise.all([
        Reminder.deleteMany({ guildId, userId }),
        Giveaway.updateMany({ guildId, entries: userId }, { $pull: { entries: userId } }),
        Infraction.countDocuments({ guildId, userId }),
        Suggestion.countDocuments({ guildId, authorId: userId }),
        Ticket.countDocuments({ guildId, openerId: userId }),
        BugReport.countDocuments({ guildId, reporterId: userId }),
        Unanswered.deleteMany({ guildId, userId }),
        Suggestion.updateMany(votedOn(guildId, userId), { $pull: { upvotes: userId, downvotes: userId } }),
        Giveaway.countDocuments({ guildId, winners: userId }),
        Giveaway.countDocuments({ guildId, hostId: userId }),
        Tag.countDocuments({ guildId, authorId: userId }),
    ]);

    logger.info(
        `[PRIVACY] Erased data for ${userId} in ${guildId} (kept ${infractionCount} moderation record(s), ` +
        `${suggestionCount} suggestion(s), ${ticketCount} ticket(s), ${bugCount} bug report(s), ${winCount} giveaway win(s), ${hostedCount} hosted giveaway(s), ${tagCount} tag(s)).`,
    );

    return {
        remindersDeleted: reminderRes.deletedCount,
        questionsDeleted: questionRes.deletedCount,
        giveawaysUpdated: giveawayRes.modifiedCount,
        infractionsKept: infractionCount,
        suggestionsKept: suggestionCount,
        ticketsKept: ticketCount,
        bugReportsKept: bugCount,
        votesRemoved: voteRes.modifiedCount,
        openSuggestionMessageIds: votedOpen.map(s => s.messageId),
        winsKept: winCount,
        giveawaysHostedKept: hostedCount,
        tagsKept: tagCount,
    };
}

const CONFIRM_ID = 'forgetme:confirm';

async function handleForgetConfirm(interaction) {
    // Several deletes run before the answer, which can pass the 3 seconds
    // Discord allows, so acknowledge the click first.
    await interaction.deferUpdate();
    const result = await deleteUserData(interaction.guild.id, interaction.user.id);

    const lines = [`Reminders: **${result.remindersDeleted}** deleted`];
    if (result.questionsDeleted) lines.push(`Logged questions: **${result.questionsDeleted}** deleted`);
    if (result.giveawaysUpdated) lines.push(`Withdrawn from **${result.giveawaysUpdated}** giveaway(s)`);
    if (result.votesRemoved) lines.push(`Your vote was taken off **${result.votesRemoved}** suggestion(s)`);
    if (result.infractionsKept) lines.push(`**${result.infractionsKept}** moderation record(s) were kept as server records`);
    if (result.suggestionsKept) lines.push(`**${result.suggestionsKept}** suggestion(s) you posted were left up, ask staff to remove one`);
    if (result.bugReportsKept) lines.push(`**${result.bugReportsKept}** bug report(s) you filed were left up, ask staff to remove one`);
    if (result.ticketsKept) lines.push(`**${result.ticketsKept}** support ticket record(s) were kept as support history`);
    if (result.winsKept) lines.push(`You stay on the winner list of **${result.winsKept}** giveaway(s), as the record of who won`);
    if (result.giveawaysHostedKept) lines.push(`**${result.giveawaysHostedKept}** giveaway(s) you hosted were kept`);
    if (result.tagsKept) lines.push(`**${result.tagsKept}** tag(s) you wrote were kept as server answers`);
    const keptAnything = result.infractionsKept || result.suggestionsKept || result.bugReportsKept || result.ticketsKept
        || result.winsKept || result.giveawaysHostedKept || result.tagsKept;
    if (!keptAnything) lines.push('Nothing was kept.');

    const embed = brandedEmbed({ color: COLORS.success, footer: footerFor('Privacy') })
        .setTitle('Your data was erased')
        .setDescription(lines.map(l => `• ${l}`).join('\n'));

    // Disable the button on the original ephemeral message.
    await interaction.editReply({ embeds: [embed], components: [] });

    // The posts still show the old counts until they are redrawn.
    await refreshSuggestionPosts(interaction.client, result.openSuggestionMessageIds);
}

module.exports = { exportUserData, deleteUserData, handleForgetConfirm, CONFIRM_ID };
