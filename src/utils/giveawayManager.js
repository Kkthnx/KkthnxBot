/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const Giveaway = require('../database/GiveawaySchema');
const { startPolling } = require('./scheduler');
const { brandedEmbed, COLORS, footerFor } = require('./brand');
const { shuffle } = require('./random');
const logger = require('./logger');
const config = require('../../config.json');

const ENTER_ID = 'giveaway:enter';

// How long after ending a missed announcement is still worth sending.
const ANNOUNCE_RETRY_MS = 24 * 60 * 60 * 1000;
// Unknown Channel, Missing Access, Missing Permissions: sending again will not help.
const UNSENDABLE_CODES = new Set([10003, 50001, 50013]);
// Giveaways announced since the bot started. The timer may have read one as
// unannounced just before /giveaway end finished with it, and the record of an
// announcement can fail to save, so this is what stops a second ping. It costs
// one short id per giveaway.
const announcedIds = new Set();
// Announcements being sent right now, for the same reason.
const announcing = new Set();

/**
 * Pick up to `count` unique random winners from a pool of user IDs.
 * Pure + deterministic-friendly (inject rng for tests).
 */
function pickWinners(entries, count, rng = Math.random) {
    // Dedupe first: a double entry must not double the odds.
    const pool = shuffle([...new Set(entries)], rng);
    return pool.slice(0, Math.max(0, count));
}

// Discord answers these when the person has left the server or the account
// is gone. Any other fetch error says nothing about the entrant.
const GONE_CODES = new Set([10007, 10013]);

/**
 * Whether the entrant is still in the server. Only a definite "not a member"
 * rules someone out. A network blip or rate limit keeps them in the draw,
 * since dropping a real entrant is worse than a rare stale win.
 */
async function isStillMember(guild, userId) {
    if (guild.members.cache.has(userId)) return true;
    try {
        await guild.members.fetch(userId);
        return true;
    } catch (err) {
        if (GONE_CODES.has(err.code)) return false;
        logger.warn(`[GIVEAWAY] Could not check ${userId} in ${guild.id}, keeping them in the draw: ${err.message}`);
        return true;
    }
}

/**
 * Draws up to `count` winners who are still in the server. Walks a shuffled
 * pool and checks one entrant at a time, so a big giveaway costs a lookup per
 * candidate rather than one per entry. Without a guild it draws as before.
 */
async function drawPresentWinners(guild, entries, count, rng = Math.random) {
    if (!guild) return pickWinners(entries, count, rng);
    const pool = shuffle([...new Set(entries)], rng);

    const winners = [];
    for (const id of pool) {
        if (winners.length >= count) break;
        if (await isStillMember(guild, id)) winners.push(id);
    }
    return winners;
}

/**
 * Winners for a reroll. A reroll usually means a winner did not claim, so the
 * previous winners are left out while anyone else who is still here entered.
 * Only when nobody else is left does it draw from everyone again.
 */
async function drawRerollWinners(guild, entries, previousWinners, count, rng = Math.random) {
    const previous = new Set(previousWinners || []);
    const others = [...new Set(entries)].filter(id => !previous.has(id));
    const fresh = await drawPresentWinners(guild, others, count, rng);
    return fresh.length ? fresh : drawPresentWinners(guild, entries, count, rng);
}

function buildGiveawayEmbed(g) {
    const unix = Math.floor(new Date(g.endsAt).getTime() / 1000);
    if (g.cancelled) {
        return brandedEmbed({ color: COLORS.danger, footer: footerFor('Giveaway cancelled') })
            .setTitle(`🎉 ${g.prize}`)
            .setDescription('Staff cancelled this giveaway. No winners were drawn.');
    }
    if (g.ended) {
        const winners = g.winners.length ? g.winners.map(id => `<@${id}>`).join(', ') : 'No valid entries 😢';
        return brandedEmbed({ color: COLORS.neutral, footer: footerFor('Giveaway ended') })
            .setTitle(`🎉 ${g.prize}`)
            .setDescription(`**Winner${g.winners.length === 1 ? '' : 's'}:** ${winners}\n\nEnded <t:${unix}:R>, ${g.entries.length} entr${g.entries.length === 1 ? 'y' : 'ies'}`);
    }
    return brandedEmbed({ color: COLORS.hype, footer: footerFor('Giveaway') })
        .setTitle(`🎉 ${g.prize}`)
        .setDescription(
            `Click **Enter** below to join!\n\n` +
            `🏆 **Winners:** ${g.winnerCount}\n` +
            `⏰ **Ends:** <t:${unix}:F> (<t:${unix}:R>)\n` +
            `👑 **Host:** <@${g.hostId}>\n` +
            `🎟️ **Entries:** ${g.entries.length}`
        );
}

