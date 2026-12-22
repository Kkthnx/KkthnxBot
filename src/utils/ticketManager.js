/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Ticket system. A panel in create-ticket offers four ticket
// types. Each opens a short form, then a private channel only the member and
// the support staff can see. Closing saves a transcript before the channel is
// deleted, and opens and closes are written to the mod-log.

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
    ChannelType, PermissionFlagsBits, MessageFlags, AttachmentBuilder,
} = require('discord.js');
const Ticket = require('../database/TicketSchema');
const BotState = require('../database/BotStateSchema');
const { brandedEmbed, COLORS, footerFor } = require('./brand');
const { getModLogChannel } = require('./auditLog');
const { logModAction } = require('./moderationManager');
const { isSnowflake } = require('./snowflake');
const { startPolling } = require('./scheduler');
const { consume } = require('./commandCooldowns');
const logger = require('./logger');

const TYPES = {
    // `ask` is the modal label (Discord caps it at 45), `hint` the placeholder.
    bug: { label: 'Bug', emoji: '🐞', style: ButtonStyle.Danger, ask: 'What went wrong?', hint: 'What happened, and the steps that make it happen' },
    install: { label: 'Install', emoji: '📦', style: ButtonStyle.Primary, ask: 'Where are you stuck?', hint: 'Installing, updating, or the first run' },
    profile: { label: 'Profile', emoji: '🧩', style: ButtonStyle.Secondary, ask: 'What do you need with a profile?', hint: 'Importing, exporting, or a profile that will not load' },
    question: { label: 'Question', emoji: '❓', style: ButtonStyle.Secondary, ask: 'What is your question?', hint: 'Ask away' },
};

const ID = {
    open: 'ticket:open:',      // + type
    modal: 'ticket:modal:',    // + type
    close: 'ticket:close',
    confirm: 'ticket:closeconfirm',
    claim: 'ticket:claim',
};
const INPUT = { summary: 'ticket_summary', version: 'ticket_version' };

const SUMMARY_MAX = 1000;
const VERSION_MAX = 80;
const TRANSCRIPT_MAX_MESSAGES = 2000;
const DELETE_DELAY_MS = 5000;
const DISCORD_MISSING_PERMISSIONS = 50013;
const MONGO_DUPLICATE_KEY = 11000;
const DEFAULT_IDLE_HOURS = 72;
const IDLE_GRACE_MS = 24 * 60 * 60 * 1000;
const IDLE_CHECK_MS = 30 * 60 * 1000;
const ACTIVITY_WRITE_MS = 60 * 1000;
// How long a new ticket may wait for its channel before it counts as failed.
const OPENING_GRACE_MS = 2 * 60 * 1000;
// Well past the longest normal close, so the sweep never races a running one.
const STUCK_CLOSE_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Settings and pure helpers
// ---------------------------------------------------------------------------

function ticketSettings(env = process.env) {
    const ids = s => String(s || '').split(',').map(x => x.trim()).filter(isSnowflake);
    const idle = Number.parseInt(env.TICKET_IDLE_HOURS, 10);
    return {
        categoryId: (env.TICKET_CATEGORY_ID || '').trim(),
        transcriptChannelId: (env.TICKET_TRANSCRIPT_CHANNEL_ID || '').trim(),
        staffRoleIds: ids(env.TICKET_STAFF_ROLE_IDS),
        // 0 turns the idle close off. Bounded so a typo cannot close tickets hourly.
        idleHours: Number.isFinite(idle) ? (idle <= 0 ? 0 : Math.min(Math.max(idle, 24), 24 * 30)) : DEFAULT_IDLE_HOURS,
    };
}

function channelNameFor(type, number) {
    return `${type}-${String(number).padStart(4, '0')}`;
}

// The names channelNameFor gives out, like bug-0042.
const TICKET_NAME_RE = new RegExp(`^(${Object.keys(TYPES).join('|')})-\\d{4,}$`);

/**
 * Whether a channel looks like a ticket. The category is the main signal, but
 * a ticket opens without one when TICKET_CATEGORY_ID is unset or wrong, and
 * activity there used to go unrecorded, so busy tickets got idle-closed.
 */
function looksLikeTicket(channel, categoryId) {
    if (!channel) return false;
    if (categoryId && channel.parentId === categoryId) return true;
    return TICKET_NAME_RE.test(String(channel.name || ''));
}

