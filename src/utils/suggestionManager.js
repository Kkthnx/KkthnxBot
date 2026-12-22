/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits, MessageFlags,
} = require('discord.js');
const Suggestion = require('../database/SuggestionSchema');
const { brandedEmbed, COLORS, progressBar, footerFor } = require('./brand');
const { isGone } = require('./discordErrors');
const logger = require('./logger');

const BTN = { up: 'suggest:up', down: 'suggest:down', approve: 'suggest:approve', deny: 'suggest:deny' };
const MODAL_PREFIX = 'suggest:decide:'; // then approve or deny, then the message id
const REASON_INPUT = 'reason';
const REASON_MAX = 500;

const NOT_STAFF = 'Only managers can approve or deny suggestions.';
const MISSING = 'This suggestion no longer exists.';

const STATUS = {
    pending: { color: COLORS.neutral, label: '🕓 Pending' },
    approved: { color: COLORS.success, label: '✅ Approved' },
    denied: { color: COLORS.danger, label: '❌ Denied' },
};

function buildSuggestionEmbed(s, authorTag, authorIcon) {
    const up = s.upvotes.length;
    const down = s.downvotes.length;
    const total = up + down;
    const ratio = total ? up / total : 0;
    const st = STATUS[s.status] || STATUS.pending;

    const embed = brandedEmbed({ color: st.color, footer: footerFor('Suggestions') })
        .setAuthor({ name: authorTag || 'Suggestion', iconURL: authorIcon || undefined })
        .setDescription(s.text)
        .addFields(
            { name: 'Status', value: st.label, inline: true },
            { name: 'Votes', value: `👍 ${up}, 👎 ${down}`, inline: true },
            { name: 'Approval', value: `${progressBar(ratio)} ${Math.round(ratio * 100)}%`, inline: false },
        );
    if (s.decisionReason) embed.addFields({ name: 'Reason', value: s.decisionReason });
    return embed;
}

function buildSuggestionButtons(disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(BTN.up).setEmoji('👍').setStyle(ButtonStyle.Success).setDisabled(disabled),
        new ButtonBuilder().setCustomId(BTN.down).setEmoji('👎').setStyle(ButtonStyle.Danger).setDisabled(disabled),
        new ButtonBuilder().setCustomId(BTN.approve).setLabel('Approve').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
        new ButtonBuilder().setCustomId(BTN.deny).setLabel('Deny').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    );
}

/**
 * Translates a vote into the atomic update that applies it. Clicking your
 * current vote clears it; clicking the other side moves you across. Pure, so
 * the toggle logic stays unit-testable while the write stays a single op.
 */
function voteUpdate(userId, dir, alreadyVoted) {
    if (dir === 'up') {
        return alreadyVoted
            ? { $pull: { upvotes: userId, downvotes: userId } }
            : { $addToSet: { upvotes: userId }, $pull: { downvotes: userId } };
    }
    return alreadyVoted
        ? { $pull: { downvotes: userId, upvotes: userId } }
        : { $addToSet: { downvotes: userId }, $pull: { upvotes: userId } };
}

const isManager = interaction => interaction.member.permissions.has(PermissionFlagsBits.ManageGuild);

function buildDecisionModal(action, messageId) {
    return new ModalBuilder()
        .setCustomId(`${MODAL_PREFIX}${action}:${messageId}`)
        .setTitle(action === 'approve' ? 'Approve suggestion' : 'Deny suggestion')
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
            .setCustomId(REASON_INPUT).setLabel('Reason (optional)')
            .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(REASON_MAX)
            .setPlaceholder('Shown on the post and sent to the author')));
}

/** Redraws the post the interaction came from. Resolves to the author, if known. */
async function redraw(interaction, s) {
    const author = await interaction.client.users.fetch(s.authorId).catch(() => null);
    const embed = buildSuggestionEmbed(s, author ? author.tag : 'Suggestion', author?.displayAvatarURL());
    await interaction.editReply({ embeds: [embed], components: [buildSuggestionButtons(s.status !== 'pending')] });
    return author;
}

const whisper = (interaction, content) => interaction.followUp({ content, flags: MessageFlags.Ephemeral });

