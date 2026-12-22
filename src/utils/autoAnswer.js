/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Answers plain chat in the support channels. A question that matches a saved
// FAQ entry gets that entry, and a message that reads like a bug report gets
// the Report a bug button. It stays quiet unless it is confident, answers each
// member at most once every few minutes, and never talks over staff.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const Tag = require('../database/TagSchema');
const Unanswered = require('../database/UnansweredSchema');
const { isSnowflake } = require('./snowflake');
const { parseVersion, compareVersions, inVersionLine, latestReleases } = require('./addonVersions');
const logger = require('./logger');

const BUG_START_ID = 'bug:start'; // bugReportManager ID.start, kept literal to avoid a require cycle

const MIN_LENGTH = 12;
const MAX_LENGTH = 1500;
const MIN_TAG_HITS = 2;
const SHORT_QUESTION_WORDS = 3;
const USER_COOLDOWN_MS = 10 * 60 * 1000;
const CHANNEL_COOLDOWN_MS = 60 * 1000;
const SAME_ANSWER_COOLDOWN_MS = 15 * 60 * 1000;
const TAG_CACHE_TTL_MS = 2 * 60 * 1000;
const ANSWER_MAX = 1700;

// Words that carry no meaning for matching.
const STOPWORDS = new Set(`a an and are anyone any can cant could did do does doesnt dont for from get got has have
having help how i im in into is isnt it its just know like me my need of on or please so some someone that the
then there this to try trying use using want was wasnt way what when where which why will with wont you your
kkthnxui kkthnx ui addon addons hi hey hello thanks thank`.split(/\s+/));

// Phrases that read as "something is broken", not as small talk.
const BUG_RE = new RegExp([
    String.raw`\bfound (?:a|another) bug\b`,
    String.raw`\b(?:is|are|got|it'?s|seems?|looks?) (?:bugged|broken|glitched)\b`,
    // "broke" alone is also "out of money".
    String.raw`\bbroke (?:after|since|when|with|on|in|again|my|the)\b`,
    String.raw`\bbug(?:ged)? (?:with|in|when|where)\b`,
    String.raw`\b(?:not|isn'?t|aren'?t|stopped|stop) working\b`,
    String.raw`\b(?:doesn'?t|does not|don'?t|won'?t|will not) (?:work|load|show|appear|update|save)\b`,
    String.raw`\bcan'?t (?:seem to )?(?:use|click|press|open|see|move|select|hit)\b`,
    String.raw`\bunable to (?:use|click|press|open|see|move|select)\b`,
].join('|'), 'i');

const HOW_WHERE_RE = /^(?:how|where)\b/i;
// "hey, how do i..." is as much a question as "how do i...".
const GREETING_RE = /^(?:(?:hi|hey|hello|yo|sup|guys|all|there|everyone|quick question)\b[\s,.!:]*)+/i;
const QUESTION_START_RE = /^(?:how|where|what|why|is there|can i|can you|does|do i|do you|anyone know|any way)\b/i;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Phones type curly apostrophes, and the patterns here are written with straight ones. */
function straighten(text) {
    return String(text || '').replace(/[\u2018\u2019]/g, "'");
}

/** The message without its opening greeting. */
function opening(text) {
    return String(text || '').trim().replace(GREETING_RE, '');
}

/** Folds "frames"/"frame", "moving"/"move", "installed"/"install" together. */
function stem(word) {
    let w = word.length > 3 ? word.replace(/([^s])s$/, '$1') : word;
    if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
    else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
    // "moving" is left as "mov", so "move" has to lose its e as well.
    return w.length > 3 ? w.replace(/e$/, '') : w;
}

/** Lowercase meaningful words, with simple plural and tense endings trimmed. */
function tokens(text) {
    const words = straighten(text)
        .toLowerCase()
        .replace(/<[@#&!:a-z0-9_]+>/g, ' ') // mentions, channels, custom emoji
        .replace(/`[^`]*`/g, m => m.replace(/[/`]/g, ' ')) // keep words inside code, drop the ticks
        .replace(/'/g, '')
        .split(/[^a-z0-9]+/);
    const out = new Set();
    for (const w of words) {
        if (w.length < 3 || STOPWORDS.has(w)) continue;
        out.add(stem(w));
    }
    return out;
}

