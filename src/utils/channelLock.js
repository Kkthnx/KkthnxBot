/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// /lock and /unlock. Unlock used to set Send Messages back to neutral, which
// opened channels that deny posting on purpose (rules, announcements) to
// everyone. Lock now saves what @everyone had and unlock restores exactly that.

const { OverwriteType, PermissionFlagsBits } = require('discord.js');
const GuildConfig = require('../database/GuildConfigSchema');
const { invalidateGuildConfig } = require('./guildConfigCache');
const logger = require('./logger');

// Threads count too, or members keep talking in them while the channel is shut.
const MONGO_DUPLICATE_KEY = 11000;
const LOCK_PERMS = ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads'];

/** What a role has for each lock permission: true allow, false deny, null neutral. */
function overwriteState(channel, roleId) {
    const ow = channel.permissionOverwrites.cache.get(roleId);
    const state = {};
    for (const perm of LOCK_PERMS) {
        if (ow?.allow.has(perm)) state[perm] = true;
        else if (ow?.deny.has(perm)) state[perm] = false;
        else state[perm] = null;
    }
    return state;
}

/**
 * Roles whose own allow would outrank the @everyone deny. A channel opened to a
 * member or verify role stayed open to everyone holding it while /lock said it
 * was locked. Roles that can manage messages, server-wide or in this channel,
 * keep their allow so staff can still talk.
 */
function rolesToSilence(channel) {
    const { everyone, cache } = channel.guild.roles;
    const found = [];
    for (const [id, ow] of channel.permissionOverwrites.cache) {
        if (id === everyone.id || ow.type !== OverwriteType.Role) continue;
        if (!LOCK_PERMS.some(perm => ow.allow.has(perm))) continue;
        const role = cache.get(id);
        if (!role || role.permissions.has(PermissionFlagsBits.ManageMessages) || ow.allow.has(PermissionFlagsBits.ManageMessages)) continue;
        found.push({ roleId: id, ...overwriteState(channel, id) });
    }
    return found;
}

const pickPerms = state => Object.fromEntries(LOCK_PERMS.map(perm => [perm, state?.[perm] ?? null]));

/** Puts saved role overwrites back, skipping roles deleted since the lock. */
async function restoreRoles(channel, roles, reason) {
    for (const saved of roles) {
        if (!channel.guild.roles.cache.has(saved.roleId)) continue;
        await channel.permissionOverwrites.edit(saved.roleId, pickPerms(saved), { reason });
    }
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
 * Locks the channel for @everyone and for the roles that would bypass it.
 * @returns {Promise<'locked'|'already'>}
 */
async function lockChannel(channel, reason) {
    const guild = channel.guild;
    const previous = overwriteState(channel, guild.roles.everyone.id);
    const roles = rolesToSilence(channel);

    // Claim the record first, so a second /lock cannot save the locked state as
    // the "previous" one and make the next unlock a no-op. When the channel is
    // already recorded the filter misses, the upsert collides with the existing
    // guild document, and the duplicate-key error means "already locked".
    try {
        await GuildConfig.updateOne(
            { guildId: guild.id, 'lockedChannels.channelId': { $ne: channel.id } },
            { $push: { lockedChannels: { channelId: channel.id, previous, roles } } },
            { upsert: true },
        );
    } catch (err) {
        if (err.code === MONGO_DUPLICATE_KEY) return 'already';
        throw err;
    }
    invalidateGuildConfig(guild.id);

    let everyoneDenied = false;
    const silenced = [];
    try {
        await keepBotTalking(channel, reason);
        await channel.permissionOverwrites.edit(guild.roles.everyone, lockedValues(), { reason });
        everyoneDenied = true;
        for (const saved of roles) {
            // Only the allows are cleared, to neutral, so the @everyone deny applies.
            const cleared = Object.fromEntries(LOCK_PERMS.filter(perm => saved[perm] === true).map(perm => [perm, null]));
            await channel.permissionOverwrites.edit(saved.roleId, cleared, { reason });
            silenced.push(saved);
        }
    } catch (err) {
        // Undo what went through, then forget the lock. If the undo fails too the
        // record stays, since it is the only copy of the old permissions and
        // /unlock can still restore from it.
        try {
            await restoreRoles(channel, silenced, reason);
            if (everyoneDenied) await channel.permissionOverwrites.edit(guild.roles.everyone, pickPerms(previous), { reason });
        } catch (undoErr) {
            logger.error(`[LOCK] Could not undo a failed lock of ${channel.id}, /unlock can restore it:`, undoErr);
            throw err;
        }
        await GuildConfig.updateOne({ guildId: guild.id }, { $pull: { lockedChannels: { channelId: channel.id } } }).catch(() => {});
        invalidateGuildConfig(guild.id);
        throw err;
    }
    return 'locked';
}

/**
 * Restores what @everyone and the cleared roles had before /lock.
 * @returns {Promise<'unlocked'|'not-locked'>}
 */
async function unlockChannel(channel, reason) {
    const guild = channel.guild;
    const cfg = await GuildConfig.findOne({ guildId: guild.id, 'lockedChannels.channelId': channel.id }, { lockedChannels: 1 }).lean();
    const record = cfg?.lockedChannels?.find(l => l.channelId === channel.id);
    if (!record) return 'not-locked';

    // Roles first: if one fails the channel is still shut and the record is
    // still there, so running /unlock again picks up where it stopped.
    await restoreRoles(channel, record.roles ?? [], reason);
    await channel.permissionOverwrites.edit(guild.roles.everyone, pickPerms(record.previous), { reason });

    await GuildConfig.updateOne({ guildId: guild.id }, { $pull: { lockedChannels: { channelId: channel.id } } });
    invalidateGuildConfig(guild.id);
    return 'unlocked';
}

module.exports = { LOCK_PERMS, overwriteState, lockChannel, unlockChannel };
