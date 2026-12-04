/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { createLogger, format, transports } = require('winston');

// The key winston keeps extra log arguments under (triple-beam's SPLAT).
const SPLAT = Symbol.for('splat');

// Pull the shard id (set by discord.js ShardingManager) so distributed logs
// can be traced back to the process that produced them.
const shardId = process.env.SHARDS ?? process.env.SHARD_ID ?? '0';

// Mask the bot token (and other obvious secrets) in any logged string so it
// can never leak to stdout, files, or an external log aggregator.
const redactSecrets = format((info) => {
    // Every credential the bot holds. A GitHub API error, for example, can
    // echo the request body straight back into the log line.
    const secrets = [
        [process.env.TOKEN, '[REDACTED_TOKEN]'],
        [process.env.MONGO_URI, '[REDACTED_MONGO_URI]'],
        [process.env.GITHUB_TOKEN, '[REDACTED_GITHUB_TOKEN]'],
    ];

    const scrub = (value) => {
        if (typeof value !== 'string') return value;
        let out = value;
        for (const [secret, mask] of secrets) {
            if (secret) out = out.split(secret).join(mask);
        }
        return out;
    };

    info.message = scrub(info.message);
    if (info.stack) info.stack = scrub(info.stack);
    return info;
});

// Winston keeps only an object second argument. A string one, as in
// logger.warn('Lookup failed:', err.message), was dropped without a trace, and
// an Error after a string was lost the same way. This folds them into the
// message so every call style prints what it was given.
const joinExtras = format((info) => {
    const extras = info[SPLAT];
    if (!Array.isArray(extras) || extras.length === 0) return info;
    // Winston already merged a leading object (an Error included) into info.
    const first = extras[0];
    const start = first !== null && typeof first === 'object' ? 1 : 0;
    for (const extra of extras.slice(start)) {
        if (extra instanceof Error) {
            info.message = `${info.message} ${extra.message}`;
            if (!info.stack) info.stack = extra.stack;
        } else if (extra === null || typeof extra !== 'object') {
            info.message = `${info.message} ${String(extra)}`;
        }
    }
    return info;
});

/**
 * One readable block for a log entry. The stack used to replace the message,
 * so the label a call gave ("[TICKET] Transcript for #4 failed:") vanished
 * whenever an Error came with it. The stack stays for its error type and frames.
 */
function renderEntry({ message, stack }) {
    const text = String(message ?? '');
    if (!stack) return text;
    const head = String(stack).split('\n    at ')[0];
    return head.includes(text) ? String(stack) : `${text}\n${stack}`;
}

const isProduction = process.env.NODE_ENV === 'production';

const logger = createLogger({
    level: process.env.LOG_LEVEL || 'info',
    defaultMeta: { shard: shardId },
    format: format.combine(
        joinExtras(),
        redactSecrets(),
        format.timestamp(),
        format.errors({ stack: true }),
        // JSON in production for log aggregators; human-readable locally.
        isProduction
            ? format.json()
            : format.printf(({ level, message, timestamp, stack, shard }) =>
                `${timestamp} [shard:${shard}] ${level}: ${renderEntry({ message, stack })}`)
    ),
    transports: [new transports.Console()],
});

module.exports = logger;
module.exports.renderEntry = renderEntry;