async function handleSuggestionButton(interaction) {
    const action = interaction.customId.split(':')[1];
    const messageId = interaction.message.id;
    const userId = interaction.user.id;

    // Approve / deny, managers only. The form has to be the first response, so
    // whether it is still open is checked when the form comes back.
    if (action === 'approve' || action === 'deny') {
        if (!isManager(interaction)) return interaction.reply({ content: NOT_STAFF, flags: MessageFlags.Ephemeral });
        return interaction.showModal(buildDecisionModal(action, messageId));
    }

    await interaction.deferUpdate();

    // Up / down vote. Reading the arrays, rewriting them whole and saving
    // loses a vote whenever two members click at once, since the second
    // write is built from a snapshot taken before the first landed. Doing it
    // as $addToSet/$pull lets the server apply both. The status is part of the
    // update too, so a vote can't slip in after a decision.
    const current = await Suggestion.findOne({ messageId }).lean();
    if (!current) return whisper(interaction, MISSING);

    const list = action === 'up' ? current.upvotes : current.downvotes;
    const s = await Suggestion.findOneAndUpdate(
        { messageId, status: 'pending' },
        voteUpdate(userId, action, list.includes(userId)),
        { returnDocument: 'after' },
    ).lean();
    if (s) return redraw(interaction, s);

    const decided = await Suggestion.findOne({ messageId }).lean();
    if (!decided) return whisper(interaction, MISSING);
    // Posts decided before voting closed still have live buttons.
    await redraw(interaction, decided);
    return whisper(interaction, `This suggestion was already ${decided.status}, so voting is closed.`);
}

/** The approve or deny form, with its optional reason. */
async function handleSuggestionModal(interaction) {
    const [action, messageId] = interaction.customId.slice(MODAL_PREFIX.length).split(':');
    if (!isManager(interaction)) return interaction.reply({ content: NOT_STAFF, flags: MessageFlags.Ephemeral });
    await interaction.deferUpdate();

    // Only a pending one can be decided, so two managers can't both answer it
    // and send the author two different results.
    const s = await Suggestion.findOneAndUpdate(
        { messageId, status: 'pending' },
        {
            $set: {
                status: action === 'approve' ? 'approved' : 'denied',
                decisionReason: interaction.fields.getTextInputValue(REASON_INPUT).trim(),
                decidedById: interaction.user.id,
                decidedAt: new Date(),
            },
        },
        { returnDocument: 'after' },
    ).lean();

    if (!s) {
        const decided = await Suggestion.findOne({ messageId }).lean();
        if (!decided) return whisper(interaction, MISSING);
        await redraw(interaction, decided);
        return whisper(interaction, `This suggestion was already ${decided.status}.`);
    }

    // The decision stands even when the post can't be redrawn, so the author
    // still hears about it.
    let author;
    try {
        author = await redraw(interaction, s);
    } catch (err) {
        logger.warn(`[SUGGEST] Could not redraw ${messageId} after a decision: ${err.message}`);
        author = await interaction.client.users.fetch(s.authorId).catch(() => null);
    }
    if (author) await notifyAuthor(author, s, interaction.guild);
}

async function notifyAuthor(author, s, guild) {
    const st = STATUS[s.status];
    const link = `https://discord.com/channels/${s.guildId}/${s.channelId}/${s.messageId}`;
    const embed = brandedEmbed({ color: st.color, footer: footerFor('Suggestions') })
        .setTitle(`Your suggestion in ${guild.name} was ${s.status}`)
        .setDescription(`${s.text}\n\n[See the post](${link})`);
    if (s.decisionReason) embed.addFields({ name: 'Reason', value: s.decisionReason });
    // Closed DMs are normal, and the post shows the result anyway.
    await author.send({ embeds: [embed] })
        .catch(err => logger.info(`[SUGGEST] Could not DM the author of ${s.messageId}: ${err.message}`));
}

/**
 * Redraws open suggestions whose votes changed without a click, after an
 * erase. One at a time, since it is cleanup nobody is waiting for.
 */
async function refreshSuggestionPosts(client, messageIds) {
    for (const messageId of messageIds) {
        try {
            const s = await Suggestion.findOne({ messageId, status: 'pending' }).lean();
            const channel = s && client.channels.cache.get(s.channelId);
            if (!channel) continue;
            const message = await channel.messages.fetch(messageId);
            // The post already names its author, which saves looking them up.
            const author = message.embeds[0]?.author;
            await message.edit({ embeds: [buildSuggestionEmbed(s, author?.name, author?.iconURL)] });
        } catch (err) {
            if (!isGone(err)) logger.warn(`[SUGGEST] Could not refresh ${messageId}: ${err.message}`);
        }
    }
}

module.exports = {
    BTN, MODAL_PREFIX, voteUpdate, buildSuggestionEmbed, buildSuggestionButtons,
    handleSuggestionButton, handleSuggestionModal, refreshSuggestionPosts,
};