/** Staff can see and close any ticket. Manage Messages counts as staff too. */
function isStaff(member, staffRoleIds) {
    if (!member) return false;
    if (member.permissions?.has?.(PermissionFlagsBits.ManageMessages)) return true;
    const roles = member.roles?.cache;
    return Boolean(roles && staffRoleIds.some(id => roles.has(id)));
}

/**
 * Who can see a ticket channel: nobody by default, then the opener, the staff
 * roles and the bot itself. Role ids that no longer exist are dropped because
 * Discord rejects an overwrite for an unknown role.
 */
function buildOverwrites({ everyoneId, openerId, botId, staffRoleIds, existingRoleIds }) {
    const member = [
        PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks,
    ];
    const overwrites = [
        { id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] },
        { id: openerId, allow: member },
        { id: botId, allow: [...member, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] },
    ];
    for (const id of staffRoleIds) {
        if (existingRoleIds.has(id)) overwrites.push({ id, allow: [...member, PermissionFlagsBits.ManageMessages] });
    }
    return overwrites;
}

function attachmentsOf(message) {
    const a = message.attachments;
    if (!a) return [];
    return typeof a.values === 'function' ? [...a.values()] : Array.from(a);
}

/** Plain-text transcript, oldest message first. */
function formatTranscript(ticket, messages, guildName) {
    const header = [
        `Ticket #${ticket.number} (${TYPES[ticket.type]?.label || ticket.type}) in ${guildName}`,
        `Opened by ${ticket.openerId} at ${new Date(ticket.createdAt || Date.now()).toISOString()}`,
        `Version: ${ticket.version || 'Not given'}`,
        `Messages: ${messages.length}`,
        '',
    ];
    const sorted = [...messages].sort((x, y) => x.createdTimestamp - y.createdTimestamp);
    const lines = sorted.map(m => {
        const time = new Date(m.createdTimestamp).toISOString();
        const who = `${m.author?.tag || m.author?.username || 'unknown'} (${m.author?.id || '?'})`;
        const parts = [m.content || ''];
        for (const e of m.embeds || []) {
            const text = [e.title, e.description].filter(Boolean).join(' | ');
            if (text) parts.push(`[embed] ${text}`);
        }
        for (const att of attachmentsOf(m)) parts.push(`[file] ${att.name || 'attachment'} ${att.url || ''}`.trim());
        return `[${time}] ${who}: ${parts.filter(Boolean).join('\n    ')}`;
    });
    return header.concat(lines).join('\n');
}

// One message takes ten files, and this total fits the smallest upload limit.
const KEEP_IMAGES = 10;
const KEEP_IMAGES_BYTES = 9 * 1024 * 1024;

/** Newest images that fit in one message. Older ones are named in the transcript. */
function imagesToKeep(messages) {
    const images = [...messages].sort((x, y) => y.createdTimestamp - x.createdTimestamp).flatMap(attachmentsOf)
        .filter(a => String(a.contentType || '').startsWith('image/') && a.url && a.size > 0);
    const kept = [];
    let total = 0;
    for (const a of images) {
        if (kept.length === KEEP_IMAGES) break;
        if (total + a.size > KEEP_IMAGES_BYTES) continue;
        total += a.size;
        kept.push(a);
    }
    return kept.reverse();
}

/**
 * Copies a ticket's screenshots next to its transcript, which only holds links
 * that die with the channel. Never blocks the close: the text is what counts.
 */
async function saveImages(destination, ticket, messages) {
    const images = imagesToKeep(messages);
    if (!images.length) return;
    await destination.send({
        content: `Images from ticket #${ticket.number}`,
        files: images.map(a => new AttachmentBuilder(a.url, { name: a.name || 'image.png' })),
        allowedMentions: { parse: [] },
    }).catch(err => logger.warn(`[TICKET] Could not keep the images of #${ticket.number}: ${err.message}`));
}

// ---------------------------------------------------------------------------
// Discord-facing builders
// ---------------------------------------------------------------------------

function buildPanel() {
    const embed = brandedEmbed({ color: COLORS.primary, footer: footerFor('Support') })
        .setTitle('Open a support ticket')
        .setDescription([
            'Pick the button that fits. A short form opens, then a private channel that only you and the support team can see.',
            '',
            '🐞 **Bug** something broke or throws a Lua error',
            '📦 **Install** installing or updating',
            '🧩 **Profile** importing or sharing a profile',
            '❓ **Question** anything else',
        ].join('\n'));
    const row = new ActionRowBuilder().addComponents(
        Object.entries(TYPES).map(([type, t]) => new ButtonBuilder()
            .setCustomId(ID.open + type).setLabel(t.label).setEmoji(t.emoji).setStyle(t.style)),
    );
    return { embeds: [embed], components: [row] };
}

