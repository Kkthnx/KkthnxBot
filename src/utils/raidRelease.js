/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const channels = require('./channels');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { heldCount, takeHeldMembers, recordHoldTimeout, holdTimeouts, forgetHoldTimeout } = require('./raidMode');
const { blockReason, logModAction, auditReason } = require('./moderationManager');
const { humanizeDuration } = require('./duration');
const { getGuildConfig } = require('./guildConfigCache');
const logger = require('./logger');

const RAID_HOLD_ID = 'raid:hold';

// How many joiners the alert names, and so the most one click can time out.
// Raid mode trips at 11 joins, so a normal alert is far below this.
const MAX_LISTED = 50;

// Used when the server has no newAccountHoldMinutes of its own.
const DEFAULT_HOLD_MINUTES = 60;

const UNKNOWN_MEMBER = 10007;

function holdButton(disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(RAID_HOLD_ID).setLabel(disabled ? 'Timed out' : 'Time these members out').setStyle(ButtonStyle.Danger).setDisabled(disabled),
    );
}

/**
 * The part of the raid alert about members who got in before raid mode tripped.
 * They already have the member role, so the hold does not cover them. Staff see
 * who they are and decide, nothing happens to them on its own.
 *
 * The list in the message is also what the button reads, so it needs no storage
 * and still works after a restart.
 */
function buildRaidAlert(memberIds) {
    // The newest joins are the likeliest raiders when there are too many to name.
    const listed = memberIds.slice(-MAX_LISTED);
    const rest = memberIds.length - listed.length;
    return {
        description: `**${memberIds.length}** member(s) joined in the seconds before raid mode came on. Check them, some may be genuine:\n`
            + listed.map(id => `<@${id}>`).join(' ')
            + (rest ? `\n_and ${rest} more not listed_` : ''),
        components: listed.length ? [holdButton()] : [],
    };
}

const inProgress = new Set(); // alert message IDs being handled

/** Times out the members a raid alert names, for a moderator who pressed its button. */
async function handleRaidHoldButton(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
        return interaction.reply({ content: 'You need the **Timeout Members** permission for that.', flags: MessageFlags.Ephemeral });
    }
    const alert = interaction.message;
    if (inProgress.has(alert.id)) {
        return interaction.reply({ content: 'Someone is already doing that.', flags: MessageFlags.Ephemeral });
    }
    inProgress.add(alert.id);
    try {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        return await holdListed(interaction, alert);
    } finally {
        inProgress.delete(alert.id);
    }
}

async function holdListed(interaction, alert) {
    const { guild } = interaction;
    const ids = [...(alert.embeds[0]?.description || '').matchAll(/<@(\d+)>/g)].map(m => m[1]).slice(0, MAX_LISTED);
    const guildConfig = await getGuildConfig(guild.id) || {};
    const durationMs = (guildConfig.newAccountHoldMinutes || DEFAULT_HOLD_MINUTES) * 60 * 1000;
    const alreadyHeld = holdTimeouts(guild.id);

    let done = 0;
    let gone = 0;
    let skipped = 0;
    let failed = 0;
    for (const id of ids) {
        try {
            const member = await guild.members.fetch(id);
            // Same checks as /timeout, and a longer timeout is left to run.
            const longer = member.communicationDisabledUntilTimestamp > Date.now() + durationMs;
            const heldAlready = alreadyHeld.has(id) && member.isCommunicationDisabled();
            if (longer || heldAlready || blockReason(interaction, member)) {
                skipped += 1;
                continue;
            }
            await member.timeout(durationMs, auditReason(interaction.user.tag, 'Joined just before raid mode came on'));
            recordHoldTimeout(guild.id, id, member.communicationDisabledUntilTimestamp ?? Date.now() + durationMs);
            done += 1;
        } catch (err) {
            if (err.code === UNKNOWN_MEMBER) {
                gone += 1;
            } else {
                failed += 1;
                logger.warn(`[RAID] Could not time out ${id} in ${guild.id}: ${err.message}`);
            }
        }
    }

    // With failures the button stays, so it can be pressed again.
    if (!failed) await alert.edit({ components: [holdButton(true)] }).catch(() => {});

    // One summary and no infractions: this is a hold while staff look, and some
    // of these members did nothing wrong.
    await logModAction({
        guild,
        moderator: interaction.user,
        title: 'Raid joiners timed out',
        fields: [
            { name: 'Timed out', value: `${done} for ${humanizeDuration(durationMs)}`, inline: true },
            { name: 'Already left', value: `${gone}`, inline: true },
            { name: 'Skipped', value: `${skipped}`, inline: true },
            { name: 'Failed', value: `${failed}`, inline: true },
        ],
    });
    return interaction.editReply({
        content: `Timed out **${done}** member(s) for ${humanizeDuration(durationMs)}. ${gone} already left or were banned, ${skipped} skipped (staff, or already timed out), ${failed} failed.`
            + '\nBan the raiders with `/massban`, then `/raidmode release` lifts this for everyone else.',
    });
}