const TAG_QUESTION_MAX = 150;

/**
 * The question a tag answers: its name plus its opening line or question. An
 * entry typed into /tag create is one long line, and matching on all of it
 * gave the install steps to anyone who said "game", "world" and "folder". So
 * without a clear question at the front, only the name counts.
 */
function tagQuestion(tag) {
    const content = String(tag.content || '').trim();
    const m = /^\*\*(.+?)\*\*/.exec(content) || /^([^\n?]*\?)/.exec(content) || /^([^\n]+)\n/.exec(content);
    const question = m && m[1].length <= TAG_QUESTION_MAX ? m[1].replace(/\*\*/g, '') : '';
    return `${tag.name.replace(/[-_]/g, ' ')} ${question}`;
}

function looksLikeQuestion(text) {
    const t = opening(text);
    return t.includes('?') || QUESTION_START_RE.test(t);
}

function looksLikeBug(text) {
    return BUG_RE.test(straighten(text));
}

/**
 * The best FAQ entry for a message, or null. It needs MIN_TAG_HITS shared words
 * with the entry's question and a clear lead over the runner-up, so a vague
 * message gets no answer instead of the wrong one.
 */
function matchTag(text, tags) {
    const words = tokens(text);
    if (!words.size) return null;
    let best = null;
    let second = 0;
    for (const tag of tags) {
        const q = tokens(tagQuestion(tag));
        let hits = 0;
        for (const w of q) if (words.has(w)) hits += 1;
        if (!hits) continue;
        // A short how/where question about a one-word entry ("where do I
        // download it?") counts as a full match, but only when every word in it
        // belongs to that entry, so "how do I update my discord?" stays quiet.
        const nameWords = tokens(tag.name.replace(/[-_]/g, ' '));
        if (hits < MIN_TAG_HITS && words.size <= SHORT_QUESTION_WORDS && nameWords.size === 1
            && HOW_WHERE_RE.test(opening(text))
            && [...nameWords].every(w => words.has(w))
            && [...words].every(w => q.has(w))) {
            hits = MIN_TAG_HITS;
        }
        // Share of the entry's own question that the message covered.
        const score = hits + hits / q.size;
        if (!best || score > best.score) {
            second = best ? best.score : second;
            best = { tag, hits, score };
        } else if (score > second) {
            second = score;
        }
    }
    if (!best || best.hits < MIN_TAG_HITS || best.score - second < 0.5) return null;
    return best.tag;
}

/** What to do with a message: { kind: 'faq', tag } | { kind: 'bug' } | null. */
function decide(text, tags) {
    const t = String(text || '');
    if (t.length < MIN_LENGTH || t.length > MAX_LENGTH) return null;
    if (looksLikeQuestion(t)) {
        const tag = matchTag(t, tags);
        if (tag) return { kind: 'faq', tag };
    }
    if (looksLikeBug(t)) return { kind: 'bug' };
    return null;
}

// ---------------------------------------------------------------------------
// Outdated version nudge
// ---------------------------------------------------------------------------

// The message has to name the addon, so a WoW patch number ("on 12.0.7")
// never reads as a KkthnxUI version.
const ADDON_NAMED_RE = /\bkkthnx\s*ui\b|\bkkthnx\b|\b(?:ui|addon) version\b|\bversion of (?:the )?(?:ui|addon)\b/i;
// Other editions are not supported, so a version next to their name is not
// ours to judge.
const OTHER_EDITION_RE = /\bclassic\b|\bera\b|\bcata\b|\bmists\b|\bmop\b|\bwrath\b|\btbc\b/i;
const VERSION_RE = /\bv?(\d{1,3})\.(\d{1,3})(?:\.(\d{1,4}))?\b/g;

