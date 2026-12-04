/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { EmbedBuilder } = require('discord.js');
const ReactionRole = require('../database/ReactionRoleSchema');
const { PALETTE, footerFor } = require('./brand');
const { isSelfAssignable } = require('./roleSafety');
const logger = require('./logger');

// In-memory set of message IDs that are reaction-role menus. Reactions fire a
// lot, so this lets the handler skip a DB lookup for the vast majority of
// reactions that aren't on a menu. Loaded once on startup, kept in sync as
// menus are created.
const menuMessageIds = new Set();

// The cache loads once, at startup. A database that was not reachable then
// left it empty, and every menu ignored reactions until the next restart, so a
// failed load keeps retrying until one succeeds.
const LOAD_RETRY_MS = 60 * 1000;
let retryTimer = null;

async function loadMenuCache() {
    try {
        const docs = await ReactionRole.find({}, { messageId: 1 }).lean();
        menuMessageIds.clear();
        for (const d of docs) menuMessageIds.add(d.messageId);
        logger.info(`[REACTIONROLE] Cached ${menuMessageIds.size} menu message(s).`);
        return true;
    } catch (err) {
        logger.error(`[REACTIONROLE] Failed to load menu cache, retrying in ${LOAD_RETRY_MS / 1000}s:`, err);
        if (!retryTimer) {
            retryTimer = setTimeout(() => {
                retryTimer = null;
                loadMenuCache();
            }, LOAD_RETRY_MS);
            retryTimer.unref?.();
        }
        return false;
    }
}

function trackMenu(messageId) {
    menuMessageIds.add(messageId);
}

// Drop a deleted menu from the cache so its reactions stop being considered.
function untrackMenu(messageId) {
    menuMessageIds.delete(messageId);
}

// The stable identity of an emoji: the custom-emoji id if present, else the
// unicode character. Used both to store pairs and to match live reactions.
function emojiKeyFromReaction(emoji) {
    return emoji.id || emoji.name;
}

// Parse a slash-command emoji string into { key, display }. Accepts a unicode
// emoji or a custom emoji like <:name:123> / <a:name:123>.
function parseEmojiInput(input) {
    const custom = String(input).trim().match(/^<(a)?:(\w+):(\d+)>$/);
    if (custom) {
        return { key: custom[3], display: input.trim(), reactable: input.trim() };
    }
    const char = String(input).trim();
    return { key: char, display: char, reactable: char };
}

function buildMenuEmbed(doc) {
    const lines = doc.pairs.length
        ? doc.pairs.map(p => `${p.label} for <@&${p.roleId}>`).join('\n')
        : '_No roles yet. A manager can add some with /reactionrole add._';
    return new EmbedBuilder()
        .setColor(PALETTE.accent)
        .setTitle(doc.title)
        .setDescription(`${doc.description ? `${doc.description}\n\n` : ''}${lines}`)
        .setFooter({ text: footerFor('React to get a role') });
}

// Adds or removes the mapped role when a member reacts on a menu message.
async function handleReactionRole(reaction, user, add) {
    try {
        const message = reaction.message;
        // Fast path: skip anything that isn't a known menu without touching
        // the DB. Partial messages still carry their id, so this is safe.
        if (!menuMessageIds.has(message.id)) return;

        if (reaction.partial) { try { await reaction.fetch(); } catch { return; } }
        if (!message?.guild) return;

        const doc = await ReactionRole.findOne({ messageId: message.id });
        if (!doc) return;

        const key = emojiKeyFromReaction(reaction.emoji);
        const pair = doc.pairs.find(p => p.emoji === key);
        if (!pair) return;

        const member = await message.guild.members.fetch(user.id).catch(() => null);
        if (!member) return;

        const role = message.guild.roles.cache.get(pair.roleId);
        if (!role) return;
        // Can't touch a role above the bot's own highest role.
        if (role.position >= message.guild.members.me.roles.highest.position) return;

        // Handing out is checked again here, since a role's permissions can
        // change after it went on the menu. Taking a role off is always fine.
        if (add) {
            if (!isSelfAssignable(role, message.guild)) {
                logger.warn(`[REACTIONROLE] Refused to give ${role.id}: it has staff permissions or cannot be self-assigned.`);
                return;
            }
            await member.roles.add(role).catch(() => {});
        } else {
            await member.roles.remove(role).catch(() => {});
        }
    } catch (err) {
        logger.error('[REACTIONROLE] handler failed:', err);
    }
}

module.exports = {
    handleReactionRole,
    buildMenuEmbed,
    parseEmojiInput,
    emojiKeyFromReaction,
    loadMenuCache,
    trackMenu,
    untrackMenu,
};
