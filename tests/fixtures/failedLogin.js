/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Preloaded into a child process by loginFailure.test.js: the login fails the
// way it does with no DNS, and nothing touches the network.
const { Client } = require('discord.js');
const mongoose = require('mongoose');

mongoose.connect = async () => mongoose;
Client.prototype.login = async function login() {
    await this.destroy();
    throw new Error('getaddrinfo ENOTFOUND discord.com');
};
