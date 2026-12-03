/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const crypto = require('crypto');
const { REST, Routes } = require('discord.js');
const logger = require('./logger');
const config = require('../../config.json');
const BotState = require('../database/BotStateSchema');

const REGISTER_MIN_INTERVAL_MS = (config.tuning && config.tuning.commandRegisterMinIntervalMs) || 60 * 60 * 1000;

/** Stable fingerprint of the command definitions being registered. */
function commandHash(body) {
    return crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

/**
 * Whether this boot can skip registering. Only a recent registration of the
 * same commands counts: a deploy that adds or changes a command used to wait
 * out the whole interval before Discord saw it.
 */
function shouldSkipRegister(state, hash, now = Date.now()) {
    if (!state || !state.lastCommandRegisterAt) return false;
    if (state.lastCommandHash !== hash) return false;
    return now - new Date(state.lastCommandRegisterAt).getTime() < REGISTER_MIN_INTERVAL_MS;
}

/**
 * Registers all loaded slash commands to the configured guild. Called on
 * startup (see events/ready.js) so commands are always in sync with the code ,
 * no need to remember `npm run deploy`. Guild commands update instantly.
 */
async function registerGuildCommands(client) {
    const guildId = process.env.GUILD_ID;
    if (!guildId) {
        logger.warn('[DEPLOY] GUILD_ID not set, skipping auto command registration.');
        return;
    }

    const body = [...client.commands.values()].map(cmd => cmd.data.toJSON());
    const hash = commandHash(body);
    const clientId = process.env.CLIENT_ID || client.user.id;

    // Skip when a recent boot already registered these same commands. In a
    // crash loop, shard 0 respawning every minute would burn the
    // command-registration rate limit and slow recovery; the timestamp and
    // hash persist across restarts in BotState.
    try {
        const state = await BotState.findOne({ guildId }, { lastCommandRegisterAt: 1, lastCommandHash: 1 }).lean();
        if (shouldSkipRegister(state, hash)) {
            const minutes = Math.round((Date.now() - new Date(state.lastCommandRegisterAt).getTime()) / 60000);
            logger.info(`[DEPLOY] Same commands registered ${minutes}m ago, skipping re-register.`);
            return;
        }
    } catch (err) {
        logger.warn('[DEPLOY] Could not read last registration time, registering anyway:', err.message);
    }

    const rest = new REST().setToken(process.env.TOKEN);

    try {
        const data = await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
        logger.info(`[DEPLOY] Auto-registered ${data.length} guild command(s).`);
        await BotState.findOneAndUpdate(
            { guildId },
            { lastCommandRegisterAt: new Date(), lastCommandHash: hash },
            { upsert: true }
        ).catch(err => logger.warn('[DEPLOY] Could not record registration time:', err.message));
    } catch (err) {
        logger.error('[DEPLOY] Auto command registration failed:', err);
    }
}

module.exports = { registerGuildCommands, commandHash, shouldSkipRegister };
