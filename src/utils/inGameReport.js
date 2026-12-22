/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Reads the report that KkthnxUI's own bug form (/kkbug in game) puts together.
// Both addons write the same headings and stamp their version and the client
// build, so a pasted one already holds everything the wizard would ask for.
// The layout comes from Module:Compose in Modules/Misc/BugReport.lua.

const HEADINGS = {
    'what happened': 'summary',
    'steps to reproduce': 'steps',
    'what you expected': 'expected',
    'error text': 'luaError',
    screenshots: 'screenshots',
    'your setup': 'setup',
    'anything else': 'context',
};
const HEADING_RE = /^\s*\*\*([^*]+)\*\*\s*$/;
const ADDON_RE = /^-\s*KkthnxUI( Forever)?:\s*(\S+)\s*(\(build [^)]+\))?/mi;
// Anyone can post text shaped like a report, so none of these may backtrack
// over a long run of spaces, and the setup block is cut before they run.
const SETUP_MAX = 600;
const FOREVER_GAME_RE = /^-\s*Game:\s*WoW Forever[ \t]+(\S+(?:[ \t]+build[ \t]+\S+)?)/mi;
const RETAIL_GAME_RE = /^-\s*Game:\s*(\S+)\s*\([^)]*\)\s*(\S+)\s*$/mi;
const LOCALE_RE = /^-\s*Locale:\s*(\w+)/mi;
const ALONE_RE = /^-\s*Bug still happens with only .*:\s*(yes|no)\s*$/mi;
const BLANK = '_(not provided)_';

function sections(text) {
    const out = {};
    let current = null;
    for (const line of String(text || '').split(/\r?\n/)) {
        const m = HEADING_RE.exec(line);
        const key = m && HEADINGS[m[1].trim().toLowerCase()];
        if (key) {
            current = key;
            out[current] = [];
        } else if (current) {
            out[current].push(line);
        }
    }
    return Object.fromEntries(Object.entries(out).map(([k, lines]) => {
        const body = lines.join('\n').trim();
        return [k, body === BLANK ? '' : body];
    }));
}

/**
 * The report in a pasted text, or null when it is not one, says nothing about
 * what happened, or comes from a client that is not supported.
 */
function parseInGameReport(text) {
    const s = sections(text);
    if (!s.summary || !s.setup) return null;
    s.setup = s.setup.slice(0, SETUP_MAX);
    const addon = ADDON_RE.exec(s.setup);
    if (!addon) return null;

    const flavor = addon[1] ? 'forever' : 'retail';
    const game = (flavor === 'forever' ? FOREVER_GAME_RE : RETAIL_GAME_RE).exec(s.setup);
    if (flavor === 'retail' && game && game[2].toLowerCase() !== 'retail') return null;

    const locale = LOCALE_RE.exec(s.setup);
    const alone = ALONE_RE.exec(s.setup);
    return {
        flavor,
        addonVersion: [addon[2], addon[3]].filter(Boolean).join(' '),
        gameVersion: game ? game[1] : '',
        summary: s.summary,
        steps: s.steps || '',
        expected: s.expected || '',
        luaError: s.luaError || '',
        context: s.context || '',
        setup: [
            locale && `Locale ${locale[1]}`,
            alone && `Happens with only this addon enabled: ${alone[1].toLowerCase()}`,
        ].filter(Boolean).join('. '),
    };
}

module.exports = { parseInGameReport };