function buildModal(type) {
    const t = TYPES[type];
    return new ModalBuilder()
        .setCustomId(ID.modal + type)
        .setTitle(`${t.label} ticket`)
        .addComponents(
            new ActionRowBuilder().addComponents(new TextInputBuilder()
                .setCustomId(INPUT.summary).setLabel(t.ask)
                .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(SUMMARY_MAX)
                .setPlaceholder(t.hint)),
            new ActionRowBuilder().addComponents(new TextInputBuilder()
                .setCustomId(INPUT.version).setLabel('KkthnxUI version and game flavor')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(VERSION_MAX)
                .setPlaceholder('For example Retail 11.1.1 or Forever 1.1.24')),
        );
}

function buildOpening(ticket) {
    const t = TYPES[ticket.type];
    const embed = brandedEmbed({ color: COLORS.primary, footer: footerFor('Support') })
        .setTitle(`Ticket #${ticket.number}, ${t.label}`)
        .setDescription(ticket.summary || 'No details given.')
        .addFields(
            { name: 'Opened by', value: `<@${ticket.openerId}>`, inline: true },
            { name: 'Version', value: ticket.version || 'Not given', inline: true },
        );
    if (ticket.claimedById) embed.addFields({ name: 'Handled by', value: `<@${ticket.claimedById}>`, inline: true });
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(ID.claim).setLabel(ticket.claimedById ? 'Claimed' : 'Claim')
            .setStyle(ButtonStyle.Primary).setDisabled(Boolean(ticket.claimedById)),
        new ButtonBuilder().setCustomId(ID.close).setLabel('Close ticket').setStyle(ButtonStyle.Secondary),
    );
    return {
        content: `<@${ticket.openerId}> thanks, a helper will reply here. Add screenshots or the full Lua error if you have them.`,
        embeds: [embed],
        components: [row],
        allowedMentions: { users: [ticket.openerId] },
    };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });

// Seconds between two tickets opened by the same member.
const OPEN_COOLDOWN_S = 120;

/**
 * The member's open ticket, or null. An open record whose channel is gone is
 * closed, so the member is not stuck. One with no channel yet is still being
 * opened: closing it here left a live channel that nothing could close.
 */
async function findLiveOpenTicket(guild, openerId) {
    const open = await Ticket.findOne({ guildId: guild.id, openerId, status: 'open' }).lean();
    if (!open) return null;
    if (open.channelId && guild.channels.cache.has(open.channelId)) return open;
    if (!open.channelId && Date.now() - new Date(open.createdAt || 0).getTime() < OPENING_GRACE_MS) return open;
    await Ticket.updateOne({ _id: open._id, status: 'open' }, { status: 'closed', closeReason: 'Channel missing', closedAt: new Date() });
    return null;
}

function alreadyOpenText(ticket) {
    return ticket.channelId
        ? `You already have an open ticket: <#${ticket.channelId}>`
        : 'Your ticket is still being opened. The channel shows up in a moment.';
}

// A form has to be the first answer, within Discord's 3 seconds, and a slow
// database used to spend all of that on the open-ticket lookup. Past this
// budget the form opens anyway: the submit checks again before creating
// anything, so the early check only saves the member filling the form in.
const OPEN_CHECK_BUDGET_MS = 1500;
const TIMED_OUT = Symbol('timed out');

