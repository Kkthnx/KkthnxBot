/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');
const Giveaway = require('../database/GiveawaySchema');
const { parseDuration, clampTimeout, humanizeDuration } = require('../utils/duration');
const {
    buildGiveawayEmbed, buildGiveawayButton, drawRerollWinners, endGiveawayNow, cancelGiveaway,
} = require('../utils/giveawayManager');
const { brandedEmbed, COLORS, footerFor } = require('../utils/brand');
const { fitLines, LIMITS } = require('../utils/embedText');
const logger = require('../utils/logger');

const CANCELLED = 'That giveaway was cancelled, so no winners were drawn.';

const linkTo = g => `https://discord.com/channels/${g.guildId}/${g.channelId}/${g.messageId}`;

/** Why /giveaway end or cancel found nothing to act on. */
async function whyNotRunning(guildId, messageId) {
    const g = await Giveaway.findOne({ guildId, messageId }).lean();
    if (!g) return 'No giveaway found for that message ID.';
    return g.cancelled ? CANCELLED : 'That giveaway has already ended.';
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('giveaway')
        .setDescription('Run a giveaway')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub => sub
            .setName('start')
            .setDescription('Start a giveaway')
            .addStringOption(o => o.setName('prize').setDescription('What are you giving away?').setRequired(true).setMaxLength(200))
            .addStringOption(o => o.setName('duration').setDescription('How long, e.g. 1h, 2d, 30m').setRequired(true))
            .addIntegerOption(o => o.setName('winners').setDescription('Number of winners (default 1)').setMinValue(1).setMaxValue(50).setRequired(false)))
        .addSubcommand(sub => sub
            .setName('end')
            .setDescription('End a running giveaway now and draw the winners')
            .addStringOption(o => o.setName('message_id').setDescription('Which giveaway to end').setRequired(true).setAutocomplete(true)))
        .addSubcommand(sub => sub
            .setName('cancel')
            .setDescription('Cancel a running giveaway without drawing winners')
            .addStringOption(o => o.setName('message_id').setDescription('Which giveaway to cancel').setRequired(true).setAutocomplete(true)))
        .addSubcommand(sub => sub
            .setName('list')
            .setDescription('Show the giveaways running now'))
        .addSubcommand(sub => sub
            .setName('reroll')
            .setDescription('Reroll winners for an ended giveaway')
            .addStringOption(o => o.setName('message_id').setDescription('Which giveaway to reroll').setRequired(true).setAutocomplete(true))),

    /** Offers what the subcommand can act on: running ones to end or cancel, ended ones to reroll. */
    async autocomplete(interaction) {
        const focused = interaction.options.getFocused(true);
        if (focused.name !== 'message_id') return interaction.respond([]);

        const reroll = interaction.options.getSubcommand() === 'reroll';
        const found = await Giveaway.find(
            { guildId: interaction.guild.id, ended: reroll, ...(reroll && { cancelled: { $ne: true } }) },
            { prize: 1, messageId: 1, endsAt: 1 },
        ).sort({ endsAt: reroll ? -1 : 1 }).limit(25).lean();

        const query = String(focused.value || '').toLowerCase();
        return interaction.respond(found
            .filter(g => !query || g.prize.toLowerCase().includes(query))
            .map(g => ({
                name: g.prize.length > 90 ? `${g.prize.slice(0, 89)}…` : g.prize,
                value: g.messageId,
            })));
    },

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();

        if (sub === 'start') {
            const prize = interaction.options.getString('prize').trim();
            const winnerCount = interaction.options.getInteger('winners') ?? 1;
            const ms = parseDuration(interaction.options.getString('duration'));
            if (!ms) {
                return interaction.reply({ content: 'Invalid duration. Try `30m`, `1h`, or `2d`.', flags: MessageFlags.Ephemeral });
            }
            const endsAt = new Date(Date.now() + clampTimeout(ms));

            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const data = { guildId: interaction.guild.id, channelId: interaction.channel.id, hostId: interaction.user.id, prize, winnerCount, endsAt, entries: [], ended: false };

            try {
                const msg = await interaction.channel.send({ embeds: [buildGiveawayEmbed(data)], components: [buildGiveawayButton(false, 0)] });
                await Giveaway.create({ messageId: msg.id, ...data });
                return interaction.editReply({ content: `🎉 Giveaway started for **${prize}**, ends in ${humanizeDuration(clampTimeout(ms))}. [jump](${msg.url})` });
            } catch (err) {
                logger.error('Failed to start giveaway:', err);
                return interaction.editReply({ content: 'Failed to post the giveaway. Do I have permission to send messages here?' });
            }
        }

        if (sub === 'list') {
            const running = await Giveaway.find({ guildId: interaction.guild.id, ended: false }).sort({ endsAt: 1 }).lean();
            if (!running.length) {
                return interaction.reply({ content: 'No giveaways are running. Start one with `/giveaway start`.', flags: MessageFlags.Ephemeral });
            }
            const embed = brandedEmbed({ color: COLORS.primary, footer: footerFor('Giveaways') })
                .setTitle(`Running giveaways (${running.length})`)
                .setDescription(fitLines(running.map((g) => {
                    const count = `${g.entries.length} entr${g.entries.length === 1 ? 'y' : 'ies'}`;
                    return `**${g.prize}** in <#${g.channelId}>, ends <t:${Math.floor(new Date(g.endsAt).getTime() / 1000)}:R>, ${count}, ${g.winnerCount} winner${g.winnerCount === 1 ? '' : 's'}. [Open](${linkTo(g)})`;
                }), LIMITS.description));
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        if (sub === 'end' || sub === 'cancel') {
            const messageId = interaction.options.getString('message_id').trim();
            const guildId = interaction.guild.id;
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

            if (sub === 'cancel') {
                const result = await cancelGiveaway(interaction.client, guildId, messageId);
                if (!result) return interaction.editReply({ content: await whyNotRunning(guildId, messageId) });
                const note = result.postUpdated ? '' : ' I could not update its post, so it may still look open, but nobody can enter.';
                return interaction.editReply({ content: `Cancelled **${result.giveaway.prize}**. No winners were drawn and nobody was pinged.${note}` });
            }

            const result = await endGiveawayNow(interaction.client, guildId, messageId);
            if (!result) return interaction.editReply({ content: await whyNotRunning(guildId, messageId) });
            const { giveaway: g, announced } = result;
            const outcome = {
                sent: `The result is announced in <#${g.channelId}>.`,
                retry: `I could not post in <#${g.channelId}> just now and will try again shortly.`,
                failed: `I cannot post in <#${g.channelId}>, so the result was not announced there.`,
            }[announced];
            const winners = g.winners.length ? g.winners.map(id => `<@${id}>`).join(', ') : 'nobody, there were no valid entries';
            return interaction.editReply({ content: `Ended **${g.prize}**. Winners: ${winners}. ${outcome}`, allowedMentions: { parse: [] } });
        }

        // reroll
        const messageId = interaction.options.getString('message_id').trim();
        const existing = await Giveaway.findOne({ guildId: interaction.guild.id, messageId }).lean();
        if (!existing) return interaction.reply({ content: 'No giveaway found for that message ID.', flags: MessageFlags.Ephemeral });
        if (existing.cancelled) return interaction.reply({ content: CANCELLED, flags: MessageFlags.Ephemeral });
        if (!existing.ended) return interaction.reply({ content: 'That giveaway hasn\'t ended yet.', flags: MessageFlags.Ephemeral });
        if (!existing.entries.length) return interaction.reply({ content: 'That giveaway had no entries to reroll.', flags: MessageFlags.Ephemeral });

        // The update, fetch and edit below can pass the 3 seconds Discord allows
        // before the first reply.
        await interaction.deferReply();
        const winners = await drawRerollWinners(interaction.guild, existing.entries, existing.winners, existing.winnerCount);
        if (!winners.length) {
            return interaction.editReply({ content: 'Nobody who entered that giveaway is still in the server, so there is no one to reroll to.' });
        }
        const g = await Giveaway.findOneAndUpdate(
            { _id: existing._id },
            // The reply below pings these winners, so nothing is left to announce.
            { $set: { winners, announcedAt: new Date() } },
            { returnDocument: 'after' },
        ).lean();

        // Keep the giveaway post honest: it announced the old winners, so
        // leaving it alone means two different answers to who won.
        const channel = interaction.guild.channels.cache.get(g.channelId);
        if (channel) {
            await channel.messages.fetch(g.messageId)
                .then(msg => msg.edit({ embeds: [buildGiveawayEmbed(g)], components: [buildGiveawayButton(true)] }))
                .catch(() => { /* post deleted, the reply below still stands */ });
        }

        const link = linkTo(g);
        return interaction.editReply({
            content: `🔁 Rerolled **${g.prize}**, new winner${winners.length === 1 ? '' : 's'}: ${winners.map(id => `<@${id}>`).join(', ')} [giveaway](${link})`,
            allowedMentions: { users: winners },
        });
    },
};
