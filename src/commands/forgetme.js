/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, AttachmentBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, InteractionContextType } = require('discord.js');
const { exportUserData, CONFIRM_ID } = require('../utils/privacyManager');
const { BRAND, brandedEmbed, COLORS, footerFor } = require('../utils/brand');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('forgetme')
        .setDescription(`Export or delete the data ${BRAND.bot} stores about you`)
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub => sub.setName('export').setDescription('Download a copy of your stored data'))
        .addSubcommand(sub => sub.setName('delete').setDescription('Erase your reminders, giveaway entries, votes and logged questions')),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();

        if (sub === 'export') {
            // Eight collections are read for the export, which can outlast the
            // 3 second reply window on a slow database.
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const data = await exportUserData(interaction.guild.id, interaction.user.id);
            const file = new AttachmentBuilder(Buffer.from(JSON.stringify(data, null, 2), 'utf8'), { name: `${BRAND.bot.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-data.json` });
            return interaction.editReply({
                content: `📄 Here's everything ${BRAND.bot} stores about you in this server.`,
                files: [file],
            });
        }

        // delete, require an explicit confirmation click.
        const embed = brandedEmbed({ color: COLORS.danger, footer: footerFor('Privacy') })
            .setTitle('⚠️ Erase your data?')
            .setDescription(
                'This permanently deletes your pending **reminders** and **questions** the bot logged, takes back your **suggestion votes**, and withdraws your **giveaway entries**.\n\n' +
                'Some records are kept: **moderation records** as server records, **suggestions** and **bug reports** you posted, which are published like a message, ' +
                '**support ticket** records, which are support history, **giveaway wins** and giveaways you hosted, as the record of who won, and **tags** you wrote. Staff can remove an individual post.\n\nThis cannot be undone.'
            );
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(CONFIRM_ID).setLabel('Yes, erase my data').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
        );
        return interaction.reply({ embeds: [embed], components: [row], flags: MessageFlags.Ephemeral });
    },
};