/** The promise's result, or TIMED_OUT if it takes longer than `ms`. */
function withinBudget(promise, ms) {
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(resolve, ms, TIMED_OUT); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function handleOpenButton(interaction) {
    const type = interaction.customId.slice(ID.open.length);
    if (!TYPES[type]) return interaction.reply(ephemeral('That ticket type does not exist.'));
    const existing = await withinBudget(findLiveOpenTicket(interaction.guild, interaction.user.id), OPEN_CHECK_BUDGET_MS);
    if (existing === TIMED_OUT) {
        logger.warn(`[TICKET] Open-ticket check for ${interaction.user.id} took over ${OPEN_CHECK_BUDGET_MS}ms, opening the form anyway.`);
    } else if (existing) {
        return interaction.reply(ephemeral(alreadyOpenText(existing)));
    }
    return interaction.showModal(buildModal(type));
}

async function nextTicketNumber(guildId) {
    const state = await BotState.findOneAndUpdate(
        { guildId },
        { $inc: { ticketSeq: 1 } },
        { upsert: true, returnDocument: 'after' },
    );
    return state.ticketSeq;
}

async function handleModalSubmit(interaction) {
    const type = interaction.customId.slice(ID.modal.length);
    if (!TYPES[type]) return interaction.reply(ephemeral('That ticket type does not exist.'));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const { guild, user } = interaction;
    const settings = ticketSettings();
    const summary = interaction.fields.getTextInputValue(INPUT.summary).trim().slice(0, SUMMARY_MAX);
    const version = (interaction.fields.getTextInputValue(INPUT.version) || '').trim().slice(0, VERSION_MAX);

    const existing = await findLiveOpenTicket(guild, user.id);
    if (existing) return interaction.editReply(alreadyOpenText(existing));

    // Opening and closing in a loop made a new staff-visible channel each time.
    const { allowed, retryAfterMs } = consume('ticket-open', user.id, OPEN_COOLDOWN_S);
    if (!allowed) return interaction.editReply(`You just opened a ticket. Try again in ${Math.max(1, Math.ceil(retryAfterMs / 1000))}s.`);

    // Reserve the ticket first. The unique index turns a double submit into a
    // duplicate-key error instead of two channels.
    let ticket;
    try {
        ticket = await Ticket.create({
            guildId: guild.id, number: await nextTicketNumber(guild.id), openerId: user.id, type, summary, version,
        });
    } catch (err) {
        if (err.code === MONGO_DUPLICATE_KEY) return interaction.editReply('You already have an open ticket.');
        throw err;
    }

    const parent = settings.categoryId && guild.channels.cache.get(settings.categoryId);
    let channel;
    try {
        channel = await guild.channels.create({
            name: channelNameFor(type, ticket.number),
            type: ChannelType.GuildText,
            parent: parent && parent.type === ChannelType.GuildCategory ? parent.id : undefined,
            topic: `Ticket #${ticket.number} for ${user.tag} (${user.id})`,
            permissionOverwrites: buildOverwrites({
                everyoneId: guild.roles.everyone.id,
                openerId: user.id,
                botId: guild.members.me.id,
                staffRoleIds: settings.staffRoleIds,
                existingRoleIds: new Set(guild.roles.cache.keys()),
            }),
            reason: `Ticket #${ticket.number} opened by ${user.tag}`,
        });
    } catch (err) {
        await Ticket.deleteOne({ _id: ticket._id }).catch(() => {});
        logger.warn(`[TICKET] Channel create failed for #${ticket.number}: ${err.message}`);
        const hint = err.code === DISCORD_MISSING_PERMISSIONS ? ' The bot is missing Manage Channels.' : '';
        return interaction.editReply(`Could not open a ticket channel.${hint} Please tell a moderator.`);
    }

    ticket.channelId = channel.id;
    await ticket.save();
    // A failed send used to throw past the reply, so the member saw the form
    // spin forever while the channel already existed.
    await channel.send(buildOpening(ticket))
        .catch(err => logger.warn(`[TICKET] Opening message for #${ticket.number} failed: ${err.message}`));
    await logModAction({
        guild, moderator: user, title: `Ticket #${ticket.number} opened`,
        fields: [
            { name: 'Type', value: TYPES[type].label, inline: true },
            { name: 'Channel', value: `<#${channel.id}>`, inline: true },
        ],
    });
    logger.info(`[TICKET] #${ticket.number} (${type}) opened by ${user.id}.`);
    return interaction.editReply(`Ticket opened: <#${channel.id}>`);
}

/** Checks the channel is an open ticket and the member may close it. */
async function closableTicket(interaction) {
    const ticket = await Ticket.findOne({ channelId: interaction.channelId, status: 'open' }).lean();
    if (!ticket) return { error: 'This is not an open ticket channel.' };
    const { staffRoleIds } = ticketSettings();
    if (ticket.openerId !== interaction.user.id && !isStaff(interaction.member, staffRoleIds)) {
        return { error: 'Only the member who opened this ticket or support staff can close it.' };
    }
    return { ticket };
}

async function handleCloseButton(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { error } = await closableTicket(interaction);
    if (error) return interaction.editReply(error);
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(ID.confirm).setLabel('Close and save transcript').setStyle(ButtonStyle.Danger),
    );
    return interaction.editReply({ content: 'Close this ticket? The channel is deleted after the transcript is saved.', components: [row] });
}

