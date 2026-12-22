/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Both addons unpack to a folder named KkthnxUI, but each belongs in its own
// game folder, and the wrong one is a common reason it never loads. Staff can
// replace any of these answers with a tag: install, install-retail or
// install-forever.

const { SlashCommandBuilder, InteractionContextType, MessageFlags } = require('discord.js');
const { useEntry, INSTALL_TAG } = require('./faq');
const { gameOption } = require('./version');
const { allSupportSettings } = require('../../utils/features');

function installSteps(settings) {
    return [
        `**Install ${settings.productName} (${settings.label})**`,
        `1. Get it from CurseForge: <${settings.curseforgeUrl}>`,
        `2. The CurseForge app puts it in place for you. By hand, close the game and unzip it so you have \`World of Warcraft\\${settings.folder}\\Interface\\AddOns\\KkthnxUI\`.`,
        '3. Start the game, check that KkthnxUI is ticked under AddOns on the character screen, log in and type `/kk` to open the options.',
    ].join('\n');
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('install')
        .setDescription('Post the KkthnxUI install steps')
        .setContexts(InteractionContextType.Guild)
        .addStringOption(gameOption),

    async execute(interaction) {
        const game = interaction.options.getString('game');
        const entry = await useEntry(interaction.guild.id, game ? `${INSTALL_TAG}-${game}` : INSTALL_TAG);
        return interaction.reply({
            content: entry?.content || allSupportSettings(process.env, game).map(installSteps).join('\n\n'),
            flags: entry ? undefined : MessageFlags.SuppressEmbeds,
            allowedMentions: { parse: [] },
        });
    },
};