/**
 * Lifts the timeouts the raid alert button gave. A timeout that now ends later
 * than ours was set by a moderator since, so it stays.
 * @returns {Promise<number>} how many were lifted
 */
async function liftHoldTimeouts(guild) {
    let lifted = 0;
    for (const [id, until] of holdTimeouts(guild.id)) {
        let member = null;
        try {
            member = await guild.members.fetch(id);
        } catch (err) {
            // Only a member who really left is forgotten, a failed lookup is not.
            if (err.code !== UNKNOWN_MEMBER) continue;
        }
        if (member?.isCommunicationDisabled() && member.communicationDisabledUntilTimestamp <= until) {
            try {
                await member.timeout(null, 'Released from raid mode hold');
                lifted += 1;
            } catch (err) {
                // Still remembered, so the next release tries again.
                logger.warn(`[RAID] Could not lift the hold timeout of ${id} in ${guild.id}: ${err.message}`);
                continue;
            }
        }
        forgetHoldTimeout(guild.id, id);
    }
    return lifted;
}

/**
 * Gives the auto-role to every member held during raid mode who is still in the
 * server. Banned or departed raiders fail the member lookup and are skipped, so
 * running /massban first and releasing second leaves only the genuine joiners.
 *
 * Nothing is forgotten unless the role exists, so a missing auto-role config
 * doesn't throw away the list.
 *
 * With the verification gate on, nobody gets a role here. Releasing only clears
 * the hold, and the genuine joiners still have to pass the gate themselves.
 *
 * @param {import('discord.js').Guild} guild
 * @returns {Promise<{ released: number, gone: number, failed: number, noRole: boolean, waiting: number, lifted: number }>}
 */
async function releaseHeldMembers(guild) {
    const guildConfig = await getGuildConfig(guild.id) || {};
    // First and on its own: a missing member role must not leave genuine
    // joiners timed out.
    const lifted = await liftHoldTimeouts(guild);
    if (guildConfig.verifyRoleId) {
        const ids = takeHeldMembers(guild.id);
        let present = 0;
        for (const id of ids) {
            if (await guild.members.fetch(id).catch(() => null)) present += 1;
        }
        return { released: present, gone: ids.length - present, failed: 0, noRole: false, waiting: 0, lifted };
    }

    const role = channels.roles.member && guild.roles.cache.get(channels.roles.member);
    if (!role) return { released: 0, gone: 0, failed: 0, noRole: true, waiting: heldCount(guild.id), lifted };

    const ids = takeHeldMembers(guild.id);
    let released = 0;
    let gone = 0;
    let failed = 0;

    for (const id of ids) {
        const member = await guild.members.fetch(id).catch(() => null);
        if (!member) {
            gone += 1;
            continue;
        }
        try {
            await member.roles.add(role, 'Released from raid mode hold');
            released += 1;
        } catch (err) {
            failed += 1;
            logger.warn(`[RAID] Could not release ${id} in ${guild.id}: ${err.message}`);
        }
    }

    return { released, gone, failed, noRole: false, waiting: 0, lifted };
}

module.exports = { RAID_HOLD_ID, MAX_LISTED, buildRaidAlert, handleRaidHoldButton, releaseHeldMembers };
