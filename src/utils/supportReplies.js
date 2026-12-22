/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Embeds for the support layer's release commands. Kept apart from the
// commands so the formatting can be tested without Discord or the network.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { brandedEmbed, COLORS } = require('./brand');
const { supportSettings } = require('./features');
const { trimNotes } = require('./githubReleases');
const { LIMITS } = require('./embedText');

function releasesPage(repo) {
    return `https://github.com/${repo}/releases`;
}

function linkLines(release, settings) {
    const lines = [`[CurseForge](${settings.curseforgeUrl})`, `[GitHub releases](${releasesPage(settings.repo)})`];
    if (release && release.zipUrl) lines.push(`[Direct zip](${release.zipUrl})`);
    return lines.join(' · ');
}

function unixTime(date) {
    return date instanceof Date && !Number.isNaN(date.getTime()) ? Math.floor(date.getTime() / 1000) : null;
}

/** /version and /download: the current release with where to get it. */
function buildReleaseEmbed(release, settings = supportSettings()) {
    const embed = brandedEmbed({ color: COLORS.primary, footer: settings.productName })
        .setTitle(`${settings.productName} ${release.tag}`)
        .setURL(release.url || releasesPage(settings.repo));
    const ts = unixTime(release.publishedAt);
    const lines = [];
    if (ts) lines.push(`Released <t:${ts}:D> (<t:${ts}:R>)`);
    // Retail and Forever are separate downloads that share a folder name, so
    // say which game this one is for.
    if (settings.label) lines.push(`For WoW ${settings.label}.`);
    lines.push(linkLines(release, settings));
    embed.setDescription(lines.join('\n'));
    return embed;
}

/** Shown when GitHub cannot be reached, so the member still gets the links. */
function buildFallbackEmbed(settings = supportSettings()) {
    return brandedEmbed({ color: COLORS.neutral, footer: settings.productName })
        .setTitle(`Download ${settings.productName}`)
        .setDescription(`Release info is unavailable right now. The links still work.\n${linkLines(null, settings)}`);
}

/**
 * /changelog: notes for one or more releases, newest first. `budget` caps the
 * notes, since all embeds in one message share a 6000 character limit.
 */
function buildChangelogEmbed(releases, settings = supportSettings(), budget = LIMITS.description) {
    const embed = brandedEmbed({ color: COLORS.accent, footer: settings.productName })
        .setTitle(`${settings.productName} changelog`)
        .setURL(releasesPage(settings.repo));

    if (releases.length === 1) {
        const [r] = releases;
        embed.setTitle(`${settings.productName} ${r.tag} changelog`).setURL(r.url || releasesPage(settings.repo));
        embed.setDescription(trimNotes(r.body, Math.min(budget, LIMITS.description)) || 'No notes were published for this release.');
        return embed;
    }

    // Field values cap at 1024 characters, and all fields share the embed total.
    const perField = Math.min(LIMITS.fieldValue, Math.floor(Math.min(budget, 4000) / releases.length));
    for (const r of releases) {
        const ts = unixTime(r.publishedAt);
        const label = `${r.tag}${r.prerelease ? ' (beta)' : ''}${ts ? `, <t:${ts}:D>` : ''}`;
        embed.addFields({ name: label.slice(0, LIMITS.fieldName), value: trimNotes(r.body, perField) || 'No notes.' });
    }
    return embed;
}

// Long enough for the highlights. The rest is one button away on GitHub.
const ANNOUNCE_NOTES_MAX = 1500;

/**
 * Release notes without what the announcement already says. The packager starts
 * them with the addon name, a dated version heading and compare links, and a
 * changelog file can hold older versions below the new one.
 */
function announcementNotes(body, tag) {
    const kept = [];
    for (const line of String(body || '').replace(/\r\n/g, '\n').split('\n')) {
        const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
        if (!heading) {
            if (!/^\[(?:Full Changelog|Previous Releases)\]\(/i.test(line)) kept.push(line.trimEnd());
            continue;
        }
        const text = heading[2].replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
        const version = heading[1].length <= 2 && /\bv?(\d+\.\d+(?:\.\d+)?\S*)/i.exec(text);
        if (version) {
            if (version[1] !== tag.replace(/^v/i, '') && kept.some(l => l)) break;
            continue;
        }
        if (heading[1].length === 1 && !kept.some(l => l)) continue; // the addon's name
        const plain = text.replace(/\*\*/g, '');
        kept.push(heading[1].length <= 2 ? `### ${plain}` : `**${plain}**`);
    }
    const notes = kept.join('\n')
        .replace(/^(### .+|\*\*.+\*\*)\n\n+/gm, '$1\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (notes.length <= ANNOUNCE_NOTES_MAX) return notes;
    // A heading with nothing under it says nothing, so it goes with the cut.
    const cut = trimNotes(notes, ANNOUNCE_NOTES_MAX).replace(/\n…$/, '').replace(/(?:\n+(?:### .+|\*\*[^\n]+\*\*))+$/, '');
    return `${cut}\n\n*The full list is on GitHub.*`;
}

/** The post for a new release: what came out, what changed, and where to get it. */
function buildReleaseAnnouncement(release, settings) {
    const version = release.tag.replace(/^v/i, '');
    const embed = brandedEmbed({ color: release.prerelease ? COLORS.hype : COLORS.primary, footer: settings.productName })
        .setTitle(`${settings.productName} ${version}`)
        .setURL(release.url || releasesPage(settings.repo))
        .setDescription([
            `A new ${release.prerelease ? '**beta**' : 'version'} for **WoW ${settings.label}** is available.`,
            announcementNotes(release.body, release.tag),
        ].filter(Boolean).join('\n\n'));
    if (unixTime(release.publishedAt)) embed.setTimestamp(release.publishedAt);

    const link = (label, url) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);
    const row = new ActionRowBuilder().addComponents(
        link('Download on CurseForge', settings.curseforgeUrl),
        link('View on GitHub', release.url || releasesPage(settings.repo)),
    );
    return { embeds: [embed], components: [row] };
}

module.exports = { buildReleaseAnnouncement, announcementNotes, buildReleaseEmbed, buildFallbackEmbed, buildChangelogEmbed, releasesPage };
