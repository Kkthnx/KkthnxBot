/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { getAuditChannel, postAudit } = require('../utils/auditLog');
const { evaluateContentFilter, enforceContentFilter, checkEditedLinks } = require('../utils/autoMod');
const { getGuildConfig } = require('../utils/guildConfigCache');
const logger = require('../utils/logger');

function clip(text) {
    return text || '_(empty)_';
}

// Logs message edits to the guild's mod-log channel for audit trails.
module.exports = {
    name: 'messageUpdate',
    async execute(oldMessage, newMessage) {
        try {
            if (!newMessage.guild) return;
            if (newMessage.author?.bot) return;
            // Only content edits matter. Embed unfurls fire this too, and with a
            // cached original that is easy to tell apart.
            if (!oldMessage.partial && oldMessage.content === newMessage.content) return;

            // Pinning a message or starting a thread on it fires this as well. With
            // an uncached original the check above can't tell, but Discord only
            // stamps an edit time on a real edit. Without this, pinning an old
            // post could delete it and warn its author.
            if (oldMessage.partial && !newMessage.editedTimestamp) return;

            // Run the word filter and the link checks on the edit. Without this,
            // posting something clean and editing it into a slur or a scam link
            // walked straight past both. An uncached original (older than the
            // message cache, or from before a restart) is checked too, since we
            // can't tell what the edit changed, and those are exactly the
            // old posts someone would edit to slip past the filter.
            if (!newMessage.partial && newMessage.author && typeof newMessage.content === 'string') {
                const guildConfig = await getGuildConfig(newMessage.guild.id) || {};
                const violation = evaluateContentFilter(newMessage, guildConfig);
                if (violation) await enforceContentFilter(newMessage, violation, guildConfig);
                else await checkEditedLinks(newMessage, guildConfig);
            }

            // Skip the audit entry for uncached originals so we don't log false
            // edits when Discord adds embed unfurls to old messages we never had
            // content for.
            if (oldMessage.partial) return;

            const channel = await getAuditChannel(newMessage.guild);
            if (!channel) return;

            const who = newMessage.author ? `${newMessage.author.tag} (${newMessage.author.id})` : 'Unknown';
            await postAudit(newMessage.guild, {
                title: 'MESSAGE_EDITED',
                color: 'hype',
                description: `In ${newMessage.channel}, [jump](${newMessage.url})`,
                fields: [
                    { name: 'Author', value: who },
                    { name: 'Before', value: clip(oldMessage.content) },
                    { name: 'After', value: clip(newMessage.content) },
                ],
            }, channel);
        } catch (err) {
            logger.error('messageUpdate audit log failed:', err);
        }
    },
};