// A number right after one of these is the WoW patch, unless the addon's own
// name comes first, as in "KkthnxUI Forever 1.1.20".
const GAME_NUMBER_RE = /\b(?:retail|patch|wow|forever|game|client)\s+(?:version\s+)?$/i;
const ADDON_NUMBER_RE = /\bkkthnx(?:\s*ui)?\s+(?:retail|forever)\s+(?:version\s+)?$/i;

/**
 * The older version a message says the member is on, or null. Only versions in
 * the addon's current major line or the one before count, so a stray number
 * like "2.5" never triggers it. A low-numbered line such as Forever's 1.x also
 * needs all three parts, because "1.1" can be a scale or a font size.
 * Someone who also names the current version is comparing the two ("broke in
 * 11.1.1, 11.1.0 was fine") and has already updated.
 */
function outdatedVersionIn(text, latestTag) {
    const t = String(text || '');
    const latest = parseVersion(latestTag);
    if (!latest || !ADDON_NAMED_RE.test(t) || OTHER_EDITION_RE.test(t)) return null;
    let old = null;
    for (const m of t.matchAll(VERSION_RE)) {
        const before = t.slice(0, m.index);
        if (GAME_NUMBER_RE.test(before) && !ADDON_NUMBER_RE.test(before)) continue;
        const v = [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
        if (!inVersionLine(v, latest) || (latest[0] < 10 && m[3] === undefined)) continue;
        const order = compareVersions(v, latest);
        if (order === 0) return null;
        if (order < 0) old ||= m[0].replace(/^v/i, '');
    }
    return old;
}

/** The addon a message is on an old version of, judged against each release line. */
function findOutdated(text, latests) {
    const t = String(text || '');
    // The game someone names goes first. The other is still tried, because
    // "takes forever to load" names no game.
    const names = l => new RegExp(`\\b${l.settings.label}\\b`, 'i').test(t);
    for (const l of [...latests].sort((a, b) => names(b) - names(a))) {
        const mentioned = outdatedVersionIn(t, l.release.tag);
        if (mentioned) return { mentioned, latest: l.release, settings: l.settings };
    }
    return null;
}

// Non-global twin for a yes/no check. Calling .test on the global VERSION_RE
// left its lastIndex past the match, and matchAll copies lastIndex, so the
// next scan started after the version and missed it.
const HAS_VERSION_RE = /\bv?\d{1,3}\.\d{1,3}(?:\.\d{1,4})?\b/;

/** Cheap check before asking GitHub for the latest release. */
function mightNameVersion(text) {
    const t = String(text || '');
    return ADDON_NAMED_RE.test(t) && HAS_VERSION_RE.test(t);
}

function channelIds(env = process.env) {
    return String(env.AUTO_ANSWER_CHANNEL_IDS || '').split(',').map(s => s.trim()).filter(isSnowflake);
}

// ---------------------------------------------------------------------------
// Rate limits, kept in memory and bounded by the sweep below
// ---------------------------------------------------------------------------

const lastByKey = new Map(); // key -> timestamp

function coolingDown(key, ms, now) {
    const at = lastByKey.get(key);
    return at !== undefined && now - at < ms;
}

function sweep(now = Date.now()) {
    for (const [k, at] of lastByKey) if (now - at >= SAME_ANSWER_COOLDOWN_MS) lastByKey.delete(k);
}

function allowed(message, answerKey, now = Date.now()) {
    sweep(now);
    return !coolingDown(`u:${message.author.id}`, USER_COOLDOWN_MS, now)
        && !coolingDown(`c:${message.channelId}`, CHANNEL_COOLDOWN_MS, now)
        && !coolingDown(`a:${message.channelId}:${answerKey}`, SAME_ANSWER_COOLDOWN_MS, now);
}

function remember(message, answerKey, now = Date.now()) {
    lastByKey.set(`u:${message.author.id}`, now);
    lastByKey.set(`c:${message.channelId}`, now);
    lastByKey.set(`a:${message.channelId}:${answerKey}`, now);
}

// ---------------------------------------------------------------------------
// Tags, cached briefly so every message does not hit the database
// ---------------------------------------------------------------------------

const tagCache = new Map(); // guildId -> { at, tags }

async function guildTags(guildId, now = Date.now()) {
    const hit = tagCache.get(guildId);
    if (hit && now - hit.at < TAG_CACHE_TTL_MS) return hit.tags;
    const tags = await Tag.find({ guildId }, { name: 1, content: 1 }).lean();
    tagCache.set(guildId, { at: now, tags });
    return tags;
}

// ---------------------------------------------------------------------------
// Discord side
// ---------------------------------------------------------------------------

// Feedback buttons carry the asker and the entry: fb:<y|n>:<userId>:<tagId>.
const FEEDBACK_PREFIX = 'fb:';

function feedbackId(vote, userId, tagId) {
    return `${FEEDBACK_PREFIX}${vote}:${userId}:${tagId}`;
}

function parseFeedbackId(customId) {
    const [, vote, userId, tagId] = String(customId).split(':');
    if ((vote !== 'y' && vote !== 'n') || !isSnowflake(userId) || !tagId) return null;
    return { helped: vote === 'y', userId, tagId };
}

function buildFaqReply(tag, askerId) {
    const body = tag.content.length > ANSWER_MAX ? `${tag.content.slice(0, ANSWER_MAX - 1)}…` : tag.content;
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(feedbackId('y', askerId, tag._id)).setLabel('Helped').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(feedbackId('n', askerId, tag._id)).setLabel('Not it').setStyle(ButtonStyle.Secondary),
    );
    return {
        content: `${body}\n-# Automatic answer from the FAQ.`,
        components: [row],
        allowedMentions: { parse: [], repliedUser: true },
    };
}

