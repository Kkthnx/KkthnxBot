/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// The welcome copy from the server plan, shared by the join DM and the
// welcome channel post.

const { BRAND } = require('./brand');

/** Mentions a channel by name when it exists, so the text links straight to it. */
function channelRef(guild, name) {
    const channel = guild.channels.cache.find(c => c.name === name);
    return channel ? `<#${channel.id}>` : `#${name}`;
}

/**
 * Where to ask for help. Servers split by flavor get both channels, one shared
 * help channel gets that one. Naming a channel the server does not have printed
 * a dead "#help-retail" for every new member.
 */
function helpChannels(guild) {
    const has = name => Boolean(guild.channels.cache.find(ch => ch.name === name));
    const split = ['help-retail', 'help-forever'].filter(has);
    if (split.length) return split.map(name => channelRef(guild, name)).join(' or ');
    return channelRef(guild, 'help');
}

/**
 * The plan's welcome copy, with live channel links. With the rules gate on, new
 * members cannot post until they agree, so that step comes first.
 */
function welcomeText(guild, { gate = false } = {}) {
    const c = name => channelRef(guild, name);
    const lines = [`This is the support and community home for ${BRAND.community}.`, ''];
    if (gate) lines.push(`First, read ${c('rules')} and press **I agree** to unlock posting.`, '');
    lines.push(
        `New here? Start in ${c('get-started')} for the 3-step install. Need help? Open a ticket in ${c('create-ticket')} or ask in ${helpChannels(guild)}. Want to show off your setup? Post it in ${c('show-your-ui')}.`,
        '',
        `Free forever. If it saved you time, you can chip in. The links are in ${c('downloads')}.`,
    );
    return lines.join('\n');
}

module.exports = { welcomeText, channelRef, helpChannels };
