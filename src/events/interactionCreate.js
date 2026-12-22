/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { SELECT_ID, OPEN_ID, handleSelfRoleSelect, handleOpenPicker } = require('../utils/selfRoleManager');
const { CONFIRM_ID: FORGET_CONFIRM_ID, handleForgetConfirm } = require('../utils/privacyManager');
const { ENTER_ID: GIVEAWAY_ENTER_ID, handleGiveawayEntry } = require('../utils/giveawayManager');
const { handleSuggestionButton, handleSuggestionModal, MODAL_PREFIX: SUGGEST_MODAL_PREFIX } = require('../utils/suggestionManager');
const { APPEAL_MODAL_ID, handleAppealSubmit } = require('../utils/appealManager');
const { VERIFY_ID, handleVerifyButton } = require('../utils/verifyManager');
const { ID: TICKET_ID, handleTicketButton, handleModalSubmit: handleTicketModal } = require('../utils/ticketManager');
const { ID: BUG_ID, handleBugButton, handleBugModal } = require('../utils/bugReportManager');
const { RAID_HOLD_ID, handleRaidHoldButton } = require('../utils/raidRelease');
const { FEEDBACK_PREFIX, handleAnswerFeedback } = require('../utils/autoAnswer');
const { MessageFlags } = require('discord.js');
const { consume } = require('../utils/commandCooldowns');
const logger = require('../utils/logger');

// Safely send an error response. If the interaction already expired or was
// acknowledged, this swallows the secondary failure so it can't bubble up as
// an unhandled rejection.
async function safeErrorReply(interaction, content) {
    try {
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
        } else {
            await interaction.reply({ content, flags: MessageFlags.Ephemeral });
        }
    } catch (err) {
        logger.warn(`Failed to deliver error reply for interaction ${interaction.id}: ${err.message}`);
    }
}

module.exports = {
    name: 'interactionCreate',
    async execute(interaction, client) {

        // ── Slash Commands ───────────────────────────────────────────────────
        if (interaction.isChatInputCommand()) {
            const command = client.commands.get(interaction.commandName);

            if (!command) {
                logger.error(`No command matching ${interaction.commandName} was found.`);
                return;
            }

            // Commands that render images or run aggregates declare a cooldown
            // so one member can't pin the shard's event loop by holding enter.
            const { allowed, retryAfterMs } = consume(command.data.name, interaction.user.id, command.cooldown);
            if (!allowed) {
                const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
                return safeErrorReply(interaction, `⏳ Slow down, try \`/${command.data.name}\` again in ${seconds}s.`);
            }

            try {
                await command.execute(interaction, client);
            } catch (error) {
                logger.error(`[CMD_ERROR] /${interaction.commandName}:`, error);
                await safeErrorReply(interaction, 'There was an error while executing this command!');
            }
        }

        // ── Autocomplete ─────────────────────────────────────────────────────
        // Discord gives this 3 seconds and it cannot be deferred, so a failure
        // just means an empty list: never an error reply, which would be invalid
        // for this interaction type anyway.
        else if (interaction.isAutocomplete()) {
            const command = client.commands.get(interaction.commandName);
            if (!command?.autocomplete) return;

            try {
                await command.autocomplete(interaction, client);
            } catch (error) {
                logger.warn(`[AUTOCOMPLETE] /${interaction.commandName} failed: ${error.message}`);
                if (!interaction.responded) await interaction.respond([]).catch(() => {});
            }
        }

        // ── Modal Submissions ────────────────────────────────────────────────
        else if (interaction.isModalSubmit()) {
            try {
                if (interaction.customId === APPEAL_MODAL_ID) {
                    await handleAppealSubmit(interaction);
                } else if (interaction.customId.startsWith(TICKET_ID.modal)) {
                    await handleTicketModal(interaction);
                } else if (interaction.customId.startsWith(BUG_ID.prefix)) {
                    await handleBugModal(interaction);
                } else if (interaction.customId.startsWith(SUGGEST_MODAL_PREFIX)) {
                    await handleSuggestionModal(interaction);
                }
            } catch (error) {
                logger.error('Modal submission error:', error);
                await safeErrorReply(interaction, '`ERROR_500` : Something went wrong submitting that form.');
            }
        }

        // ── String Select Menus ──────────────────────────────────────────────
        else if (interaction.isStringSelectMenu()) {
            try {
                if (interaction.customId === SELECT_ID) {
                    await handleSelfRoleSelect(interaction);
                }
            } catch (error) {
                logger.error('Select menu error:', error);
                await safeErrorReply(interaction, '`ERROR_500` : Something went wrong updating your roles.');
            }
        }

        // ── Button Interactions ──────────────────────────────────────────────
        else if (interaction.isButton()) {
            try {
                if      (interaction.customId === FORGET_CONFIRM_ID) await handleForgetConfirm(interaction);
                else if (interaction.customId === OPEN_ID)           await handleOpenPicker(interaction);
                else if (interaction.customId === GIVEAWAY_ENTER_ID)  await handleGiveawayEntry(interaction);
                else if (interaction.customId === VERIFY_ID)          await handleVerifyButton(interaction);
                else if (interaction.customId === RAID_HOLD_ID)       await handleRaidHoldButton(interaction);
                else if (interaction.customId.startsWith('suggest:')) await handleSuggestionButton(interaction);
                else if (interaction.customId.startsWith('ticket:'))  await handleTicketButton(interaction);
                else if (interaction.customId.startsWith(BUG_ID.prefix)) await handleBugButton(interaction);
                else if (interaction.customId.startsWith(FEEDBACK_PREFIX)) await handleAnswerFeedback(interaction);
            } catch (error) {
                logger.error('Button interaction error:', error);
                await safeErrorReply(interaction, '`ERROR_500` : Something went wrong.');
            }
        }
    },
};
