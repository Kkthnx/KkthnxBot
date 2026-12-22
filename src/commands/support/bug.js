/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, InteractionContextType, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { openWizard, postPanel, checkSetup, buildOverview, canApprove, bugSettings } = require('../../utils/bugReportManager');

module.exports = {
    // One report form per member per minute keeps the forum from being flooded.
    cooldown: 60,
    data: new SlashCommandBuilder()
        .setName('bug')
        .setDescription('Report a KkthnxUI bug')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(s => s.setName('report').setDescription('Open the bug report form'))
        .addSubcommand(s => s.setName('overview').setDescription('What is open for each game and what waits for review (reviewers)'))
        .addSubcommand(s => s.setName('panel').setDescription('Pin the how-to post with the Report a bug button (Manage Server)'))
        .addSubcommand(s => s.setName('check').setDescription('Check that reports reach the forum and GitHub for each game (Manage Server)')),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        if (sub === 'report') return openWizard(interaction);

        if (sub === 'overview') {
            if (!canApprove(interaction.member, bugSettings().approverRoleIds)) {
                return interaction.reply({ content: 'Only Developers and Moderators can see the overview.', flags: MessageFlags.Ephemeral });
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            return interaction.editReply({ embeds: [await buildOverview(interaction.guild.id)] });
        }

        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({ content: 'You need the Manage Server permission to do that.', flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        if (sub === 'check') {
            const results = await checkSetup(interaction.guild);
            const lines = results.map(r => `${r.ok ? '✅' : '❌'} ${r.text}`);
            if (results.every(r => r.ok)) lines.push('-# Permission to write issues only shows when the first draft is approved.');
            return interaction.editReply({ content: lines.join('\n').slice(0, 2000), allowedMentions: { parse: [] } });
        }

        if (sub === 'panel') {
            const { thread, error } = await postPanel(interaction.guild);
            return interaction.editReply(error || `Posted and pinned: <#${thread.id}>`);
        }
    },
};
