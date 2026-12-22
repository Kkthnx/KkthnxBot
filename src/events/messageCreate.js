/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const config = require('../../config.json');
const { evaluateContentFilter, enforceContentFilter, runAntiSpam } = require('../utils/autoMod');
const { getGuildConfig } = require('../utils/guildConfigCache');
const { handleLuaErrorMessage } = require('../utils/luaErrors');
const { handleAutoAnswer } = require('../utils/autoAnswer');
const { noteTicketActivity } = require('../utils/ticketManager');
const { noteBugReply, offerPastedReport } = require('../utils/bugReportManager');
const logger = require('../utils/logger');

const AS = config.moderation?.antiSpam || {};

module.exports = {
    name: 'messageCreate',
    async execute(message) {
        // Ignore bot messages and DMs.
        if (message.author.bot || !message.guild) return;

        // A person spoke in a ticket, so it is not idle. Cheap for every other
        // channel: it returns before touching the database.
        noteTicketActivity(message).catch(err => logger.warn(`[TICKET] Activity note failed: ${err.message}`));
        // A reply with the Lua error or a screenshot lifts a Needs Info report.
        noteBugReply(message).catch(err => logger.warn(`[BUG] Reply check failed: ${err.message}`));

        const guildConfig = await getGuildConfig(message.guild.id) || {};

        // Word filter first, then anti-spam. Anything caught stops here.
        const violation = evaluateContentFilter(message, guildConfig);
        if (violation) {
            await enforceContentFilter(message, violation, guildConfig);
            return;
        }

        if (guildConfig.antiSpamEnabled !== false && AS.enabled !== false) {
            try {
                if (await runAntiSpam(message, guildConfig)) return;
            } catch (err) {
                logger.error('Anti-spam check failed:', err);
            }
        }

        // A report copied from the addon's own bug form can be filed as it is. It
        // holds the Lua error too, so this goes before the error cleanup.
        try {
            if (await offerPastedReport(message)) return;
        } catch (err) {
            logger.error('Pasted report check failed:', err);
        }

        // Long Lua error pastes move into a thread with any known fix.
        try {
            if (await handleLuaErrorMessage(message)) return;
        } catch (err) {
            logger.error('Lua error handling failed:', err);
        }

        // Plain questions and bug reports in the support channels get an FAQ
        // answer or the Report a bug button when the match is clear.
        try {
            await handleAutoAnswer(message);
        } catch (err) {
            logger.error('Auto answer failed:', err);
        }
    },
};