async function fetchAllMessages(channel) {
    const all = [];
    let before;
    while (all.length < TRANSCRIPT_MAX_MESSAGES) {
        const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        if (!batch.size) break;
        all.push(...batch.values());
        before = batch.last().id;
        if (batch.size < 100) break;
    }
    return all;
}

async function transcriptDestination(guild) {
    const { transcriptChannelId } = ticketSettings();
    const configured = transcriptChannelId && guild.channels.cache.get(transcriptChannelId);
    if (configured && configured.isTextBased?.()) return configured;
    return getModLogChannel(guild);
}

/**
 * Closes the ticket in this channel. The record is flipped to closed first so
 * two clicks cannot both run this, and flipped back if the transcript cannot
 * be saved, because deleting the channel then would lose the conversation.
 *
 * Discord is answered before the database is touched. A slow lookup used to
 * run out the 3 seconds after the record was already closed, and the failed
 * reply then stopped the transcript and left the channel stuck.
 */
async function closeTicket(interaction, reason = null) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { ticket, error } = await closableTicket(interaction);
    if (error) return interaction.editReply(error);
    const { guild, channel, user } = interaction;

    const claimed = await claimForClose(ticket._id, user.id, reason);
    if (!claimed) return interaction.editReply('This ticket is already closing.');
    // Neither notice may stop the close now that the record is claimed.
    await interaction.editReply('Closing this ticket.').catch(() => {});
    await channel.send('Saving the transcript and closing this ticket.').catch(() => {});

    const problem = await finishClose({ guild, channel, ticket: claimed, closer: user, reason });
    if (problem) return interaction.followUp(problem);
}

/** Flips the record to closed, so two closers cannot both run. */
function claimForClose(ticketId, closerId, reason) {
    return Ticket.findOneAndUpdate(
        { _id: ticketId, status: 'open' },
        { status: 'closed', closedById: closerId, closeReason: reason, closedAt: new Date(), closePending: true, transcriptLastMessageId: null },
        { returnDocument: 'after' },
    ).lean();
}

/**
 * Saves the transcript, logs the close and deletes the channel. Shared by the
 * close button and the idle sweep. Returns a message for the channel when the
 * ticket had to stay open, or null when it closed.
 */
async function finishClose({ guild, channel, ticket, closer, reason }) {
    const reopen = () => Ticket.updateOne(
        { _id: ticket._id },
        { status: 'open', closedById: null, closeReason: null, closedAt: null, closePending: false },
    ).catch(err => logger.error(`[TICKET] Could not reopen #${ticket.number} after a failed close:`, err));

    const destination = await transcriptDestination(guild);
    if (!destination) {
        await reopen();
        return 'No transcript channel is set (TICKET_TRANSCRIPT_CHANNEL_ID or the mod-log), so the ticket stays open.';
    }
    let text;
    let messages;
    try {
        messages = await fetchAllMessages(channel);
        text = formatTranscript(ticket, messages, guild.name);
        const file = new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: `ticket-${String(ticket.number).padStart(4, '0')}.txt` });
        const embed = brandedEmbed({ color: COLORS.neutral, footer: footerFor('Support') })
            .setTitle(`Ticket #${ticket.number}, ${TYPES[ticket.type].label}`)
            .addFields(
                { name: 'Opened by', value: `<@${ticket.openerId}>`, inline: true },
                { name: 'Closed by', value: `<@${closer.id}>`, inline: true },
                { name: 'Messages', value: String(messages.length), inline: true },
                { name: 'Summary', value: (ticket.summary || 'None').slice(0, 1024) },
            );
        if (reason) embed.addFields({ name: 'Reason', value: reason.slice(0, 1024) });
        await destination.send({ embeds: [embed], files: [file], allowedMentions: { parse: [] } });
        await saveImages(destination, ticket, messages);
    } catch (err) {
        logger.error(`[TICKET] Transcript for #${ticket.number} failed:`, err);
        await reopen();
        return 'The transcript could not be saved, so the ticket stays open. Check the bot can post files in the transcript channel.';
    }

    // If this write fails the sweep saves the transcript again, which is better
    // than deleting a channel on a guess. Discord returns the newest first.
    await Ticket.updateOne({ _id: ticket._id }, { transcriptLastMessageId: messages[0]?.id ?? null })
        .catch(err => logger.warn(`[TICKET] Could not mark the transcript of #${ticket.number} as saved: ${err.message}`));

    await logModAction({
        guild, moderator: closer, title: `Ticket #${ticket.number} closed`,
        fields: [
            { name: 'Opened by', value: `<@${ticket.openerId}>`, inline: true },
            { name: 'Reason', value: (reason || 'None').slice(0, 1024), inline: true },
        ],
    });
    logger.info(`[TICKET] #${ticket.number} closed by ${closer.id}.`);
    await sendTranscriptToOpener(guild, ticket, text);

    setTimeout(() => deleteTicketChannel(channel, ticket, closer), DELETE_DELAY_MS);
    return null;
}

