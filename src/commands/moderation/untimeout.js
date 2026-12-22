/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');
const { blockReason, tryRecordInfraction, notifyTarget, auditReason, RECORD_FAILED_NOTE } = require('../../utils/moderationManager');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('untimeout')
        .setDescription('Lift a member\'s timeout early')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .setContexts(InteractionContextType.Guild)
        .addUserOption(o => o.setName('target').setDescription('Member to release').setRequired(true))
        .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(500)),

    async execute(interaction) {
        const targetUser = interaction.options.getUser('target');
        const member = interaction.options.getMember('target');
        const reason = interaction.options.getString('reason') || 'No reason provided';

        if (!member) return interaction.reply({ content: 'That user is not in this server.', flags: MessageFlags.Ephemeral });

        const block = blockReason(interaction, member);
        if (block) return interaction.reply({ content: block, flags: MessageFlags.Ephemeral });
        if (!member.isCommunicationDisabled()) {
            return interaction.reply({ content: 'That member is not timed out.', flags: MessageFlags.Ephemeral });
        }

        await interaction.deferReply();

        try {
            await member.timeout(null, auditReason(interaction.user.tag, reason));
        } catch (err) {
            return interaction.editReply({ content: `Failed to lift that timeout: ${err.message}` });
        }

        // Unlike a kick or ban the member is still here, so the DM can wait until
        // the timeout is really gone.
        await notifyTarget(targetUser, interaction.guild.name, 'untimeout', reason);
        const recorded = await tryRecordInfraction({ guild: interaction.guild, targetUser, moderator: interaction.user, type: 'untimeout', reason });
        return interaction.editReply({ content: `🔊 Lifted the timeout on <@${targetUser.id}>, ${recorded ? reason : RECORD_FAILED_NOTE}` });
    },
};
