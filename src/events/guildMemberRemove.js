/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { closeTicketForLeaver } = require('../utils/ticketManager');
const logger = require('../utils/logger');

module.exports = {
    name: 'guildMemberRemove',
    async execute(member) {
        // A partial member still carries its id and guild, which is all the
        // ticket lookup needs.
        try {
            if (await closeTicketForLeaver(member)) {
                logger.info(`[TICKET] Closed the open ticket of ${member.id}, who left ${member.guild.id}.`);
            }
        } catch (err) {
            logger.error('[TICKET] Close on leave failed:', err);
        }
    },
};
