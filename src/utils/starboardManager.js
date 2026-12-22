/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { EmbedBuilder, ChannelType, PermissionFlagsBits } = require('discord.js');
const Starboard = require('../database/StarboardSchema');
const { getGuildConfig } = require('./guildConfigCache');
const { parseEmojiInput } = require('./reactionRoleManager');
const { COLORS, footerFor } = require('./brand');
const { isGone } = require('./discordErrors');
const logger = require('./logger');

// Resolve a possibly-partial structure, swallowing fetch errors.
async function resolvePartial(obj) {
    if (obj?.partial) {
        try { await obj.fetch(); } catch { return null; }
    }
    return obj;
}

// Some keyboards add an invisible variation selector to an emoji, and Discord
// leaves it out of the reaction.
const plain = text => String(text).replace(/\uFE0F/g, '');

/**
 * Whether a reaction uses the configured star emoji. A server emoji is stored
 * as <:name:id> and matched by id, since its name can change. A bare name still
 * matches, because settings saved before the emoji was checked may hold one.
 */
function isStarEmoji(emoji, configured) {
    const { key } = parseEmojiInput(configured);
    return emoji.id === key || plain(emoji.name) === plain(key);
}

/** The starboard post, or null when it was deleted. Other errors are thrown. */
function fetchPost(starChannel, id) {
    return starChannel.messages.fetch(id).catch((err) => {
        if (isGone(err)) return null;
        throw err;
    });
}

function buildEmbed(message) {
    const embed = new EmbedBuilder()
        .setColor(COLORS.hype)
        .setAuthor({ name: message.author.tag, iconURL: message.author.displayAvatarURL() })
        .setDescription(message.content?.slice(0, 2048) || '*[no text]*')
        .addFields({ name: '​', value: `[Jump to message](${message.url})` })
        .setFooter({ text: footerFor('Starboard') })
        .setTimestamp(message.createdTimestamp);

    const image = message.attachments.find(a => a.contentType?.startsWith('image/'));
    if (image) embed.setImage(image.url);
    return embed;
}

/**
 * Whether copying a message from `origin` into `starChannel` would show it to
 * people who could not see it where it was posted. Staff channels, tickets and
 * private threads used to land in the public highlights the moment a few staff
 * starred something there. A channel whose permissions can't be read counts as
 * private, since guessing wrong here leaks a conversation.
 */
function wouldExpose(origin, starChannel, everyone) {
    if (!origin || !starChannel) return true;
    if (origin.type === ChannelType.PrivateThread) return true;
    if (origin.nsfw && !starChannel.nsfw) return true;
    const canView = ch => Boolean(ch.permissionsFor?.(everyone)?.has(PermissionFlagsBits.ViewChannel));
    return canView(starChannel) && !canView(origin);
}

// One sync per origin message at a time. Two stars landing together both saw no
// existing entry and both posted, leaving a duplicate in the highlights channel.
const syncChains = new Map();

function serializeSync(messageId, task) {
    const previous = syncChains.get(messageId) || Promise.resolve();
    const next = previous.then(task, task);
    const tail = next.catch(() => {}).finally(() => {
        if (syncChains.get(messageId) === tail) syncChains.delete(messageId);
    });
    syncChains.set(messageId, tail);
    return next;
}

// Recomputes the starboard state for a message from the live reaction count.
// Called on both add and remove so the count can go up or down and the post is
// removed if stars fall back under the threshold.
async function syncStarboard(reaction) {
    const messageId = reaction.message?.id;
    if (!messageId) return;
    return serializeSync(messageId, () => runSyncStarboard(reaction));
}

