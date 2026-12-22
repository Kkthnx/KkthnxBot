/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');
const { tryRecordInfraction, auditReason, RECORD_FAILED_NOTE } = require('../../utils/moderationManager');
const { clearTempBan } = require('../../utils/tempBanManager');
const { isSnowflake } = require('../../utils/snowflake');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('unban')
        .setDescription('Lift a ban early')
        .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
        .setContexts(InteractionContextType.Guild)
        .addStringOption(o => o.setName('user_id').setDescription('ID of the banned user').setRequired(true))
        .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(500)),

    async execute(interaction) {
        const userId = interaction.options.getString('user_id').trim();
        const reason = interaction.options.getString('reason') || 'No reason provided';

        if (!isSnowflake(userId)) {
            return interaction.reply({ content: 'That is not a valid user ID. Right click the user in the ban list and copy their ID.', flags: MessageFlags.Ephemeral });
        }

        // The ban lookup, the unban, the timer and the history write are each a
        // round trip. Answering after all of them could miss the 3 second reply
        // window, and the moderator saw "This interaction failed" for an unban
        // that had gone through.
        await interaction.deferReply();

        // Confirm they are actually banned so we can give a clear answer instead
        // of a raw API error.
        const ban = await interaction.guild.bans.fetch(userId).catch(() => null);
        if (!ban) {
            return interaction.editReply({ content: 'That user is not banned here.' });
        }

        try {
            await interaction.guild.members.unban(userId, auditReason(interaction.user.tag, reason));
        } catch (err) {
            return interaction.editReply({ content: `Failed to unban that user: ${err.message}` });
        }

        // Drop any pending temp-ban so the scheduler does not try to lift a ban
        // that is already gone.
        await clearTempBan(interaction.guild.id, userId);

        const recorded = await tryRecordInfraction({
            guild: interaction.guild,
            targetUser: ban.user,
            moderator: interaction.user,
            type: 'unban',
            reason,
        });

        return interaction.editReply({ content: `♻️ Unbanned **${ban.user.tag}**, ${recorded ? reason : RECORD_FAILED_NOTE}` });
    },
};