/** Last step of a close. A failed delete stays pending for the sweep. */
async function deleteTicketChannel(channel, ticket, closer) {
    try {
        await channel.delete(`Ticket #${ticket.number} closed by ${closer.tag}`);
        await Ticket.updateOne({ _id: ticket._id }, { closePending: false });
    } catch (err) {
        logger.warn(`[TICKET] Could not finish closing #${ticket.number}: ${err.message}`);
    }
}

/**
 * DMs the member a copy of their ticket, since the channel is about to go and
 * staff keep the only other copy. Closed DMs are normal and stay quiet.
 */
async function sendTranscriptToOpener(guild, ticket, text) {
    const user = await guild.client?.users?.fetch(ticket.openerId).catch(() => null);
    if (!user) return false;
    const file = new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: `ticket-${String(ticket.number).padStart(4, '0')}.txt` });
    try {
        await user.send({ content: `Your ticket #${ticket.number} in ${guild.name} was closed. Here is a copy of the conversation.`, files: [file] });
        return true;
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------------------
// Adding and removing members
// ---------------------------------------------------------------------------

const GUEST_ALLOW = {
    ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
};

/**
 * Staff bring someone else into a ticket, for example a developer for a bug,
 * or take them out again. The opener cannot be removed from their own ticket.
 */
async function setTicketGuest(interaction, user, add) {
    const { staffRoleIds } = ticketSettings();
    if (!isStaff(interaction.member, staffRoleIds)) {
        return interaction.reply(ephemeral('Only support staff can change who is in a ticket.'));
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const ticket = await Ticket.findOne({ channelId: interaction.channelId, status: 'open' }).lean();
    if (!ticket) return interaction.editReply('This is not an open ticket channel.');
    if (user.bot) return interaction.editReply('Bots cannot be added to tickets.');
    if (!add && user.id === ticket.openerId) {
        return interaction.editReply('The member who opened the ticket cannot be removed. Close the ticket instead.');
    }

    try {
        if (add) await interaction.channel.permissionOverwrites.edit(user.id, GUEST_ALLOW, { reason: `Added to ticket #${ticket.number} by ${interaction.user.tag}` });
        else await interaction.channel.permissionOverwrites.delete(user.id, `Removed from ticket #${ticket.number} by ${interaction.user.tag}`);
    } catch (err) {
        logger.warn(`[TICKET] Could not ${add ? 'add' : 'remove'} ${user.id} on #${ticket.number}: ${err.message}`);
        return interaction.editReply('I could not change the channel permissions. I need Manage Channels on this channel.');
    }
    // A message of its own, because an edited reply pings nobody and the new
    // person would not know.
    await interaction.channel.send({
        content: add ? `<@${user.id}> was added to this ticket by <@${interaction.user.id}>.` : `<@${user.id}> was removed from this ticket.`,
        allowedMentions: { users: add ? [user.id] : [] },
    }).catch(err => logger.warn(`[TICKET] Could not post who changed on #${ticket.number}: ${err.message}`));
    return interaction.editReply(add ? 'Added.' : 'Removed.');
}

// ---------------------------------------------------------------------------
// Claim
// ---------------------------------------------------------------------------

/** Staff take a ticket so others can see it is handled. First click wins. */
async function handleClaimButton(interaction) {
    const { staffRoleIds } = ticketSettings();
    if (!isStaff(interaction.member, staffRoleIds)) {
        return interaction.reply(ephemeral('Only support staff can claim a ticket.'));
    }
    await interaction.deferUpdate();
    const ticket = await Ticket.findOneAndUpdate(
        { channelId: interaction.channelId, status: 'open', claimedById: null },
        { claimedById: interaction.user.id },
        { returnDocument: 'after' },
    ).lean();
    if (!ticket) {
        const current = await Ticket.findOne({ channelId: interaction.channelId, status: 'open' }, { claimedById: 1 }).lean();
        return interaction.followUp(ephemeral(current?.claimedById
            ? `<@${current.claimedById}> is already handling this ticket.`
            : 'This is not an open ticket channel.'));
    }
    // Rebuild the opening post so the button and the "Handled by" line agree.
    const { embeds, components } = buildOpening(ticket);
    await interaction.editReply({ embeds, components });
    await interaction.followUp({
        content: `<@${interaction.user.id}> is handling this ticket.`,
        allowedMentions: { parse: [] },
    });
}

// ---------------------------------------------------------------------------
// Activity and the idle close
// ---------------------------------------------------------------------------

const lastActivityWrite = new Map(); // channelId -> timestamp

/**
 * Records that a person spoke in a ticket channel. Called for every message,
 * so it only touches channels in the ticket category and writes at most once a
 * minute per channel. Any reply also cancels a pending idle warning.
 */
async function noteTicketActivity(message, now = Date.now(), env = process.env) {
    const { categoryId } = ticketSettings(env);
    if (!looksLikeTicket(message.channel, categoryId)) return false;
    const last = lastActivityWrite.get(message.channelId);
    if (last !== undefined && now - last < ACTIVITY_WRITE_MS) return false;
    lastActivityWrite.set(message.channelId, now);
    if (lastActivityWrite.size > 500) lastActivityWrite.delete(lastActivityWrite.keys().next().value);
    await Ticket.updateOne(
        { channelId: message.channelId, status: 'open' },
        { lastActivityAt: new Date(now), idleWarnedAt: null },
    );
    return true;
}

/** Quiet open tickets: due a warning, or warned long enough ago to close. */
function idleQueries(guildIds, idleHours, now = Date.now()) {
    const quietSince = new Date(now - idleHours * 60 * 60 * 1000);
    const warnedBefore = new Date(now - IDLE_GRACE_MS);
    const base = { guildId: { $in: guildIds }, status: 'open', channelId: { $ne: null } };
    return {
        warn: { ...base, idleWarnedAt: null, lastActivityAt: { $lt: quietSince } },
        close: { ...base, idleWarnedAt: { $ne: null, $lt: warnedBefore } },
    };
}

/**
 * Closes the record of a ticket whose channel is gone, usually deleted while
 * the bot was offline so channelDelete never fired. Left open it matched the
 * sweep on every tick, and once a batch was full of them no real ticket was
 * ever warned or closed. An unavailable guild is left alone, since its
 * channels only look missing during an outage.
 */
async function closeIfChannelGone(client, t, now) {
    const guild = client.guilds.cache.get(t.guildId);
    if (!guild || guild.available === false) return false;
    const res = await Ticket.updateOne(
        { _id: t._id, status: 'open' },
        { status: 'closed', closeReason: 'Channel missing', closedAt: new Date(now) },
    );
    if (res?.modifiedCount) logger.info(`[TICKET] #${t.number} had no channel left, its record is closed.`);
    return Boolean(res?.modifiedCount);
}

async function sweepIdleTickets(client, env = process.env, now = Date.now()) {
    const { idleHours } = ticketSettings(env);
    if (!idleHours) return;
    const guildIds = [...client.guilds.cache.keys()];
    if (!guildIds.length) return;
    const q = idleQueries(guildIds, idleHours, now);

    for (const t of await Ticket.find(q.warn).limit(25).lean()) {
        const channel = client.channels.cache.get(t.channelId);
        if (!channel) {
            await closeIfChannelGone(client, t, now);
            continue;
        }
        try {
            await channel.send({
                content: `<@${t.openerId}> no one has written here for ${Math.round(idleHours / 24)} days. This ticket closes in 24 hours unless someone replies.`,
                allowedMentions: { users: [t.openerId] },
            });
            await Ticket.updateOne({ _id: t._id, idleWarnedAt: null }, { idleWarnedAt: new Date(now) });
        } catch (err) {
            logger.warn(`[TICKET] Idle warning for #${t.number} failed: ${err.message}`);
        }
    }

    for (const t of await Ticket.find(q.close).limit(10).lean()) {
        const channel = client.channels.cache.get(t.channelId);
        const guild = client.guilds.cache.get(t.guildId);
        if (!guild) continue;
        if (!channel) {
            await closeIfChannelGone(client, t, now);
            continue;
        }
        const reason = `No reply for ${Math.round(idleHours / 24)} days after the idle warning period`;
        const claimed = await claimForClose(t._id, client.user.id, reason);
        if (!claimed) continue;
        const problem = await finishClose({ guild, channel, ticket: claimed, closer: client.user, reason });
        if (problem) await channel.send(problem).catch(() => {});
    }
}

/** Whether anything was written after the saved transcript, or none was saved. */
function transcriptIsBehind(ticket, channel) {
    if (!ticket.transcriptLastMessageId) return true;
    return Boolean(channel.lastMessageId) && BigInt(channel.lastMessageId) > BigInt(ticket.transcriptLastMessageId);
}

/**
 * Finishes closes that a restart or an error cut short. Those records are
 * closed, so no button works in their channel and nothing else picks them up.
 * The channel only goes once a transcript covers everything written in it.
 */
async function finishStuckCloses(client, now = Date.now()) {
    const guildIds = [...client.guilds.cache.keys()];
    if (!guildIds.length) return;
    const stuck = await Ticket.find({
        guildId: { $in: guildIds }, status: 'closed', closePending: true, closedAt: { $lt: new Date(now - STUCK_CLOSE_MS) },
    }).limit(10).lean();

    for (const t of stuck) {
        const guild = client.guilds.cache.get(t.guildId);
        if (!guild || guild.available === false) continue;
        const channel = client.channels.cache.get(t.channelId);
        if (!channel) {
            await Ticket.updateOne({ _id: t._id }, { closePending: false });
            continue;
        }
        const closer = { id: t.closedById || client.user.id, tag: t.closedById || client.user.tag };
        if (transcriptIsBehind(t, channel)) {
            // Only logged: reopening can fail too, and then a notice in the
            // channel would repeat on every sweep.
            const problem = await finishClose({ guild, channel, ticket: t, closer, reason: t.closeReason });
            if (problem) logger.warn(`[TICKET] Could not finish closing #${t.number}: ${problem}`);
        } else {
            await deleteTicketChannel(channel, t, closer);
        }
    }
}

function startIdleTicketSweep(client, env = process.env) {
    if (!ticketSettings(env).idleHours) logger.info('[TICKET] TICKET_IDLE_HOURS is 0, idle tickets stay open.');
    // Runs even with the idle close off, because a close can still be cut short.
    const task = async () => {
        await finishStuckCloses(client).catch(err => logger.error('[TICKET] Finishing stuck closes failed:', err));
        await sweepIdleTickets(client, env);
    };
    return startPolling({ name: 'TICKET_IDLE', task, intervalMs: IDLE_CHECK_MS, immediate: true, delayMs: 5 * 60 * 1000 });
}

async function handleTicketButton(interaction) {
    const id = interaction.customId;
    if (id.startsWith(ID.open)) return handleOpenButton(interaction);
    if (id === ID.close) return handleCloseButton(interaction);
    if (id === ID.confirm) return closeTicket(interaction);
    if (id === ID.claim) return handleClaimButton(interaction);
}

/**
 * Closes a member's open ticket when they leave the server. Nobody can answer
 * them there any more, and the channel used to sit open for days until the idle
 * sweep found it. The transcript is saved the same way as any other close.
 * @returns {Promise<boolean>} whether a ticket was closed
 */
async function closeTicketForLeaver(member) {
    const guild = member.guild;
    const open = await Ticket.findOne({ guildId: guild.id, openerId: member.id, status: 'open' }).lean();
    if (!open || !open.channelId) return false;
    const channel = guild.channels.cache.get(open.channelId);
    if (!channel) return false;

    const closer = guild.client.user;
    const reason = 'The member left the server';
    const claimed = await claimForClose(open._id, closer.id, reason);
    if (!claimed) return false;
    const problem = await finishClose({ guild, channel, ticket: claimed, closer, reason });
    if (problem) {
        await channel.send(problem).catch(() => {});
        return false;
    }
    return true;
}

/** A ticket channel deleted by hand closes its record. */
async function handleChannelDelete(channel) {
    await Ticket.updateOne(
        { channelId: channel.id, status: 'open' },
        { status: 'closed', closeReason: 'Channel deleted', closedAt: new Date() },
    );
}

module.exports = {
    TYPES, ID, OPEN_COOLDOWN_S, OPEN_CHECK_BUDGET_MS,
    ticketSettings, channelNameFor, looksLikeTicket, isStaff, buildOverwrites, formatTranscript, imagesToKeep, sendTranscriptToOpener, setTicketGuest,
    buildPanel, buildModal, buildOpening,
    handleTicketButton, handleModalSubmit, closeTicket, handleChannelDelete, closeTicketForLeaver,
    noteTicketActivity, idleQueries, sweepIdleTickets, finishStuckCloses, startIdleTicketSweep,
};
