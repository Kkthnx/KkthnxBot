/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags, InteractionContextType } = require('discord.js');
const { unlockChannel } = require('../../utils/channelLock');
const { logModAction } = require('../../utils/moderationManager');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('unlock')
        .setDescription('Unlock a channel locked with /lock')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .setContexts(InteractionContextType.Guild)
        .addChannelOption(o => o.setName('channel').setDescription('Channel (defaults to here)').addChannelTypes(ChannelType.GuildText).setRequired(false)),

    async execute(interaction) {
        const channel = interaction.options.getChannel('channel') || interaction.channel;
        // A thread has no permissions of its own, it follows its channel.
        if (channel.isThread?.()) {
            return interaction.reply({ content: `Threads can't be unlocked on their own. Use \`/unlock\` on <#${channel.parentId}> instead.`, flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        let result;
        try {
            result = await unlockChannel(channel, `Unlocked by ${interaction.user.tag}`);
        } catch (err) {
            return interaction.editReply(`Failed to unlock: ${err.message}`);
        }
        if (result === 'not-locked') {
            return interaction.editReply(`${channel} was not locked with \`/lock\`, so I won't guess its old permissions. Change them in the channel settings.`);
        }

        await channel.send({ content: '🔓 This channel is unlocked.', allowedMentions: { parse: [] } }).catch(() => {});
        await logModAction({
            guild: interaction.guild, moderator: interaction.user, title: 'Channel unlocked',
            fields: [{ name: 'Channel', value: `<#${channel.id}>`, inline: true }],
        });
        return interaction.editReply(`🔓 Unlocked ${channel}. Its permissions are back to what they were before the lock.`);
    },
};
