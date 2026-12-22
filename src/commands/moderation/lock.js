/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags, InteractionContextType } = require('discord.js');
const { lockChannel } = require('../../utils/channelLock');
const { logModAction } = require('../../utils/moderationManager');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('lock')
        .setDescription('Lock a channel so members can\'t send messages')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .setContexts(InteractionContextType.Guild)
        .addChannelOption(o => o.setName('channel').setDescription('Channel (defaults to here)').addChannelTypes(ChannelType.GuildText).setRequired(false))
        .addStringOption(o => o.setName('reason').setDescription('Shown to members in the channel').setMaxLength(300).setRequired(false)),

    async execute(interaction) {
        const channel = interaction.options.getChannel('channel') || interaction.channel;
        // A thread has no permissions of its own, it follows its channel.
        if (channel.isThread?.()) {
            return interaction.reply({ content: `Threads can't be locked on their own. Use \`/lock\` on <#${channel.parentId}> instead.`, flags: MessageFlags.Ephemeral });
        }
        const reason = interaction.options.getString('reason');
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        let result;
        try {
            result = await lockChannel(channel, `Locked by ${interaction.user.tag}${reason ? `: ${reason}` : ''}`);
        } catch (err) {
            return interaction.editReply(`Failed to lock: ${err.message}`);
        }
        if (result === 'already') return interaction.editReply(`${channel} is already locked. Use \`/unlock\` first.`);

        // Members otherwise just find they cannot type, with no idea why.
        await channel.send({
            content: `🔒 This channel is locked by staff${reason ? `: ${reason}` : '.'}`,
            allowedMentions: { parse: [] },
        }).catch(() => {});
        await logModAction({
            guild: interaction.guild, moderator: interaction.user, title: 'Channel locked',
            fields: [
                { name: 'Channel', value: `<#${channel.id}>`, inline: true },
                { name: 'Reason', value: reason || 'None', inline: true },
            ],
        });
        return interaction.editReply(`🔒 Locked ${channel}, members can no longer send messages or post in its threads. Staff roles that have their own Send Messages allow here keep it.`);
    },
};
