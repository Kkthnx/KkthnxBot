/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const GuildConfig = require('../database/GuildConfigSchema');
const ReactionRole = require('../database/ReactionRoleSchema');
const { invalidateGuildConfig } = require('../utils/guildConfigCache');
const { buildMenuEmbed } = require('../utils/reactionRoleManager');
const logger = require('../utils/logger');

async function scrubConfig(role) {
    const cfg = await GuildConfig.findOne({ guildId: role.guild.id });
    if (!cfg) return;
    let changed = false;

    const selfBefore = cfg.selfRoles.length;
    cfg.selfRoles = cfg.selfRoles.filter(r => r.roleId !== role.id);
    if (cfg.selfRoles.length !== selfBefore) changed = true;

    if (cfg.verifyRoleId === role.id) { cfg.verifyRoleId = null; changed = true; }

    if (changed) {
        await cfg.save();
        invalidateGuildConfig(role.guild.id);
        logger.info(`[ROLES] Scrubbed deleted role ${role.id} from ${role.guild.id} config.`);
    }
}

// Reaction-role menus point at roles too. Leaving a dead pairing in place means
// members react and silently get nothing.
async function scrubMenus(role) {
    const filter = { guildId: role.guild.id, 'pairs.roleId': role.id };
    const menus = await ReactionRole.find(filter).lean();
    if (!menus.length) return;
    await ReactionRole.updateMany(filter, { $pull: { pairs: { roleId: role.id } } });
    logger.info(`[ROLES] Removed deleted role ${role.id} from ${menus.length} reaction-role menu(s).`);

    // The posted menus still list the role until they are redrawn.
    for (const menu of menus) {
        const embed = buildMenuEmbed({ ...menu, pairs: menu.pairs.filter(p => p.roleId !== role.id) });
        const channel = role.guild.channels.cache.get(menu.channelId);
        await channel?.messages.fetch(menu.messageId)
            .then(msg => msg.edit({ embeds: [embed] }))
            .catch(err => logger.warn(`[ROLES] Could not redraw reaction-role menu ${menu.messageId}: ${err.message}`));
    }
}

// When a role is deleted in Discord, scrub every reference to it from the guild
// config so the self-assign menu and feature pings never point at a dead role.
module.exports = {
    name: 'roleDelete',
    async execute(role) {
        try {
            await scrubConfig(role);
            await scrubMenus(role);
        } catch (err) {
            logger.error('roleDelete cleanup failed:', err);
        }
    },
};