function buildGiveawayButton(disabled = false, entries = 0, closedLabel = 'Giveaway ended') {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(ENTER_ID)
            .setLabel(disabled ? closedLabel : `Enter${entries ? ` (${entries})` : ''}`)
            .setEmoji('🎉')
            .setStyle(ButtonStyle.Success)
            .setDisabled(disabled),
    );
}

// ── Enter/leave button ────────────────────────────────────────────────────────
async function handleGiveawayEntry(interaction) {
    const userId = interaction.user.id;
    // The draw runs a little after the deadline. Without this check, someone
    // entering in between was told good luck and then left out of it.
    const now = new Date();

    // Atomic join: only if live and not already entered.
    const joined = await Giveaway.findOneAndUpdate(
        { messageId: interaction.message.id, ended: false, endsAt: { $gt: now }, entries: { $ne: userId } },
        { $addToSet: { entries: userId } },
        { returnDocument: 'after' },
    );

    if (joined) {
        await interaction.update({ embeds: [buildGiveawayEmbed(joined)], components: [buildGiveawayButton(false, joined.entries.length)] });
        return interaction.followUp({ content: '🎉 You\'re entered, good luck!', flags: MessageFlags.Ephemeral });
    }

    // Not joined: either it ended, or they're already in (so this toggles them out).
    const left = await Giveaway.findOneAndUpdate(
        { messageId: interaction.message.id, ended: false, endsAt: { $gt: now }, entries: userId },
        { $pull: { entries: userId } },
        { returnDocument: 'after' },
    );

    if (left) {
        await interaction.update({ embeds: [buildGiveawayEmbed(left)], components: [buildGiveawayButton(false, left.entries.length)] });
        return interaction.followUp({ content: 'You left the giveaway.', flags: MessageFlags.Ephemeral });
    }

    return interaction.reply({ content: 'This giveaway has ended.', flags: MessageFlags.Ephemeral });
}

// ── Ending + rerolling ────────────────────────────────────────────────────────
/**
 * Draws and announces one giveaway. Whoever saves the draw first owns it, so
 * the timer and /giveaway end can both be here without drawing twice.
 * @returns {Promise<{ giveaway: object, announced: string }|null>} null when it was already ended or cancelled
 */
async function endGiveaway(client, g) {
    // People who left the server since entering can't be drawn.
    const winners = await drawPresentWinners(client.guilds.cache.get(g.guildId), g.entries, g.winnerCount);
    // announcedAt is written as null on purpose, see findUnannounced.
    const ended = await Giveaway.findOneAndUpdate(
        { _id: g._id, ended: false },
        { $set: { ended: true, winners, announcedAt: null } },
        { returnDocument: 'after' },
    );
    if (!ended) return null;
    logger.info(`[GIVEAWAY] Ended "${ended.prize}", ${winners.length} winner(s) from ${ended.entries.length} entries.`);
    return { giveaway: ended, announced: await announceWinners(client, ended) };
}

/**
 * Pings the winners and records that it happened. The draw is saved first, so
 * when the bot stops or Discord fails in between, the next tick announces the
 * same winners instead of nobody hearing about it.
 * @returns {Promise<'sent'|'retry'|'failed'>} failed means it can never be sent
 */
async function announceWinners(client, g) {
    const id = String(g._id);
    if (announcing.has(id)) return 'retry';
    announcing.add(id);
    try {
        let result = 'sent';
        if (!announcedIds.has(id)) {
            // During an outage the channel list is empty. Wait for it to come back.
            if (client.guilds.cache.get(g.guildId)?.available === false) return 'retry';
            const channel = client.channels.cache.get(g.channelId);
            result = channel ? await sendAnnouncement(channel, g) : 'failed';
            if (result === 'retry') return result;
            announcedIds.add(id);
        }
        await Giveaway.updateOne({ _id: g._id }, { $set: { announcedAt: new Date() } })
            .catch(err => logger.warn(`[GIVEAWAY] Could not record the announcement of "${g.prize}", trying again: ${err.message}`));
        return result;
    } finally {
        announcing.delete(id);
    }
}

