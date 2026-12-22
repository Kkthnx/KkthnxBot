/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Compares an addon version someone typed with the published releases. Retail
// and Forever number their releases separately (11.x and 1.x), so a version
// also hints at which addon a person really runs.

const { allSupportSettings, productKey } = require('./features');
const { getLatestRelease } = require('./githubReleases');

function parseVersion(text) {
    const m = /^v?(\d{1,3})\.(\d{1,3})(?:\.(\d{1,4}))?/.exec(String(text || '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null;
}

function compareVersions(a, b) {
    for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
}

/** Whether a version sits in the release line of `latest`: its major or the one before. */
function inVersionLine(version, latest) {
    return version[0] >= Math.max(1, latest[0] - 1) && version[0] <= latest[0];
}

/**
 * The latest release of each addon. An addon whose lookup fails is left out,
 * so one missing answer never hides the other.
 * @returns {Promise<{ settings: object, release: object, version: number[] }[]>}
 */
async function latestReleases(env = process.env) {
    const found = await Promise.all(allSupportSettings(env).map(async settings => {
        const release = await getLatestRelease(settings.repo).catch(() => null);
        const version = release && parseVersion(release.tag);
        return version ? { settings, release, version } : null;
    }));
    return found.filter(Boolean);
}

/**
 * What a reported addon version says about the report.
 * @returns {null | { kind: 'outdated', latest: string } | { kind: 'other', settings: object }}
 */
function checkVersion(flavor, addonVersion, latests) {
    // People write "KkthnxUI 11.1.1" or "version 11.1.1" as often as the number.
    const m = /v?\d{1,3}\.\d{1,3}(?:\.\d{1,4})?/i.exec(String(addonVersion || ''));
    const version = m && parseVersion(m[0]);
    if (!version) return null;
    const key = productKey(flavor);
    const own = latests.find(l => l.settings.key === key);
    if (!own) return null;
    if (inVersionLine(version, own.version)) {
        return compareVersions(version, own.version) < 0 ? { kind: 'outdated', latest: own.release.tag.replace(/^v/i, '') } : null;
    }
    const other = latests.find(l => l !== own && inVersionLine(version, l.version));
    return other ? { kind: 'other', settings: other.settings } : null;
}

module.exports = { parseVersion, compareVersions, inVersionLine, latestReleases, checkVersion };
