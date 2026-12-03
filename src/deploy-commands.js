/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env'), quiet: true }); // Adjust path if you run from root
const { REST, Routes } = require('discord.js');
const fs = require('fs');
const path = require('path');
const logger = require('./utils/logger');

const commands = [];
const foldersPath = path.join(__dirname, 'commands');

function gatherCommandFiles(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            gatherCommandFiles(fullPath);
            continue;
        }
        if (entry.isFile() && entry.name.endsWith('.js')) {
            const command = require(fullPath);
            if ('data' in command && 'execute' in command) {
                commands.push(command.data.toJSON());
            } else {
                logger.warn(`The command at ${fullPath} is missing a required "data" or "execute" property.`);
            }
        }
    }
}

gatherCommandFiles(foldersPath);

// Without these the PUT goes to an "undefined" route and fails with a vague 404.
const missingEnv = ['TOKEN', 'CLIENT_ID', 'GUILD_ID'].filter(name => !process.env[name]);
if (missingEnv.length > 0) {
    logger.error(`Missing required environment variable(s): ${missingEnv.join(', ')}. Fill them in .env.`);
    process.exit(1);
}

// Construct and prepare an instance of the REST module
const rest = new REST().setToken(process.env.TOKEN);

// Deploy your commands (guild-specific = instant, global = up to 1hr)
(async () => {
    try {
        logger.info(`Started refreshing ${commands.length} application (/) commands.`);
        const data = await rest.put(
            Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
            { body: commands },
        );
        logger.info(`Successfully reloaded ${data.length} application (/) commands.`);
    } catch (error) {
        logger.error('Failed to deploy commands:', error);
    }
})();