/** @returns {Promise<'sent'|'retry'|'failed'>} */
async function sendAnnouncement(channel, g) {
    channel.messages.fetch(g.messageId)
        .then(msg => msg.edit({ embeds: [buildGiveawayEmbed(g)], components: [buildGiveawayButton(true)] }))
        .catch(() => {});

    const link = `https://discord.com/channels/${g.guildId}/${g.channelId}/${g.messageId}`;
    try {
        await channel.send(g.winners.length
            ? {
                content: `🎉 Congratulations ${g.winners.map(id => `<@${id}>`).join(', ')}, you won **${g.prize}**! [giveaway](${link})`,
                allowedMentions: { users: g.winners },
                // Discord drops a repeat, for a send that failed only on the way back.
                nonce: g.messageId, enforceNonce: true,
            }
            : { content: `The giveaway for **${g.prize}** ended with no valid entries.`, allowedMentions: { parse: [] } });
        return 'sent';
    } catch (err) {
        const giveUp = UNSENDABLE_CODES.has(err.code);
        logger.warn(`[GIVEAWAY] Could not announce "${g.prize}" in ${g.channelId}, ${giveUp ? 'giving up' : 'trying again'}: ${err.message}`);
        return giveUp ? 'failed' : 'retry';
    }
}

/**
 * Ends a running giveaway now. Moving the deadline first closes entries, so
 * nobody can join while the draw is reading them, and leaves the timer to
 * finish the job if the bot stops in between.
 * @returns {Promise<{ giveaway: object, announced: string }|null>} null when it is not running
 */
async function endGiveawayNow(client, guildId, messageId) {
    const g = await Giveaway.findOneAndUpdate(
        { guildId, messageId, ended: false },
        { $set: { endsAt: new Date() } },
        { returnDocument: 'after' },
    );
    return g ? endGiveaway(client, g) : null;
}

/**
 * Cancels a running giveaway. It is saved as already announced, so no later
 * tick can ping anyone about it.
 * @returns {Promise<{ giveaway: object, postUpdated: boolean }|null>} null when it is not running
 */
async function cancelGiveaway(client, guildId, messageId) {
    const giveaway = await Giveaway.findOneAndUpdate(
        { guildId, messageId, ended: false },
        { $set: { ended: true, cancelled: true, winners: [], announcedAt: new Date() } },
        { returnDocument: 'after' },
    );
    if (!giveaway) return null;
    logger.info(`[GIVEAWAY] Cancelled "${giveaway.prize}" with ${giveaway.entries.length} entries.`);

    let postUpdated = false;
    try {
        const message = await client.channels.cache.get(giveaway.channelId)?.messages.fetch(giveaway.messageId);
        if (message) {
            await message.edit({ embeds: [buildGiveawayEmbed(giveaway)], components: [buildGiveawayButton(true, 0, 'Giveaway cancelled')] });
            postUpdated = true;
        }
    } catch (err) {
        logger.warn(`[GIVEAWAY] Could not update the post of cancelled "${giveaway.prize}": ${err.message}`);
    }
    return { giveaway, postUpdated };
}

/**
 * Ended giveaways whose winners still have to be pinged. $type null matches only
 * a null that was written, while a plain null would also match every giveaway
 * from before the field existed and ping those winners again.
 */
function findUnannounced(guildIds) {
    return Giveaway.find({
        guildId: { $in: guildIds }, ended: true, announcedAt: { $type: 'null' },
        updatedAt: { $gte: new Date(Date.now() - ANNOUNCE_RETRY_MS) },
    });
}

async function processEndedGiveaways(client) {
    // Only this shard's guilds, so multiple shards never draw the same giveaway.
    const guildIds = [...client.guilds.cache.keys()];
    if (!guildIds.length) return;

    let due;
    let unannounced;
    try {
        // Read before drawing, so one that fails now waits for the next tick.
        unannounced = await findUnannounced(guildIds);
        due = await Giveaway.find({ guildId: { $in: guildIds }, ended: false, endsAt: { $lte: new Date() } });
    } catch (err) {
        return logger.error('[GIVEAWAY] Failed to query due giveaways:', err);
    }
    for (const g of unannounced) await announceWinners(client, g).catch(err => logger.error('[GIVEAWAY] Announce failed:', err));
    for (const g of due) await endGiveaway(client, g).catch(err => logger.error('[GIVEAWAY] End failed:', err));
}

function startGiveawayScheduler(client) {
    startPolling({
        name: 'GIVEAWAY',
        task: () => processEndedGiveaways(client),
        intervalMs: (config.tuning && config.tuning.giveawayCheckMs) || 30 * 1000,
    });
}

module.exports = {
    ENTER_ID,
    pickWinners,
    isStillMember,
    drawPresentWinners,
    drawRerollWinners,
    buildGiveawayEmbed,
    buildGiveawayButton,
    handleGiveawayEntry,
    endGiveaway,
    endGiveawayNow,
    cancelGiveaway,
    processEndedGiveaways,
    startGiveawayScheduler,
};
