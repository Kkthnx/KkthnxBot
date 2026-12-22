/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Brings a dead shard back, waiting longer each time it dies before it is ready.
//
// discord.js can respawn by itself, but it does so at once and reports a failed
// respawn as an 'error' event, which takes the whole manager down when nothing
// listens. A bad token or a host with no DNS yet would then retry every second.

const { backoffFor } = require('./spawnBackoff');

// discord.js gives up on a start after 30 seconds. A shard reads over a thousand
// files before it can log in, and a slow host disk needs longer than that.
const READY_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * @param {import('discord.js').Shard} shard from a manager with respawn: false
 * @param {Pick<Console, 'log'|'warn'|'error'>} [log]
 */
function superviseShard(shard, log = console) {
    let failures = 0;
    let wasReady = false;

    shard.on('ready', () => {
        wasReady = true;
        failures = 0;
        log.log(`[SHARD] Shard ${shard.id} is ready`);
    });
    shard.on('disconnect', () => log.warn(`[SHARD] Shard ${shard.id} disconnected`));
    shard.on('reconnecting', () => log.log(`[SHARD] Shard ${shard.id} reconnecting`));
    shard.on('error', err => log.error(`[SHARD] Shard ${shard.id} error: ${err?.message ?? err}`));

    shard.on('death', (proc) => {
        // A shard that was running gets restarted at once. One that never got
        // that far will most likely fail the same way again.
        if (!wasReady) failures += 1;
        const waitMs = wasReady ? 0 : backoffFor(null, failures);
        wasReady = false;
        log.error(`[SHARD] Shard ${shard.id} died (exit ${proc?.exitCode ?? '?'}), respawning ${waitMs ? `in ${Math.round(waitMs / 60000)} min` : 'now'}`);

        setTimeout(() => {
            // Dying again lands back in this handler. A shard that is only slow
            // to get ready is still working on it, so it is left alone.
            shard.spawn(READY_TIMEOUT_MS).catch(err => log.error(`[SHARD] Shard ${shard.id} is not ready: ${err.message}`));
        }, waitMs);
    });
}

module.exports = { superviseShard, READY_TIMEOUT_MS };
