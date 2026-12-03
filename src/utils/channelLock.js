/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// /lock and /unlock. Unlock used to set Send Messages back to neutral, which
// opened channels that deny posting on purpose (rules, announcements) to
// everyone. Lock now saves what @everyone had and unlock restores exactly that.

const GuildConfig = require('../database/GuildConfigSchema');
const { invalidateGuildConfig } = require('./guildConfigCache');

// Threads count too, or members keep talking in them while the channel is shut.
const MONGO_DUPLICATE_KEY = 11000;
const LOCK_PERMS = ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads'];

/** What @everyone has for each lock permission: true allow, false deny, null neutral. */
function everyoneState(channel, everyoneId) {
    const ow = channel.permissionOverwrites.cache.get(everyoneId);
    const state = {};
    for (const perm of LOCK_PERMS) {
        if (ow?.allow.has(perm)) state[perm] = true;
        else if (ow?.deny.has(perm)) state[perm] = false;
        else state[perm] = null;
    }
    return state;
}

const lockedValues = () => Object.fromEntries(LOCK_PERMS.map(p => [p, false]));

/**
 * A deny on @everyone applies to the bot's own role too. Without Administrator
 * that left the bot unable to post the lock notice, or anything else, in a
 * locked channel. An allow for the bot itself outranks the @everyone deny, and
 * it is left in place on unlock because it only ever affects the bot.
 */
async function keepBotTalking(channel, reason) {
    const me = channel.guild.members?.me;
    if (!me || me.permissions?.has?.('Administrator')) return;
    await channel.permissionOverwrites.edit(me.id, { SendMessages: true, SendMessagesInThreads: true }, { reason });
}

/**
 * Locks the channel for @everyone.
 * @returns {Promise<'locked'|'already'>}
 */
async function lockChannel(channel, reason) {
    const guild = channel.guild;
    const previous = everyoneState(channel, guild.roles.everyone.id);

    // Claim the record first, so a second /lock cannot save the locked state as
    // the "previous" one and make the next unlock a no-op. When the channel is
    // already recorded the filter misses, the upsert collides with the existing
    // guild document, and the duplicate-key error means "already locked".
    try {
        await GuildConfig.updateOne(
            { guildId: guild.id, 'lockedChannels.channelId': { $ne: channel.id } },
            { $push: { lockedChannels: { channelId: channel.id, previous } } },
            { upsert: true },
        );
    } catch (err) {
        if (err.code === MONGO_DUPLICATE_KEY) return 'already';
        throw err;
    }
    invalidateGuildConfig(guild.id);

    try {
        await keepBotTalking(channel, reason);
        await channel.permissionOverwrites.edit(guild.roles.everyone, lockedValues(), { reason });
    } catch (err) {
        await GuildConfig.updateOne({ guildId: guild.id }, { $pull: { lockedChannels: { channelId: channel.id } } }).catch(() => {});
        invalidateGuildConfig(guild.id);
        throw err;
    }
    return 'locked';
}

/**
 * Restores what @everyone had before /lock.
 * @returns {Promise<'unlocked'|'not-locked'>}
 */
async function unlockChannel(channel, reason) {
    const guild = channel.guild;
    const cfg = await GuildConfig.findOne({ guildId: guild.id, 'lockedChannels.channelId': channel.id }, { lockedChannels: 1 }).lean();
    const record = cfg?.lockedChannels?.find(l => l.channelId === channel.id);
    if (!record) return 'not-locked';

    const restore = {};
    for (const perm of LOCK_PERMS) restore[perm] = record.previous?.[perm] ?? null;
    await channel.permissionOverwrites.edit(guild.roles.everyone, restore, { reason });

    await GuildConfig.updateOne({ guildId: guild.id }, { $pull: { lockedChannels: { channelId: channel.id } } });
    invalidateGuildConfig(guild.id);
    return 'unlocked';
}

module.exports = { LOCK_PERMS, everyoneState, lockChannel, unlockChannel };
