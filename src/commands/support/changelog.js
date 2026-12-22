/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, InteractionContextType } = require('discord.js');
const { allSupportSettings } = require('../../utils/features');
const { getRecentReleases } = require('../../utils/githubReleases');
const { buildChangelogEmbed, buildFallbackEmbed } = require('../../utils/supportReplies');
const { gameOption } = require('./version');
const logger = require('../../utils/logger');

// Under the 6000 characters all embeds share, with room for titles and links.
const NOTES_TOTAL = 5000;

async function changelogEmbed(settings, count, budget) {
    try {
        const releases = await getRecentReleases(settings.repo, count);
        return releases.length ? buildChangelogEmbed(releases, settings, budget) : buildFallbackEmbed(settings);
    } catch (err) {
        logger.warn(`[SUPPORT] ${settings.productName} changelog lookup failed: ${err.message}`);
        return buildFallbackEmbed(settings);
    }
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('changelog')
        .setDescription('Show release notes for recent KkthnxUI versions')
        .setContexts(InteractionContextType.Guild)
        .addStringOption(gameOption)
        .addIntegerOption(o => o.setName('count')
            .setDescription('How many recent releases to show (default 1)')
            .setMinValue(1)
            .setMaxValue(3)),

    async execute(interaction) {
        const count = interaction.options.getInteger('count') || 1;
        await interaction.deferReply();
        const wanted = allSupportSettings(process.env, interaction.options.getString('game'));
        const budget = Math.floor(NOTES_TOTAL / wanted.length);
        return interaction.editReply({ embeds: await Promise.all(wanted.map(s => changelogEmbed(s, count, budget))) });
    },
};
