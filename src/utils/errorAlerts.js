/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const TransportStream = require('winston-transport');
const { EmbedBuilder } = require('discord.js');
const logger = require('./logger');
const { renderEntry } = logger;

// A winston transport that forwards error-level logs to a Discord channel, so
// problems surface where you'll see them instead of only in the console.
// Throttled to avoid spamming the channel during an error storm.
class DiscordErrorTransport extends TransportStream {
    constructor(opts) {
        super(opts);
        this.client = opts.client;
        this.channelId = opts.channelId;
        this.lastSent = 0;
        this.throttleMs = opts.throttleMs ?? 5000;
        // Errors that landed inside the throttle window. They used to vanish
        // without a trace, so a storm looked like a single error.
        this.suppressed = 0;
    }

    log(info, callback) {
        setImmediate(() => this.emit('logged', info));

        if (info.level === 'error') {
            const now = Date.now();
            if (now - this.lastSent < this.throttleMs) {
                this.suppressed += 1;
            } else {
                this.lastSent = now;
                const skipped = this.suppressed;
                this.suppressed = 0;
                const channel = this.client.channels.cache.get(this.channelId);
                if (channel) {
                    // A fence inside the text would end the code block early.
                    const body = (renderEntry(info) || 'Unknown error').replace(/```/g, "'''").slice(0, 1800);
                    const embed = new EmbedBuilder()
                        .setColor(0xff6b6b)
                        .setTitle('⚠️ Bot Error')
                        .setDescription('```\n' + body + '\n```')
                        .setFooter({ text: `Shard ${info.shard ?? 0}${skipped ? `, ${skipped} more error${skipped === 1 ? '' : 's'} since the last alert, see the log` : ''}` })
                        .setTimestamp();
                    channel.send({ embeds: [embed] }).catch(() => { /* never let alerting throw */ });
                }
            }
        }
        callback();
    }
}

/**
 * Attaches the Discord error transport if ERROR_CHANNEL_ID is configured.
 */
function attachErrorAlerts(client) {
    const channelId = process.env.ERROR_CHANNEL_ID;
    if (!channelId) return;
    logger.add(new DiscordErrorTransport({ client, channelId, level: 'error' }));
    logger.info(`[ALERTS] Error alerts will be posted to channel ${channelId}.`);
}

module.exports = { attachErrorAlerts, DiscordErrorTransport };
