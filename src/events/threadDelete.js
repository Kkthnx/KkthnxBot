/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { handleThreadDelete } = require('../utils/bugReportManager');
const logger = require('../utils/logger');

// A deleted bug post closes its report, so it stops showing up as a duplicate.
module.exports = {
    name: 'threadDelete',
    async execute(thread) {
        try {
            if (await handleThreadDelete(thread)) logger.info(`[BUG] Post ${thread.id} was deleted, its report is closed.`);
        } catch (err) {
            logger.warn(`[BUG] Thread delete cleanup failed: ${err.message}`);
        }
    },
};
