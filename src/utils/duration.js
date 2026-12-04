/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Human-friendly duration parsing/formatting for moderation timeouts.
// Discord caps member timeouts at 28 days.
const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;
// Temp-bans longer than a year are a permanent ban with extra steps.
const MAX_TEMPBAN_MS = 365 * 24 * 60 * 60 * 1000;
// Anything parsed above this is a typo or an attempt to overflow Date, which
// tops out near 8.64e15 ms. Rejected outright rather than clamped.
const MAX_PARSE_MS = 100 * 365 * 24 * 60 * 60 * 1000;

const UNIT_MS = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
    // /ban offers "max 1y", which used to be refused as unreadable.
    y: 365 * 24 * 60 * 60 * 1000,
};

// Unit words a moderator or member might type, mapped to UNIT_MS keys.
const UNIT_ALIASES = {
    s: 's', sec: 's', secs: 's', second: 's', seconds: 's',
    m: 'm', min: 'm', mins: 'm', minute: 'm', minutes: 'm',
    h: 'h', hr: 'h', hrs: 'h', hour: 'h', hours: 'h',
    d: 'd', day: 'd', days: 'd',
    w: 'w', wk: 'w', wks: 'w', week: 'w', weeks: 'w',
    y: 'y', yr: 'y', yrs: 'y', year: 'y', years: 'y',
};
const SEPARATOR_RE = /(?:\s|,|and\b)*/y;
const PART_RE = /(\d+(?:\.\d+)?)\s*([a-z]+)/y;

/**
 * Parse a duration like "10m", "1h30m", "2 days", "1.5h" or "1h and 30m".
 *
 * The whole input has to read as amounts with known units. Picking matches out
 * of the text used to turn "1.5h" into 5 hours and "1 month" into 1 minute,
 * which for /ban meant a one-minute temp-ban. Anything it cannot read fully is
 * refused, so the member is asked again instead of getting a wrong guess.
 * @returns {number|null} milliseconds, or null if unparseable/zero.
 */
function parseDuration(input) {
    if (typeof input !== 'string') return null;
    const text = input.toLowerCase().trim();
    let total = 0;
    let parts = 0;
    let pos = 0;
    while (pos < text.length) {
        SEPARATOR_RE.lastIndex = pos;
        SEPARATOR_RE.exec(text);
        pos = SEPARATOR_RE.lastIndex;
        if (pos >= text.length) break;

        PART_RE.lastIndex = pos;
        const match = PART_RE.exec(text);
        const unit = match && UNIT_ALIASES[match[2]];
        if (!unit) return null;
        total += Number(match[1]) * UNIT_MS[unit];
        parts += 1;
        pos = PART_RE.lastIndex;
    }
    total = Math.round(total);
    return parts && total > 0 && total <= MAX_PARSE_MS ? total : null;
}

/**
 * Clamp a duration to Discord's max timeout window.
 */
function clampTimeout(ms) {
    return Math.min(ms, MAX_TIMEOUT_MS);
}

/**
 * Format milliseconds as a short readable string, e.g. "1d 2h 30m".
 */
function humanizeDuration(ms) {
    if (!ms || ms <= 0) return '0s';
    const units = [['d', UNIT_MS.d], ['h', UNIT_MS.h], ['m', UNIT_MS.m], ['s', UNIT_MS.s]];
    let remaining = ms;
    const parts = [];
    for (const [label, size] of units) {
        const value = Math.floor(remaining / size);
        if (value > 0) {
            parts.push(`${value}${label}`);
            remaining -= value * size;
        }
    }
    return parts.join(' ') || '0s';
}

module.exports = { parseDuration, clampTimeout, humanizeDuration, MAX_TIMEOUT_MS, MAX_TEMPBAN_MS };
