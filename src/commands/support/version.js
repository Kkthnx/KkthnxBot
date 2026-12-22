/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, InteractionContextType } = require('discord.js');
const { allSupportSettings, PRODUCTS } = require('../../utils/features');
const { getLatestRelease } = require('../../utils/githubReleases');
const { buildReleaseEmbed, buildFallbackEmbed } = require('../../utils/supportReplies');
const logger = require('../../utils/logger');

/** Shared by /version, /download and /changelog. Discord shows it as a pick list. */
function gameOption(o) {
    return o.setName('game')
        .setDescription('Which game you play (default: show both)')
        .addChoices(...Object.entries(PRODUCTS).map(([value, p]) => ({ name: p.label, value })));
}

async function latestEmbed(settings) {
    try {
        const release = await getLatestRelease(settings.repo);
        return release ? buildReleaseEmbed(release, settings) : buildFallbackEmbed(settings);
    } catch (err) {
        logger.warn(`[SUPPORT] Latest ${settings.productName} release lookup failed: ${err.message}`);
        return buildFallbackEmbed(settings);
    }
}

/** Shared by /version and /download, which answer the same question. */
async function replyWithLatest(interaction) {
    await interaction.deferReply();
    const wanted = allSupportSettings(process.env, interaction.options.getString('game'));
    return interaction.editReply({ embeds: await Promise.all(wanted.map(latestEmbed)) });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('version')
        .setDescription('Show the current KkthnxUI release and where to get it')
        .setContexts(InteractionContextType.Guild)
        .addStringOption(gameOption),
    execute: replyWithLatest,
    replyWithLatest,
    gameOption,
};