function buildVersionReply(mentioned, latest, settings) {
    const when = latest.publishedAt ? ` (released <t:${Math.floor(latest.publishedAt.getTime() / 1000)}:R>)` : '';
    const lines = [
        `You mentioned ${settings.productName} **${mentioned}**. The latest is **${latest.tag.replace(/^v/i, '')}**${when}.`,
        'Please update first, a lot of problems are already fixed in newer versions.',
        `Download: ${latest.url || settings.curseforgeUrl}`,
        '-# Automatic reply. Use /changelog to see what changed.',
    ];
    return { content: lines.join('\n'), allowedMentions: { parse: [], repliedUser: true }, flags: MessageFlags.SuppressEmbeds };
}

function buildBugReply() {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(BUG_START_ID).setLabel('Report a bug').setStyle(ButtonStyle.Danger),
    );
    return {
        content: 'That sounds like a bug. Press **Report a bug** to send it to the developer with your versions and steps. If you have a Lua error, add it in the form.\n-# Automatic reply. A helper can still answer here.',
        components: [row],
        allowedMentions: { parse: [], repliedUser: true },
    };
}

/** True when the message is part of a conversation with someone else. */
function talkingToSomeone(message) {
    if (message.mentions?.users?.some(u => !u.bot && u.id !== message.author.id)) return true;
    const ref = message.mentions?.repliedUser;
    return Boolean(ref && !ref.bot && ref.id !== message.author.id);
}

/**
 * Answers a message in a configured channel when it is confident. Returns true
 * when it replied.
 */
async function handleAutoAnswer(message, env = process.env) {
    if (!channelIds(env).includes(message.channelId)) return false;
    if (message.channel?.type !== ChannelType.GuildText) return false;
    if (message.member?.permissions.has(PermissionFlagsBits.ManageMessages)) return false;
    if (talkingToSomeone(message)) return false;

    const text = message.content;
    let action = null;
    // An outdated version comes first: updating is the answer to most problems
    // someone describes while on an old build.
    if (text.length <= MAX_LENGTH && mightNameVersion(text)) {
        const outdated = findOutdated(text, await latestReleases(env));
        if (outdated) action = { kind: 'version', ...outdated };
    }
    const tags = await guildTags(message.guild.id);
    if (!action) action = decide(text, tags);
    if (!action) {
        await logUnanswered(message, null);
        return false;
    }

    const answerKey = action.kind === 'faq' ? `tag:${action.tag.name}` : action.kind;
    if (!allowed(message, answerKey)) return false;
    remember(message, answerKey);

    const payload = action.kind === 'faq' ? buildFaqReply(action.tag, message.author.id)
        : action.kind === 'version' ? buildVersionReply(action.mentioned, action.latest, action.settings)
            : buildBugReply();
    try {
        await message.reply(payload);
    } catch (err) {
        logger.warn(`[AUTOANSWER] Could not reply in #${message.channel.name}: ${err.message}`);
        return false;
    }
    if (action.kind === 'faq') {
        Tag.updateOne({ _id: action.tag._id }, { $inc: { uses: 1 } }).catch(() => {});
    }
    logger.info(`[AUTOANSWER] ${answerKey} for ${message.author.id} in #${message.channel.name}.`);
    return true;
}

