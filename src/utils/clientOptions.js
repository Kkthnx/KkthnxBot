/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// The options the bot connects with. They live here rather than in index.js,
// which logs in as soon as it loads, so tests can run real discord.js events
// through the same caches and partials.

const { ActivityType, GatewayIntentBits, Options, Partials } = require('discord.js');

const STATUS = 'Helping with KkthnxUI, try /faq';

/** @param {() => string|undefined} botUserId the bot's own user id, once it is known */
function buildClientOptions(botUserId) {
    return {
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.MessageContent,
            GatewayIntentBits.GuildMembers,
            GatewayIntentBits.GuildMessageReactions,
            // Needed for guildAuditLogEntryCreate. Not a privileged intent.
            GatewayIntentBits.GuildModeration,
        ],
        // Partials let reaction events fire for messages that aren't cached
        // (e.g. older messages), which the starboard relies on. GuildMember lets
        // guildMemberRemove fire for members the bot has not seen since it booted,
        // so a leaver's open ticket still closes after a restart.
        partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.GuildMember],
        // Sent with every connect. Setting it once after ready lost the status
        // whenever Discord made the bot start a new session.
        presence: {
            activities: [{ name: 'Custom Status', type: ActivityType.Custom, state: STATUS }],
            status: 'online',
        },
        // Bound the largest caches so long uptimes can't grow unbounded (OOM guard).
        // Reactions stay cached with their message: discord.js counts them there,
        // and with no room for them every live count reads as 0 or 1.
        makeCache: Options.cacheWithLimits({
            ...Options.DefaultMakeCacheSettings,
            MessageManager: 100,                // keep at most 100 messages per channel
            GuildInviteManager: 0,
            // Never read by the bot. The star count lives on the reaction itself.
            ReactionUserManager: 0,
            PresenceManager: 0,
            VoiceStateManager: 0,
            StageInstanceManager: 0,
            GuildScheduledEventManager: 0,
            AutoModerationRuleManager: 0,
        }),
        // Periodically reclaim memory from inactive cached objects.
        sweepers: {
            ...Options.DefaultSweeperSettings,
            messages: {
                interval: 600,                  // every 10 minutes
                lifetime: 3600,                 // drop messages older than 1 hour (so more deletes log with content)
            },
            users: {
                interval: 3600,                 // every hour
                filter: () => (user) => user.id !== botUserId(),
            },
        },
    };
}

module.exports = { buildClientOptions };
