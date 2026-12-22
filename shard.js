/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

require('dotenv').config({ quiet: true });
const { ShardingManager } = require('discord.js');
const path = require('path');
const { backoffFor, describeSpawnError } = require('./src/utils/spawnBackoff');
const { superviseShard, READY_TIMEOUT_MS } = require('./src/utils/shardSupervisor');

// Fail here with a clear message. A shard that exits on a missing variable
// would just be respawned into the same failure.
const missingEnv = ['TOKEN', 'MONGO_URI'].filter(name => !process.env[name]);
if (missingEnv.length > 0) {
    console.error(`[SHARD] Missing required environment variable(s): ${missingEnv.join(', ')}. Copy .env.example to .env and fill them in.`);
    process.exit(1);
}

const manager = new ShardingManager(path.join(__dirname, 'src/index.js'), {
    token: process.env.TOKEN,
    // A fixed count keeps the manager from calling GET /gateway/bot just to
    // size itself. That call is the one that hit HTTP 429 on a rate-limited
    // host IP, and one shard is plenty until the bot nears 2,500 guilds. Set
    // SHARD_COUNT to a number to change it, or to 'auto' to let Discord decide.
    totalShards: process.env.SHARD_COUNT === 'auto' ? 'auto' : (Number.parseInt(process.env.SHARD_COUNT, 10) || 1),
    // superviseShard respawns, with a backoff discord.js does not have.
    respawn: false,
});

manager.on('shardCreate', shard => {
    console.log(`[SHARD] Launched shard ${shard.id}`);
    superviseShard(shard);
});

// On host stop, pass the stop on to each shard before exiting. A forked shard
// does not die with this process, so exiting alone could leave it logged in
// and skip its own shutdown (gateway close, database close). The
// respawn that a stop schedules never runs, since this process exits right after.
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        console.log(`[SHARD] ${signal} received, shutting down`);
        for (const shard of manager.shards.values()) {
            if (!shard.process) continue; // dead and waiting to be respawned
            try { shard.kill(); } catch (err) { console.error(`[SHARD] Could not stop shard ${shard.id}: ${err.message}`); }
        }
        process.exit(0);
    });
}

// Spawn with in-process backoff. Exiting on failure makes the host restart the
// container, which re-hits Discord's gateway and can escalate a temporary
// rate limit (HTTP 429) into a long crash-loop ban. Staying alive and retrying
// gently is always better than dying and being restarted. A long Retry-After
// means an IP block, and the full wait is honored (see utils/spawnBackoff.js).
async function spawnWithRetry() {
    let attempt = 0;
    for (;;) {
        try {
            const shards = await manager.spawn({ timeout: READY_TIMEOUT_MS });
            console.log(`[SHARD] Spawned ${shards.size} shard(s)`);
            return;
        } catch (err) {
            // Once a shard exists its supervisor keeps it going. Spawning again
            // here would start a duplicate.
            if (manager.shards.size > 0) {
                console.error(`[SHARD] First start did not finish (${describeSpawnError(err)}). Leave the server running, a slow shard keeps starting and a dead one is restarted.`);
                return;
            }
            attempt += 1;
            const waitMs = backoffFor(err, attempt);
            console.error(`[SHARD] Spawn attempt ${attempt} failed (${describeSpawnError(err)}), retrying in ${Math.round(waitMs / 60000)} min.`);
            await new Promise(resolve => setTimeout(resolve, waitMs));
        }
    }
}

spawnWithRetry();