// ---------------------------------------------------------------------------
// Unanswered questions and answer feedback
// ---------------------------------------------------------------------------

const MIN_LOG_WORDS = 3;
const LOG_TEXT_MAX = 500;

/**
 * Saves a support question the bot could not answer, so staff can see what
 * the FAQ is missing. Small talk ("what class do you play?") is mostly cut by
 * needing a question with a few real words, one entry per member per cooldown.
 */
async function logUnanswered(message, missedTag, text = message.content, now = Date.now()) {
    const t = String(text || '').trim();
    if (!missedTag && (!looksLikeQuestion(t) || tokens(t).size < MIN_LOG_WORDS || t.length > MAX_LENGTH)) return false;
    const key = `q:${message.author?.id ?? message.userId}`;
    if (!missedTag && coolingDown(key, USER_COOLDOWN_MS, now)) return false;
    lastByKey.set(key, now);
    try {
        await Unanswered.create({
            guildId: message.guild?.id ?? message.guildId,
            channelId: message.channelId,
            userId: message.author?.id ?? message.userId,
            text: t.slice(0, LOG_TEXT_MAX) || '(no text)',
            missedTag,
        });
        return true;
    } catch (err) {
        logger.warn(`[AUTOANSWER] Could not log a question: ${err.message}`);
        return false;
    }
}

/** "Helped" / "Not it" on an automatic FAQ answer. Only the asker can vote. */
async function handleAnswerFeedback(interaction) {
    const fb = parseFeedbackId(interaction.customId);
    if (!fb) return;
    if (interaction.user.id !== fb.userId) {
        return interaction.reply({ content: 'Only the person who asked can rate this answer.', flags: MessageFlags.Ephemeral });
    }

    const tag = await Tag.findOneAndUpdate(
        { _id: fb.tagId, guildId: interaction.guild.id },
        { $inc: fb.helped ? { helpful: 1 } : { notHelpful: 1 } },
        { projection: { name: 1 } },
    ).lean().catch(() => null);

    const note = fb.helped ? 'Glad it helped.' : 'Thanks for saying so. A helper will take a look.';
    const body = String(interaction.message.content || '').replace(/\n-# Automatic answer from the FAQ\..*$/s, '');
    await interaction.update({ content: `${body}\n-# Automatic answer from the FAQ. ${note}`, components: [], allowedMentions: { parse: [] } });

    if (!fb.helped) {
        const question = await interaction.message.fetchReference().catch(() => null);
        await logUnanswered(
            { guildId: interaction.guild.id, channelId: interaction.channelId, userId: interaction.user.id },
            tag?.name || 'unknown',
            question?.content || '(original message deleted)',
        );
    }
}

function _reset() {
    lastByKey.clear();
    tagCache.clear();
}

module.exports = {
    tokens, tagQuestion, looksLikeQuestion, looksLikeBug, matchTag, decide, channelIds,
    allowed, remember, buildFaqReply, buildBugReply, buildVersionReply, handleAutoAnswer, _reset,
    parseVersion, compareVersions, outdatedVersionIn, findOutdated, mightNameVersion,
    FEEDBACK_PREFIX, feedbackId, parseFeedbackId, handleAnswerFeedback, logUnanswered,
};
