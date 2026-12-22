/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Expanded Filter Definitions using word boundaries to prevent false positives (e.g., 'spice' triggering 'spic')
const politicalRegex = /\b(trump|biden|obama|hillary|kamala|pelosi|mcconnell|democrat|republican|libtard|conservatard|maga|antifa|qanon|alt-right|proud boys|leftist|right-wing|fascist|marxist)\b/i;

// Slurs with their plural and "-ed" forms, since \bword\b let every plural
// through. The boundaries are spelled out because \b counts "_" as a letter, so
// _word_ (italics in Discord) hid it, and counts "é" as a gap, so French
// "retardé" was flagged. Maine coons and a chink in the armor are ordinary talk
// on a gaming server.
const SLURS = [
    'nigg(?:er|a)s?', 'n1gg(?:er|a)s?', 'niggaz', 'nibbas?', 'faggots?', 'fags?', 'trann(?:y|ys|ies)', 'shemales?', 'dykes?',
    'chinks?(?!\\s+in\\s+(?:\\S+\\s+){1,3}armou?r)', 'gooks?', 'zipperheads?', 'spics?', 'wetbacks?', 'beaners?', 'kikes?', 'kykes?',
    'towelheads?', 'camel jockeys?', 'sand niggers?', 'porch monkeys?', 'jigaboos?', '(?<!maine[ -])coons?', 'retard(?:s|ed)?',
];
const racistRegex = new RegExp(`(?<![\\p{L}\\p{N}])(?:${SLURS.join('|')})(?![\\p{L}\\p{N}])`, 'iu');

const analRegex = /\banal\b/i;

// Regex matching Chinese Hanzi, Japanese Kanji/Kana, and Korean Hangul. The
// lookahead skips the kana that kaomoji are drawn with: Discord's own /shrug
// and /unflip use them, and a new member was warned for shrugging. Real
// Japanese text always carries other characters too.
const cjkRegex = /(?![ツッシノヽヾヮ・ー])[\u2E80-\u2FD5\u3190-\u319f\u3400-\u4DBF\u4E00-\u9FCC\uF900-\uFAAD\u3041-\u3096\u30A0-\u30FF\uAC00-\uD7AF\u1100-\u11FF]/;

const clapbacks = [
    "Nice try, {user}, but we don't do that here. Go back to Twitter! 🤡",
    "Did you really think that was gonna work, {user}? Straight to the shadow realm. 🔨",
    "{user} just tried to bypass the filter. Everyone point and laugh! 🫵😂",
    "Mods, twist {user}'s testicles counter-clockwise. 🧙‍♂️",
    "We caught that in 4K, {user}. Not in this server. 📸",
    "Yikes, {user}... maybe take a walk outside? 🌿",
    "{user}'s message was so bad it made the auto-mod throw up. 🤮",
    "Error 404: Braincells not found for {user}. 🤖"
];

function checkMessage(content) {
    // Slurs with a zero-width space slipped between letters, or Cyrillic
    // lookalikes swapped in, sail past word-boundary matching on the raw text.
    // Normalizing folds the lookalikes back to ASCII and removes the accents and
    // invisible joiners, so test both forms: raw first (preserves existing
    // behavior), then normalized to close the trivial bypass.
    const normalized = normalizeForFilter(content);
    return checkRaw(content) || (normalized !== content ? checkRaw(normalized) : null);
}

// NFKD compatibility decomposition (fullwidth and lookalike letters fold to
// their ASCII forms, accents split off their letter), then strip the accents,
// zero-width and other format characters. \p{M} and \p{Cf} need the u flag.
// Hangul and kana split too, but into characters the CJK check still matches.
// NFKD does not fold cross-script lookalikes (a Cyrillic "е" is a different
// letter, not a compatibility variant), so the targeted map below covers the
// most abused Cyrillic/Greek twins by hand. This is a subset, not the full
// Unicode confusables table: enough to close the easy bypass.
const CONFUSABLES = new Map(Object.entries({
    '\u0430': 'a', '\u0410': 'A', // Cyrillic a
    '\u0435': 'e', '\u0415': 'E', // Cyrillic ie
    '\u043e': 'o', '\u041e': 'O', // Cyrillic o
    '\u0440': 'p', '\u0420': 'P', // Cyrillic er
    '\u0441': 'c', '\u0421': 'C', // Cyrillic es
    '\u0445': 'x', '\u0425': 'X', // Cyrillic ha
    '\u0456': 'i', '\u0406': 'I', // Cyrillic dotted i
    '\u0458': 'j', '\u0408': 'J', // Cyrillic je
    '\u0455': 's', '\u0405': 'S', // Cyrillic dze
    '\u043a': 'k', '\u041a': 'K', // Cyrillic ka
    '\u043c': 'm', '\u041c': 'M', // Cyrillic em
    '\u043d': 'h', '\u041d': 'H', // Cyrillic en
    '\u03bf': 'o', '\u03cc': 'o', // Greek omicron
    '\u03c1': 'p', '\u03f1': 'p', // Greek rho
    '\u03b5': 'e', '\u03ad': 'e', // Greek epsilon
    '\u03b9': 'i', '\u03af': 'i', // Greek iota
    '\u03ba': 'k', // Greek kappa
    '\u03bd': 'v', // Greek nu
    '\u03c7': 'x', // Greek chi
    '\u03c4': 't', // Greek tau
}));
const CONFUSABLE_RE = new RegExp(`[${[...CONFUSABLES.keys()].join('')}]`, 'g');

function normalizeForFilter(content) {
    return String(content || '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .replace(CONFUSABLE_RE, ch => CONFUSABLES.get(ch))
        .replace(/[\u200b-\u200d\uFEFF]/g, '')
        .replace(/\p{Cf}/gu, '');
}

function checkRaw(content) {
    // Slurs first. A message carrying a slur and a politician's name used to
    // stop at the politics check, so it got the quiet notice and its
    // infraction was recorded under the milder category.
    if (racistRegex.test(content)) {
        return 'Racism/Slurs';
    }

    // Check Politics
    if (politicalRegex.test(content)) {
        return 'American Politics';
    }

    // Check Anal Spam
    if (analRegex.test(content)) {
        return '"Anal" Spammer';
    }

    // Check CJK
    if (cjkRegex.test(content)) {
        return 'Chinese/Korean/Japanese Characters';
    }

    return null;
}

function getRandomClapback(userMention) {
    const index = Math.floor(Math.random() * clapbacks.length);
    return clapbacks[index].replace('{user}', userMention);
}

module.exports = {
    checkMessage,
    normalizeForFilter,
    getRandomClapback
};
