/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');
const { snapshotPurge } = require('../../utils/moderationManager');

// A minute of margin under Discord's 14 day bulk-delete limit.
const BULK_DELETE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000 - 60 * 1000;

module.exports = {
    data: new SlashCommandBuilder()
        .setName('purge')
        .setDescription('Bulk-delete recent messages in this channel')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .setContexts(InteractionContextType.Guild)
        .addIntegerOption(o => o.setName('amount').setDescription('How many messages (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addUserOption(o => o.setName('user').setDescription('Only delete messages from this user').setRequired(false)),

    async execute(interaction) {
        const amount = interaction.options.getInteger('amount');
        const user = interaction.options.getUser('user');
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
            // Fetch first so the evidence can be snapshotted before anything is
            // deleted. bulkDelete with a bare count fetches internally and gives
            // us nothing to archive.
            // With a user filter, look through the last 100 messages for theirs.
            // Fetching only `amount` meant "/purge 10 user:X" checked just the
            // last 10 messages in the channel and usually found almost nothing.
            const fetched = await interaction.channel.messages.fetch({ limit: user ? 100 : Math.min(amount, 100) });
            const tooOld = Date.now() - BULK_DELETE_MAX_AGE_MS;
            let targets = [...fetched.values()]
                // Discord refuses to bulk-delete anything 14 days old or more, so
                // leave those out of the evidence snapshot too.
                .filter(m => m.createdTimestamp > tooOld)
                // Pinned posts are the channel's reference material (rules, FAQ
                // panels, the ticket and bug buttons). A purge is for chat.
                .filter(m => !m.pinned);
            if (user) targets = targets.filter(m => m.author.id === user.id);
            targets = targets.slice(0, amount);

            // Leave an audit trail with the message contents attached. The
            // ephemeral reply below is only seen by the mod who ran it, and
            // Discord's own audit log doesn't record who asked the bot to do this.
            await snapshotPurge({
                guild: interaction.guild,
                moderator: interaction.user,
                channel: interaction.channel,
                messages: targets,
                onlyUser: user,
            });

            const deleted = await interaction.channel.bulkDelete(targets, true);

            // Fewer than asked for means Discord skipped some: either they were
            // over 14 days old, or the user filter simply matched fewer.
            const shortfall = deleted.size < amount
                ? user
                    ? ' (That\'s all I could find from them in the last 100 messages, ignoring any over 14 days old.)'
                    : ' (Pinned messages and any older than 14 days were skipped.)'
                : '';
            return interaction.editReply(`🧹 Deleted **${deleted.size}** message(s)${user ? ` from <@${user.id}>` : ''}.${shortfall}`);
        } catch (err) {
            return interaction.editReply(`Failed to purge: ${err.message}`);
        }
    },
};