async function runSyncStarboard(reaction) {
    // Cheap gates first, using only what the gateway payload already carries.
    // Every reaction in the server lands here, and fetching a partial costs an
    // HTTP round trip, so nothing is fetched until we know this reaction can
    // actually affect the starboard.
    const guildId = reaction.message?.guildId;
    if (!guildId) return;

    const cfg = await getGuildConfig(guildId) || {};
    const channelId = cfg.starboardChannelId;
    if (!channelId) return; // starboard disabled for this guild

    // The emoji is present on partial reactions too, so mismatches cost nothing.
    const emoji = cfg.starboardEmoji || '⭐';
    if (!isStarEmoji(reaction.emoji, emoji)) return;

    // Never star a message already sitting in the starboard channel.
    if (reaction.message.channelId === channelId) return;

    // Only now is a fetch worth paying for. When the last star was just removed
    // it reads as 0, which tears the post down below. A failed fetch leaves the
    // count unknown, and an unknown count must not take a post down.
    if (reaction.partial) {
        try {
            await reaction.fetch();
        } catch (err) {
            logger.warn(`[STARBOARD] Could not read the stars on ${reaction.message.id}: ${err.message}`);
            return;
        }
    }
    const message = await resolvePartial(reaction.message);
    if (!message || !message.guild) return;

    const starChannel = message.guild.channels.cache.get(channelId);
    if (!starChannel) return;

    // Age-restricted chat and private channels stay where they were posted. A
    // post that already went up from one is taken down on the next reaction.
    const exposed = wouldExpose(message.channel, starChannel, message.guild.roles?.everyone);

    const threshold = cfg.starboardThreshold || 3;
    const count = reaction.count || 0;
    const header = `${emoji} **${count}**, <#${message.channel.id}>`;
    const existing = await Starboard.findOne({ originMessageId: message.id });

    try {
        // Below threshold, or not allowed here: tear down any existing post so
        // it doesn't linger.
        if (count < threshold || exposed) {
            if (existing) {
                // A failure here keeps the record, so the next reaction retries
                // instead of leaving a post nothing points at.
                const stale = await fetchPost(starChannel, existing.starboardMessageId);
                if (stale) await stale.delete().catch((err) => { if (!isGone(err)) throw err; });
                await Starboard.deleteOne({ originMessageId: message.id });
            }
            return;
        }

        if (existing) {
            const starMsg = await fetchPost(starChannel, existing.starboardMessageId);
            if (starMsg) {
                await starMsg.edit({ content: header });
            } else {
                // The post was deleted out from under us, drop the stale record.
                await Starboard.deleteOne({ originMessageId: message.id });
            }
            return;
        }

        const posted = await starChannel.send({ content: header, embeds: [buildEmbed(message)] });
        await Starboard.create({
            guildId: message.guild.id,
            originMessageId: message.id,
            originChannelId: message.channel.id,
            starboardMessageId: posted.id,
        });
    } catch (err) {
        logger.error('[STARBOARD] Failed to sync entry:', err);
    }
}

/**
 * Tears down starboard posts whose ORIGINAL message was deleted. Without this a
 * message removed by a mod (or by its author) keeps a full copy of itself,
 * text and image, sitting in the highlights channel forever.
 *
 * Gated on the cached guild config, so a guild with no starboard pays nothing.
 *
 * @param {import('discord.js').Guild} guild
 * @param {string[]} messageIds ids of the deleted origin messages
 * @returns {Promise<number>} how many starboard entries were removed
 */
async function removeForDeletedOrigins(guild, messageIds) {
    if (!guild || !messageIds.length) return 0;

    const cfg = await getGuildConfig(guild.id) || {};
    if (!cfg.starboardChannelId) return 0;

    let records;
    try {
        // originMessageId is uniquely indexed, so this is a cheap indexed $in.
        // guildId is there to keep one guild from ever reaching another's rows.
        records = await Starboard.find({ guildId: guild.id, originMessageId: { $in: messageIds } }).lean();
    } catch (err) {
        logger.error('[STARBOARD] Orphan lookup failed:', err);
        return 0;
    }
    if (!records.length) return 0;

    // Drop the records even when the channel is gone, so nothing is left behind.
    const starChannel = guild.channels.cache.get(cfg.starboardChannelId);
    if (starChannel) {
        for (const rec of records) {
            await starChannel.messages.fetch(rec.starboardMessageId)
                .then(m => m.delete())
                .catch(() => { /* already gone, the record is dropped either way */ });
        }
    }

    try {
        await Starboard.deleteMany({ _id: { $in: records.map(r => r._id) } });
    } catch (err) {
        logger.error('[STARBOARD] Orphan record cleanup failed:', err);
    }

    logger.info(`[STARBOARD] Removed ${records.length} entr${records.length === 1 ? 'y' : 'ies'} for deleted message(s).`);
    return records.length;
}

module.exports = { syncStarboard, removeForDeletedOrigins, wouldExpose };
