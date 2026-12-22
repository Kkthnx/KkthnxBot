/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 *
 * Bug report wizard.
 *
 *   1. A member presses Report a bug (pinned post in bug-reports) or runs /bug report.
 *   2. A form asks for flavor, game version, KkthnxUI version, what happened and steps.
 *   3. A second, optional form takes the Lua error and a screenshot. Without
 *      either, the report is tagged Needs Info.
 *   4. The bot opens a tagged forum post with the details as its first message.
 *   5. A GitHub issue draft goes to the staff review channel. Nothing reaches
 *      GitHub until a Developer or Moderator presses Approve.
 *   6. A poller watches filed issues. When one closes, the post is retagged
 *      Fixed or Closed and the reporter is told in the post. They hear again
 *      when the release with the fix is out.
 *
 * Retail and Forever are separate addons with separate repositories, so the
 * flavor decides where an issue is filed and which reports can be duplicates.
 * A report pasted from the addon's own /kkbug form skips the first form.
 */

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
    StringSelectMenuBuilder, StringSelectMenuOptionBuilder, FileUploadBuilder, ChannelType, MessageFlags,
    PermissionFlagsBits, AttachmentBuilder,
} = require('discord.js');
const { randomUUID } = require('crypto');
const BugReport = require('../database/BugReportSchema');
const BotState = require('../database/BotStateSchema');
const { brandedEmbed, COLORS, footerFor } = require('./brand');
const { supportSettings, allSupportSettings, productKey, PRODUCTS } = require('./features');
const { getLatestRelease } = require('./githubReleases');
const { latestReleases, checkVersion } = require('./addonVersions');
const { parseInGameReport } = require('./inGameReport');
const { readFullText } = require('./textAttachment');
const { getModLogChannel } = require('./auditLog');
const { logModAction } = require('./moderationManager');
const { createIssue, getIssueState, getRepoAccess, hasToken } = require('./githubIssues');
const { startPolling } = require('./scheduler');
const { isSnowflake } = require('./snowflake');
const { tokens, channelIds: answerChannelIds } = require('./autoAnswer');
const { parseLuaError, stripFences, luaChannelIds, errorFromThread } = require('./luaErrors');
const { findWowheadRefs, refLabel, sharedRef } = require('./wowhead');
const { consume } = require('./commandCooldowns');
const logger = require('./logger');

const ID = {
    prefix: 'bug:',
    start: 'bug:start',
    lua: 'bug:lua',          // on a Lua error thread, takes the error along
    mainModal: 'bug:modal:main',
    luaModal: 'bug:modal:main:lua',
    extraModal: 'bug:modal:extra',
    addExtra: 'bug:extra',
    submit: 'bug:submit',
    approve: 'bug:approve:', // + report id
    reject: 'bug:reject:',   // + report id
    game: 'bug:game:',       // + flavor to move to, then report id
    paste: 'bug:paste:',     // + id of the member who pasted the report
};
const FIELD = {
    flavor: 'bug_flavor', game: 'bug_game', addon: 'bug_addon', summary: 'bug_summary',
    steps: 'bug_steps', lua: 'bug_lua', shot: 'bug_shot', context: 'bug_context',
};
const FLAVORS = Object.fromEntries(Object.entries(PRODUCTS).map(([key, p]) => [key, p.label]));
// Reports filed before Forever replaced Classic keep their old label.
const FLAVOR_LABELS = { ...FLAVORS, classic: 'Classic' };
const flavorLabel = flavor => FLAVOR_LABELS[flavor] || 'Unknown';

const LIMIT = { version: 40, summary: 1000, steps: 1000, lua: 4000, context: 300, expected: 500 };
const TITLE_MAX = 90;
const DRAFT_TTL_MS = 15 * 60 * 1000;
const MAX_DRAFTS = 500;
const SYNC_INTERVAL_MS = 15 * 60 * 1000;
const SYNC_BATCH = 40;
// Long errors go up as a file so the post stays readable.
const INLINE_LUA_MAX = 900;

// ---------------------------------------------------------------------------
// Settings and pure helpers
// ---------------------------------------------------------------------------

function bugSettings(env = process.env) {
    const ids = s => String(s || '').split(',').map(x => x.trim()).filter(isSnowflake);
    return {
        forumId: (env.BUG_FORUM_CHANNEL_ID || '').trim(),
        reviewChannelId: (env.BUG_REVIEW_CHANNEL_ID || '').trim(),
        approverRoleIds: ids(env.BUG_APPROVER_ROLE_IDS),
    };
}

/** Developers and Moderators approve. Manage Server always can. */
function canApprove(member, approverRoleIds) {
    if (!member) return false;
    if (member.permissions?.has?.(PermissionFlagsBits.ManageGuild)) return true;
    const roles = member.roles?.cache;
    return Boolean(roles && approverRoleIds.some(id => roles.has(id)));
}

/** A report with neither error text nor a screenshot needs more info. */
function initialStatus(report) {
    return report.luaError || report.screenshotUrl ? 'new' : 'needs_info';
}

function postTitle(report) {
    const oneLine = report.summary.replace(/\s+/g, ' ').trim();
    const head = `#${report.number} [${flavorLabel(report.flavor)}] `;
    const room = TITLE_MAX - head.length;
    return head + (oneLine.length > room ? `${oneLine.slice(0, room - 1).trimEnd()}…` : oneLine);
}

/** Forum tag ids by name, case-insensitive. Missing tags are skipped. */
function pickTags(availableTags, names) {
    const byName = new Map((availableTags || []).map(t => [String(t.name).toLowerCase(), t.id]));
    return names.map(n => byName.get(n.toLowerCase())).filter(Boolean).slice(0, 5);
}

const STATUS_TAG = { new: 'New', needs_info: 'Needs Info', filed: 'Filed', fixed: 'Fixed', closed: 'Closed', rejected: 'Closed' };

function tagNamesFor(report) {
    return [FLAVOR_LABELS[report.flavor], STATUS_TAG[report.status]].filter(Boolean);
}

/** Extension from an image URL, so a JPEG is not re-uploaded as .png. */
function imageExtension(url) {
    try {
        const ext = /\.([a-z0-9]{3,4})$/i.exec(new URL(url).pathname);
        return ext && ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext[1].toLowerCase()) ? ext[1].toLowerCase() : 'png';
    } catch {
        return 'png';
    }
}

function fence(text) {
    // A stray ``` in the error would end the code block early.
    return '```\n' + String(text).replace(/```/g, '``​`') + '\n```';
}

/**
 * The repository a report belongs to. A filed report follows its own issue
 * link: Forever reports were once filed on the Retail repository, and those
 * issue numbers mean something else on the Forever one.
 */
function reportRepo(report, env = process.env) {
    const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\//i.exec(report.issueUrl || '');
    return m ? m[1] : supportSettings(env, report.flavor).repo;
}

/** Flavors filed on the same repository, so their reports can be one bug. */
function sameAddonFlavors(flavor) {
    return Object.keys(FLAVOR_LABELS).filter(f => productKey(f) === productKey(flavor));
}

/** What the player was doing and the Wowhead links, one per line. */
function contextLines(report) {
    const lines = [];
    if (report.context) lines.push(report.context);
    for (const ref of report.gameRefs || []) lines.push(`[${refLabel(ref)}](${ref.url})`);
    return lines;
}

/** The GitHub issue, in the same shape as the forum post. */
function buildIssue(report, { postUrl } = {}) {
    const lines = [
        `**Flavor:** ${flavorLabel(report.flavor)}`,
        `**Game version:** ${report.gameVersion || 'not given'}`,
        `**KkthnxUI version:** ${report.addonVersion || 'not given'}`,
    ];
    if (report.module) lines.push(`**Module:** ${report.module} (\`${report.errorAt}\`)`);
    if (report.setup) lines.push(`**Setup:** ${report.setup}`);
    lines.push('', '### What happened', report.summary, '', '### Steps to reproduce', report.steps || 'Not given.');
    if (report.expected) lines.push('', '### What was expected', report.expected);
    const context = contextLines(report);
    if (context.length) lines.push('', '### Game context', ...context);
    if (report.luaError) lines.push('', '### Lua error', fence(report.luaError));
    // Discord file links expire, so the issue points at the post instead.
    if (report.screenshotUrl) lines.push('', 'A screenshot is attached to the Discord post.');
    if (postUrl) lines.push('', `Reported on Discord: ${postUrl}`);
    return {
        title: `[${flavorLabel(report.flavor)}]${report.module ? ` ${report.module}:` : ''} ${report.summary.replace(/\s+/g, ' ').trim().slice(0, 120)}`,
        body: lines.join('\n'),
        labels: ['bug'],
    };
}

/** The .env setting that names a repository. */
function repoSettingName(repo) {
    const found = allSupportSettings().find(s => s.repo === repo);
    return PRODUCTS[productKey(found?.key)].repoEnv;
}

/**
 * What a failed GitHub call means for whoever runs the bot. The raw "GitHub
 * API 403" told a reviewer nothing about what to change.
 */
function githubFailureHint(err, repo) {
    switch (err && err.status) {
    case 401: return 'GitHub rejected the token. It may be expired or pasted wrong. Make a new one and update GITHUB_TOKEN, then restart the bot.';
    case 403: return `The token is not allowed to write issues on ${repo}. Give it Issues: Read and write on that repository. If the repository belongs to an organization, the organization may also have to approve the token.`;
    case 404: return `GitHub cannot see ${repo} with this token. Check the token has access to that repository, and ${repoSettingName(repo)} if you set it.`;
    case 410: return `Issues are turned off on ${repo}.`;
    case 422: return 'GitHub refused the issue content.';
    default: return err && err.message ? err.message : 'Unknown error.';
    }
}

// The first KkthnxUI file in the error, such as Modules/Bags/Core.lua:120.
const KUI_PATH_RE = /KkthnxUI[\\/]+((?:[^\s:"'\\/\]]+[\\/])*[^\s:"'\\/\]]+\.lua)"?\]?:(\d+)/i;

/**
 * The KkthnxUI module and file:line a Lua error points at. Empty when the
 * error never passes through KkthnxUI.
 */
function errorOrigin(luaError) {
    const m = KUI_PATH_RE.exec(stripFences(luaError));
    if (!m) return { module: '', errorAt: '' };
    const parts = m[1].split(/[\\/]+/);
    const top = parts[0].toLowerCase();
    let module = '';
    if (top === 'modules') module = parts.length > 2 ? parts[1] : parts[1].replace(/\.lua$/i, '');
    else if (top === 'libraries' && parts.length > 2) module = `Library ${parts[1]}`;
    else if (parts.length > 1) module = parts[0];
    return { module, errorAt: `${parts.join('/')}:${m[2]}` };
}

/** The grouping fields of a report, worked out from what the member wrote. */
function enrichReport(report) {
    const text = [report.summary, report.steps, report.context].filter(Boolean).join('\n');
    return { gameRefs: findWowheadRefs(text), ...errorOrigin(report.luaError) };
}

/** Maps a closed GitHub issue to the report status. */
function statusForClosedIssue(stateReason) {
    return stateReason === 'completed' ? 'fixed' : 'closed';
}

// ---------------------------------------------------------------------------
// Drafts between the two forms, kept in memory for a short while
// ---------------------------------------------------------------------------

const drafts = new Map(); // userId -> { draft, id, expires }

/**
 * Keeps a member's draft and returns its id. The id travels in the buttons, so
 * an older prompt still on screen can never post a newer report.
 */
function putDraft(userId, draft, now = Date.now()) {
    for (const [id, d] of drafts) if (d.expires <= now) drafts.delete(id);
    drafts.delete(userId);
    const id = randomUUID().slice(0, 8);
    drafts.set(userId, { draft, id, expires: now + DRAFT_TTL_MS });
    while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value);
    return id;
}

/** The draft a button belongs to. Buttons from before ids existed carry none. */
function peekDraft(userId, id = '', now = Date.now()) {
    const d = drafts.get(userId);
    return d && d.expires > now && (!id || d.id === id) ? d.draft : null;
}

function takeDraft(userId, now = Date.now(), id = '') {
    const draft = peekDraft(userId, id, now);
    if (draft) drafts.delete(userId);
    return draft;
}

const EXPIRED = 'That form expired, or you started a newer report. Press Report a bug to start again.';
const draftIdIn = (customId, base) => customId.slice(base.length + 1);

// ---------------------------------------------------------------------------
// Discord builders
// ---------------------------------------------------------------------------

function textLabel(label, input) {
    return new LabelBuilder().setLabel(label).setTextInputComponent(input);
}

function buildMainModal(customId = ID.mainModal) {
    const flavor = new StringSelectMenuBuilder()
        .setCustomId(FIELD.flavor)
        .setPlaceholder('Pick one')
        .addOptions(Object.entries(FLAVORS).map(([value, label]) => new StringSelectMenuOptionBuilder().setLabel(label).setValue(value)));

    return new ModalBuilder()
        .setCustomId(customId)
        .setTitle('Report a bug')
        .addLabelComponents(
            new LabelBuilder().setLabel('Game flavor').setStringSelectMenuComponent(flavor),
            textLabel('Game version', new TextInputBuilder().setCustomId(FIELD.game)
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(LIMIT.version).setPlaceholder('For example 12.0.7')),
            textLabel('KkthnxUI version', new TextInputBuilder().setCustomId(FIELD.addon)
                .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(LIMIT.version).setPlaceholder('Shown on the login screen or in /version')),
            textLabel('What happened?', new TextInputBuilder().setCustomId(FIELD.summary)
                .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(LIMIT.summary)),
            textLabel('Steps to make it happen', new TextInputBuilder().setCustomId(FIELD.steps)
                .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(LIMIT.steps).setPlaceholder('1. Log in\n2. Open bags\n3. ...')),
        );
}

function buildExtraModal(draftId = '') {
    return new ModalBuilder()
        .setCustomId(draftId ? `${ID.extraModal}:${draftId}` : ID.extraModal)
        .setTitle('Error and screenshot')
        .addLabelComponents(
            textLabel('What were you doing?', new TextInputBuilder().setCustomId(FIELD.context)
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(LIMIT.context)
                .setPlaceholder('A quest, item, NPC or zone. A Wowhead link helps most.')),
            textLabel('Lua error text', new TextInputBuilder().setCustomId(FIELD.lua)
                .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(LIMIT.lua)
                .setPlaceholder('Paste the whole error, including the stack')),
            new LabelBuilder().setLabel('Screenshot').setDescription('One image, optional')
                .setFileUploadComponent(new FileUploadBuilder().setCustomId(FIELD.shot).setRequired(false).setMaxValues(1)),
        );
}

function buildPanelPost() {
    const embed = brandedEmbed({ color: COLORS.danger, footer: footerFor('Bug reports') })
        .setTitle('How to report a bug')
        .setDescription([
            'Press **Report a bug**. A short form asks for your game flavor, versions, what happened and the steps.',
            'Then add the Lua error and a screenshot if you have them. Reports without either get the Needs Info tag.',
            '',
            'Staff review every report before it goes to GitHub. You get a reply in your post when it is fixed.',
        ].join('\n'));
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(ID.start).setLabel('Report a bug').setStyle(ButtonStyle.Danger),
    );
    return { embeds: [embed], components: [row] };
}

/** `uploadShot: false` links the screenshot, for one too big for the bot to upload. */
function buildReportMessage(report, { uploadShot = true } = {}) {
    const embed = brandedEmbed({ color: COLORS.danger, footer: footerFor(`Bug #${report.number}`) })
        .setTitle(`Bug #${report.number}`)
        .addFields(
            { name: 'Flavor', value: flavorLabel(report.flavor), inline: true },
            { name: 'Game version', value: report.gameVersion || 'Not given', inline: true },
            { name: 'KkthnxUI version', value: report.addonVersion || 'Not given', inline: true },
            { name: 'What happened', value: report.summary.slice(0, 1024) },
            { name: 'Steps to reproduce', value: (report.steps || 'Not given').slice(0, 1024) },
        );
    if (report.expected) embed.addFields({ name: 'What was expected', value: report.expected.slice(0, 1024) });
    if (report.setup) embed.addFields({ name: 'Setup', value: report.setup.slice(0, 1024) });
    const context = contextLines(report);
    if (context.length) embed.addFields({ name: 'Game context', value: context.join('\n').slice(0, 1024) });
    if (report.module) embed.addFields({ name: 'Module', value: `${report.module} (\`${report.errorAt}\`)`.slice(0, 1024), inline: true });

    const files = [];
    if (report.luaError) {
        if (report.luaError.length <= INLINE_LUA_MAX) {
            embed.addFields({ name: 'Lua error', value: fence(report.luaError) });
        } else {
            files.push(new AttachmentBuilder(Buffer.from(report.luaError, 'utf8'), { name: `bug-${report.number}-error.txt` }));
            embed.addFields({ name: 'Lua error', value: 'Attached as a file.' });
        }
    }
    if (report.screenshotUrl && !uploadShot) {
        embed.addFields({ name: 'Screenshot', value: `[Open the screenshot](${report.screenshotUrl})` });
    } else if (report.screenshotUrl) {
        const name = `bug-${report.number}-screenshot.${imageExtension(report.screenshotUrl)}`;
        files.push({ attachment: report.screenshotUrl, name });
        embed.setImage(`attachment://${name}`);
    }

    const content = report.status === 'needs_info'
        ? `Reported by <@${report.reporterId}>. Tagged **Needs Info**: please reply with the Lua error or a screenshot if you can get one.`
        : `Reported by <@${report.reporterId}>. Staff will review it.`;
    return { content, embeds: [embed], files, allowedMentions: { users: [report.reporterId] } };
}

/** Why another open report looks like the same bug, for the staff draft. */
function relatedReason(report, other) {
    if (report.errorAt && other.errorAt === report.errorAt) return 'same error line';
    const ref = sharedRef(report.gameRefs, other.gameRefs);
    return ref ? `same ${refLabel(ref)}` : null;
}

function relatedLine(related) {
    return `**Possibly the same bug:** ${related.map(r => `#${r.number} <#${r.threadId}> (${r.reason})`).join(', ')}`;
}

/** A line for staff when the version does not fit the report. */
function versionNote(report, check) {
    if (!check) return '';
    return check.kind === 'outdated'
        ? `**Old version:** the reporter is behind, the latest is ${check.latest}.`
        : `**Wrong game?** ${report.addonVersion} looks like ${check.settings.productName}, but this was reported as ${flavorLabel(report.flavor)}.`;
}

function buildReviewMessage(report, threadUrl, related = [], check = null) {
    const issue = buildIssue(report, { postUrl: threadUrl });
    const notes = [related.length && relatedLine(related), versionNote(report, check), `**Files to:** ${reportRepo(report)}`].filter(Boolean);
    const head = `${notes.join('\n')}\n\n`;
    const embed = brandedEmbed({ color: COLORS.hype, footer: footerFor('Bug review') })
        .setTitle(`GitHub draft for bug #${report.number}`)
        .setURL(threadUrl || null)
        .setDescription(`${head}**${issue.title}**\n\n${issue.body}`.slice(0, 4000));
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(ID.approve + report._id).setLabel('Approve and file on GitHub').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(ID.reject + report._id).setLabel('Do not file').setStyle(ButtonStyle.Secondary),
    );
    if (check?.kind === 'other') {
        row.addComponents(new ButtonBuilder().setCustomId(`${ID.game}${check.settings.key}:${report._id}`)
            .setLabel(`Move to ${check.settings.label}`).setStyle(ButtonStyle.Primary));
    }
    return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

const threadUrlOf = report => (report.threadId ? `https://discord.com/channels/${report.guildId}/${report.threadId}` : null);

/** The staff draft with everything that has to be looked up first. */
async function draftMessage(report) {
    const [related, latests] = await Promise.all([findRelatedReports(report), latestReleases()]);
    return buildReviewMessage(report, threadUrlOf(report), related, checkVersion(report.flavor, report.addonVersion, latests));
}

// ---------------------------------------------------------------------------
// Flow
// ---------------------------------------------------------------------------

const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });

function forumChannel(guild, env = process.env) {
    const { forumId } = bugSettings(env);
    const forum = forumId && guild.channels.cache.get(forumId);
    return forum && forum.type === ChannelType.GuildForum ? forum : null;
}

async function openWizard(interaction, modalId = ID.mainModal) {
    if (!forumChannel(interaction.guild)) {
        return interaction.reply(ephemeral('Bug reports are not set up yet. Please open a ticket instead.'));
    }
    return interaction.showModal(buildMainModal(modalId));
}

async function handleMainModal(interaction) {
    const f = interaction.fields;
    const flavor = f.getStringSelectValues(FIELD.flavor)[0];
    if (!FLAVORS[flavor]) return interaction.reply(ephemeral('Pick Retail or Forever and try again.'));

    const draft = {
        flavor,
        gameVersion: f.getTextInputValue(FIELD.game).trim().slice(0, LIMIT.version),
        addonVersion: f.getTextInputValue(FIELD.addon).trim().slice(0, LIMIT.version),
        summary: f.getTextInputValue(FIELD.summary).trim().slice(0, LIMIT.summary),
        steps: f.getTextInputValue(FIELD.steps).trim().slice(0, LIMIT.steps),
    };

    // The checks below ask the database and GitHub, which can outlast the
    // three seconds Discord waits for an answer.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // Opened from a Lua error thread, so the error is already known.
    if (interaction.customId === ID.luaModal && interaction.message) {
        const error = errorFromThread(interaction.message, await readFullText(interaction.message));
        draft.luaError = error.slice(0, LIMIT.lua);
    }
    const draftId = putDraft(interaction.user.id, draft);
    return interaction.editReply(await draftPrompt(interaction.guild.id, draft, draftId));
}

function draftRow(draft, draftId) {
    const complete = Boolean(draft.luaError || draft.screenshotUrl);
    const post = new ButtonBuilder().setCustomId(`${ID.submit}:${draftId}`)
        .setLabel(complete ? 'Post report' : 'Submit without them').setStyle(complete ? ButtonStyle.Success : ButtonStyle.Secondary);
    const extra = new ButtonBuilder().setCustomId(`${ID.addExtra}:${draftId}`)
        .setLabel('Add error and screenshot').setStyle(complete ? ButtonStyle.Secondary : ButtonStyle.Primary);
    return new ActionRowBuilder().addComponents(...(complete ? [post, extra] : [extra, post]));
}

/** What the member sees before their report is posted. */
async function draftPrompt(guildId, draft, draftId = '') {
    const refs = findWowheadRefs([draft.summary, draft.steps, draft.context].filter(Boolean).join('\n'));
    const [similar, latests] = await Promise.all([
        findSimilarReports(guildId, draft, refs), latestReleases(),
    ]);
    const lines = [promptWithDuplicates(similar, Boolean(draft.luaError || draft.screenshotUrl))];
    const check = checkVersion(draft.flavor, draft.addonVersion, latests);
    if (check?.kind === 'outdated') {
        lines.push('', `The latest ${supportSettings(process.env, draft.flavor).productName} is **${check.latest}** and you are on an older one. Updating may already fix this.`);
    } else if (check) {
        lines.push('', `Your version looks like **${check.settings.productName}**, but you picked **${flavorLabel(draft.flavor)}**. If that is wrong, dismiss this and start again.`);
    }
    return { content: lines.join('\n'), components: [draftRow(draft, draftId)], allowedMentions: { parse: [] } };
}

// ---------------------------------------------------------------------------
// Reports pasted from the in-game form
// ---------------------------------------------------------------------------

function imageUrl(message) {
    const atts = message.attachments ? [...message.attachments.values()] : [];
    return atts.find(a => String(a.contentType || '').startsWith('image/'))?.url || null;
}

/** A pasted in-game report cut to the same limits as the forms. */
function draftFromPaste(text, message) {
    const parsed = parseInGameReport(text);
    if (!parsed) return null;
    return {
        ...parsed,
        gameVersion: parsed.gameVersion.slice(0, LIMIT.version),
        addonVersion: parsed.addonVersion.slice(0, LIMIT.version),
        summary: parsed.summary.slice(0, LIMIT.summary),
        steps: parsed.steps.slice(0, LIMIT.steps),
        expected: parsed.expected.slice(0, LIMIT.expected),
        luaError: parsed.luaError.slice(0, LIMIT.lua),
        context: parsed.context.slice(0, LIMIT.context),
        screenshotUrl: imageUrl(message),
    };
}

/**
 * Offers to file a report someone pasted from the addon's own form. The form
 * tells people to open a GitHub issue, which many never do.
 * @returns {Promise<boolean>} whether the message was one
 */
async function offerPastedReport(message, env = process.env) {
    if (![...answerChannelIds(env), ...luaChannelIds(env)].includes(message.channelId)) return false;
    if (!forumChannel(message.guild, env)) return false;
    const draft = draftFromPaste(await readFullText(message), message);
    if (!draft) return false;
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(ID.paste + message.author.id).setLabel('File this report').setStyle(ButtonStyle.Danger),
    );
    await message.reply({
        content: `That is a full **${supportSettings(env, draft.flavor).productName}** bug report. Press **File this report** and it goes to the developer as it is, nothing to type again.`,
        components: [row],
        allowedMentions: { parse: [], repliedUser: true },
    });
    return true;
}

async function handlePasteButton(interaction) {
    if (interaction.user.id !== interaction.customId.slice(ID.paste.length)) {
        return interaction.reply(ephemeral('Only the person who pasted this report can file it.'));
    }
    if (!forumChannel(interaction.guild)) return interaction.reply(ephemeral('Bug reports are not set up yet. Please open a ticket instead.'));
    if (await refuseCooldown(interaction)) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // Read again instead of remembering it, so the button outlives a restart
    // and picks up any edit.
    const source = await interaction.message.fetchReference().catch(() => null);
    const draft = source && draftFromPaste(await readFullText(source), source);
    if (!draft) return interaction.editReply({ content: 'I cannot read that report any more. Press Report a bug in the bug forum to file it by hand.' });
    const draftId = putDraft(interaction.user.id, draft);
    return interaction.editReply(await draftPrompt(interaction.guild.id, draft, draftId));
}

// ---------------------------------------------------------------------------
// Possible duplicates, shown before the member files
// ---------------------------------------------------------------------------

const OPEN_STATUSES = ['new', 'needs_info', 'filed'];
// How long a fixed bug is still offered to people reporting it again.
const FIXED_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
// Matches the /bug command cooldown, which uses the same bucket.
const START_COOLDOWN_S = 60;
const DUPLICATE_SCAN = 200;
const DUPLICATE_SHOWN = 3;

/**
 * Reports whose summary shares enough words with this one, best first.
 * Needs two shared words covering half of the shorter summary, so "bags" alone
 * never flags every bag report.
 */
function rankSimilar(summary, reports, limit = DUPLICATE_SHOWN, refs = [], errorAt = '') {
    const words = tokens(summary);
    const scored = [];
    for (const r of reports) {
        // The same error line or Wowhead thing outranks any word overlap.
        if (errorAt && r.errorAt === errorAt) {
            scored.push({ report: r, score: 3 });
            continue;
        }
        if (sharedRef(refs, r.gameRefs)) {
            scored.push({ report: r, score: 2 });
            continue;
        }
        if (words.size < 2) continue;
        const theirs = tokens(r.summary);
        if (!theirs.size) continue;
        let shared = 0;
        for (const w of words) if (theirs.has(w)) shared += 1;
        const score = shared / Math.min(words.size, theirs.size);
        if (shared >= 2 && score >= 0.5) scored.push({ report: r, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(s => s.report);
}

async function findSimilarReports(guildId, draft, refs) {
    try {
        const open = await BugReport.find(
            {
                guildId, flavor: { $in: sameAddonFlavors(draft.flavor) }, threadId: { $ne: null },
                $or: [{ status: { $in: OPEN_STATUSES } }, { status: 'fixed', fixedAt: { $gt: new Date(Date.now() - FIXED_LOOKBACK_MS) } }],
            },
            { number: 1, summary: 1, threadId: 1, gameRefs: 1, errorAt: 1, status: 1, shippedIn: 1 },
        ).sort({ createdAt: -1 }).limit(DUPLICATE_SCAN).lean();
        return rankSimilar(draft.summary, open, DUPLICATE_SHOWN, refs, errorOrigin(draft.luaError).errorAt);
    } catch (err) {
        // A failed lookup must never block filing a report.
        logger.warn(`[BUG] Duplicate check failed: ${err.message}`);
        return [];
    }
}

const RELATED_SHOWN = 5;

/**
 * Open reports that hit the same KkthnxUI error line or name the same quest,
 * item or NPC. These are stronger signs of one bug than shared words.
 */
async function findRelatedReports(report) {
    const or = [];
    if (report.errorAt) or.push({ errorAt: report.errorAt });
    for (const ref of report.gameRefs || []) or.push({ gameRefs: { $elemMatch: { type: ref.type, id: ref.id } } });
    if (!or.length) return [];
    try {
        const found = await BugReport.find(
            { guildId: report.guildId, _id: { $ne: report._id }, flavor: { $in: sameAddonFlavors(report.flavor) }, status: { $in: OPEN_STATUSES }, threadId: { $ne: null }, $or: or },
            { number: 1, threadId: 1, errorAt: 1, gameRefs: 1 },
        ).sort({ createdAt: -1 }).limit(RELATED_SHOWN).lean();
        return found.map(r => ({ ...r, reason: relatedReason(report, r) })).filter(r => r.reason);
    } catch (err) {
        logger.warn(`[BUG] Related report lookup failed: ${err.message}`);
        return [];
    }
}

/** Where the fix of a similar report stands. Empty while it is open. */
function fixState(report) {
    if (report.status !== 'fixed') return '';
    return report.shippedIn ? ` (fixed in ${report.shippedIn}, update to get it)` : ' (fixed, comes with the next release)';
}

function promptWithDuplicates(similar, complete = false) {
    const lines = [complete
        ? 'Your report is ready to post.'
        : 'Almost done. Do you have the Lua error text or a screenshot? Reports without either are tagged Needs Info.'];
    if (similar.length) {
        lines.push('', 'These reports look similar. If one is your bug, add your details in its post instead of filing a new one:');
        for (const r of similar) lines.push(`• Bug #${r.number}, <#${r.threadId}>${fixState(r)}`);
        lines.push('-# Not the same? Carry on below.');
    }
    return lines.join('\n');
}

async function nextBugNumber(guildId) {
    const state = await BotState.findOneAndUpdate(
        { guildId }, { $inc: { bugSeq: 1 } }, { upsert: true, returnDocument: 'after' },
    );
    return state.bugSeq;
}

/**
 * Opens the forum post. A screenshot over the bot's upload limit (members with
 * Nitro can send far bigger files) fails the whole post, so it is tried again
 * with a link in its place.
 */
async function createPost(forum, report, reason) {
    const post = opts => forum.threads.create({
        name: postTitle(report),
        message: buildReportMessage(report, opts),
        appliedTags: pickTags(forum.availableTags, tagNamesFor(report)),
        reason,
    });
    try {
        return await post();
    } catch (err) {
        if (!report.screenshotUrl) throw err;
        logger.warn(`[BUG] Post for #${report.number} failed with its screenshot, trying a link: ${err.message}`);
        return post({ uploadShot: false });
    }
}

/** Puts the draft back, so a failure never costs the member what they wrote. */
function offerRetry(interaction, draft) {
    const draftId = putDraft(interaction.user.id, draft);
    return interaction.editReply({
        content: 'Could not post your report. Nothing is lost, press the button to try again. If it keeps failing, open a ticket and tell staff.',
        components: [draftRow(draft, draftId)],
    });
}

/** Turns a finished draft into the forum post and the staff review draft. */
async function fileReport(interaction, draft) {
    const { guild, user } = interaction;
    const forum = forumChannel(guild);
    if (!forum) return interaction.editReply({ content: 'Bug reports are not set up yet. Please open a ticket instead.', components: [] });

    let number;
    try {
        number = await nextBugNumber(guild.id);
    } catch (err) {
        logger.error('[BUG] Could not get a report number:', err);
        return offerRetry(interaction, draft);
    }
    const report = new BugReport({ ...draft, ...enrichReport(draft), guildId: guild.id, reporterId: user.id, number });
    report.status = initialStatus(report);

    let thread;
    try {
        thread = await createPost(forum, report, `Bug #${report.number} from ${user.tag}`);
    } catch (err) {
        logger.warn(`[BUG] Forum post for #${report.number} failed: ${err.message}`);
        return offerRetry(interaction, draft);
    }
    report.threadId = thread.id;
    try {
        await report.save();
    } catch (err) {
        // A post with no record behind it could never be reviewed or synced.
        logger.error(`[BUG] Saving #${report.number} failed, removing its post:`, err);
        await thread.delete('The report could not be saved').catch(() => {});
        return offerRetry(interaction, draft);
    }

    const review = await reviewChannel(guild);
    if (review) {
        try {
            const msg = await review.send(await draftMessage(report));
            report.draftChannelId = review.id;
            report.draftMessageId = msg.id;
            await report.save();
        } catch (err) {
            logger.warn(`[BUG] Review draft for #${report.number} failed: ${err.message}`);
        }
    } else {
        logger.warn(`[BUG] No review channel, bug #${report.number} has no GitHub draft.`);
    }

    await logModAction({
        guild, moderator: user, title: `Bug #${report.number} reported`,
        fields: [
            { name: 'Flavor', value: flavorLabel(report.flavor), inline: true },
            { name: 'Post', value: `<#${thread.id}>`, inline: true },
        ],
    });
    logger.info(`[BUG] #${report.number} filed by ${user.id} as ${report.status}.`);
    return interaction.editReply({ content: `Thanks, your report is up: <#${thread.id}>`, components: [] });
}

async function reviewChannel(guild) {
    const { reviewChannelId } = bugSettings();
    const ch = reviewChannelId && guild.channels.cache.get(reviewChannelId);
    if (ch && ch.isTextBased?.()) return ch;
    return getModLogChannel(guild);
}

/** Answers Discord, and puts the draft back when that answer fails. */
async function acknowledge(interaction, draft, answer) {
    const draftId = interaction.customId.split(':').at(-1);
    try {
        await answer();
    } catch (err) {
        // Same id as before, so the buttons still on screen keep working.
        drafts.set(interaction.user.id, { draft, id: draftId, expires: Date.now() + DRAFT_TTL_MS });
        throw err;
    }
}

async function handleSubmitButton(interaction) {
    const draft = takeDraft(interaction.user.id, Date.now(), draftIdIn(interaction.customId, ID.submit));
    if (!draft) return interaction.update({ content: EXPIRED, components: [] });
    await acknowledge(interaction, draft, () => interaction.update({ content: 'Posting your report…', components: [] }));
    return fileReport(interaction, draft);
}

async function handleAddExtraButton(interaction) {
    const draftId = draftIdIn(interaction.customId, ID.addExtra);
    if (!peekDraft(interaction.user.id, draftId)) return interaction.update({ content: EXPIRED, components: [] });
    return interaction.showModal(buildExtraModal(draftId));
}

async function handleExtraModal(interaction) {
    const draft = takeDraft(interaction.user.id, Date.now(), draftIdIn(interaction.customId, ID.extraModal));
    if (!draft) return interaction.reply(ephemeral(EXPIRED));
    // A pasted report may already carry these, so an empty box keeps them.
    draft.luaError = interaction.fields.getTextInputValue(FIELD.lua).trim().slice(0, LIMIT.lua) || draft.luaError || '';
    // A form opened before this field existed has no value for it.
    const contextField = interaction.fields.fields?.get(FIELD.context);
    draft.context = String(contextField?.value || '').trim().slice(0, LIMIT.context) || draft.context || '';
    const files = interaction.fields.getUploadedFiles(FIELD.shot);
    const shot = files && files.first();
    if (shot && String(shot.contentType || '').startsWith('image/')) draft.screenshotUrl = shot.url;

    // The modal came from the ephemeral prompt, so update that message.
    await acknowledge(interaction, draft, () => (interaction.isFromMessage?.()
        ? interaction.update({ content: 'Posting your report…', components: [] })
        : interaction.deferReply({ flags: MessageFlags.Ephemeral })));
    return fileReport(interaction, draft);
}

// ---------------------------------------------------------------------------
// Staff review
// ---------------------------------------------------------------------------

async function setThreadState(guild, report, note, { rename = false } = {}) {
    const thread = report.threadId && await guild.channels.fetch(report.threadId).catch(() => null);
    if (!thread) return;
    try {
        if (thread.archived) await thread.setArchived(false);
        const forum = thread.parent;
        if (forum && forum.availableTags) await thread.setAppliedTags(pickTags(forum.availableTags, tagNamesFor(report)));
        if (rename) await thread.setName(postTitle(report));
        if (note) await thread.send({ content: note, allowedMentions: { users: [report.reporterId] } });
    } catch (err) {
        logger.warn(`[BUG] Could not update post for #${report.number}: ${err.message}`);
    }
}

/**
 * Building a draft can wait on GitHub for seconds. When someone reviewed it in
 * the meantime, the late edit would bring the Approve button back on it.
 */
async function stillOpen(report) {
    return Boolean(await BugReport.exists({ _id: report._id, status: { $in: ['new', 'needs_info'] } }));
}

/** Moves a draft to the addon its version points at, before anything is filed. */
async function handleSwitchGame(interaction) {
    const [flavor, reportId] = interaction.customId.slice(ID.game.length).split(':');
    if (!canApprove(interaction.member, bugSettings().approverRoleIds)) {
        return interaction.reply(ephemeral('Only Developers and Moderators can review bug drafts.'));
    }
    if (!FLAVORS[flavor]) return interaction.reply(ephemeral('That game is no longer supported.'));
    await interaction.deferUpdate();
    const report = await BugReport.findOneAndUpdate(
        { _id: reportId, status: { $in: ['new', 'needs_info'] } }, { $set: { flavor } }, { returnDocument: 'after' },
    ).lean();
    if (!report) return interaction.followUp(ephemeral('This draft was already reviewed.'));
    await setThreadState(interaction.guild, report, null, { rename: true });
    const payload = await draftMessage(report);
    if (await stillOpen(report)) await interaction.editReply(payload);
}

async function handleReview(interaction, approve) {
    const prefix = approve ? ID.approve : ID.reject;
    const reportId = interaction.customId.slice(prefix.length);
    const { approverRoleIds } = bugSettings();
    if (!canApprove(interaction.member, approverRoleIds)) {
        return interaction.reply(ephemeral('Only Developers and Moderators can review bug drafts.'));
    }
    if (approve && !hasToken()) {
        return interaction.reply(ephemeral("GITHUB_TOKEN is not set, so the bot cannot file issues. Add the token to the bot's .env (or its host's environment settings) and restart the bot."));
    }

    // Claim the report so two reviewers cannot both act on it.
    const claimed = await BugReport.findOneAndUpdate(
        { _id: reportId, status: { $in: ['new', 'needs_info'] } },
        { status: approve ? 'filed' : 'rejected', reviewedById: interaction.user.id },
        { returnDocument: 'before' },
    ).lean().catch(() => null);
    if (!claimed) return interaction.reply(ephemeral('This draft was already reviewed.'));

    await interaction.deferUpdate();
    const { guild, user } = interaction;
    const report = { ...claimed, status: approve ? 'filed' : 'rejected' };
    const { repo } = supportSettings(process.env, report.flavor);

    if (approve) {
        let issue;
        try {
            issue = await createIssue(repo, buildIssue(report, { postUrl: threadUrlOf(report) }));
        } catch (err) {
            logger.error(`[BUG] GitHub issue for #${report.number} failed:`, err);
            await BugReport.updateOne({ _id: reportId }, { status: claimed.status, reviewedById: null });
            return interaction.followUp(ephemeral(`Filing on GitHub failed. ${githubFailureHint(err, repo)} The draft is still open.`));
        }
        await BugReport.updateOne({ _id: reportId }, { issueNumber: issue.number, issueUrl: issue.url });
        await setThreadState(guild, report, `Filed on GitHub as ${issue.url}. You will get a reply here when it is closed.`);
        await interaction.editReply({ content: `Approved by <@${user.id}>, filed as ${issue.url}`, components: [], allowedMentions: { parse: [] } });
    } else {
        // The reporter used to see only the tag change, with no word on why.
        await setThreadState(guild, report, `<@${report.reporterId}> staff reviewed this report and are not filing it on GitHub. It may already be known, fixed, or not a KkthnxUI bug. Ask here if you have questions.`);
        await interaction.editReply({ content: `Not filed, reviewed by <@${user.id}>.`, components: [], allowedMentions: { parse: [] } });
    }

    await logModAction({
        guild, moderator: user, title: `Bug #${report.number} ${approve ? 'filed on GitHub' : 'not filed'}`,
        fields: [{ name: 'Post', value: report.threadId ? `<#${report.threadId}>` : 'unknown', inline: true }],
    });
}

// ---------------------------------------------------------------------------
// Needs Info follow-ups
// ---------------------------------------------------------------------------

/** The Lua error and screenshot a reply in a bug post adds, if any. */
function extrasFromReply(message, text = message.content) {
    const extras = {};
    const parsed = parseLuaError(text);
    if (parsed) extras.luaError = parsed.text.slice(0, LIMIT.lua);
    const image = imageUrl(message);
    if (image) extras.screenshotUrl = image;
    return extras;
}

/**
 * A report tagged Needs Info used to keep that tag forever, even after the
 * reporter posted the error or a screenshot in the thread. A reply carrying
 * either now fills the gap in the report, retags it New and refreshes the
 * staff draft, so an approval files the complete report. Cheap for every
 * other message: it returns before touching the database.
 * @returns {Promise<boolean>} whether a report was updated
 */
async function noteBugReply(message, env = process.env) {
    const { forumId } = bugSettings(env);
    if (!forumId || message.channel?.parentId !== forumId) return false;
    const extras = extrasFromReply(message, await readFullText(message));
    if (!extras.luaError && !extras.screenshotUrl) return false;

    const current = await BugReport.findOne({ threadId: message.channelId, status: 'needs_info' }).lean();
    if (!current) return false;
    // Only fill what is missing. A later paste never replaces the first error.
    const set = { status: 'new' };
    if (extras.luaError && !current.luaError) Object.assign(set, { luaError: extras.luaError }, errorOrigin(extras.luaError));
    if (extras.screenshotUrl && !current.screenshotUrl) set.screenshotUrl = extras.screenshotUrl;
    const report = await BugReport.findOneAndUpdate(
        { _id: current._id, status: 'needs_info' }, { $set: set }, { returnDocument: 'after' },
    ).lean();
    if (!report) return false;

    await setThreadState(message.guild, report, 'Thanks, that is what staff needed. This report is tagged **New** again.');
    if (report.draftChannelId && report.draftMessageId) {
        const draftChannel = message.guild.channels.cache.get(report.draftChannelId);
        try {
            const payload = await draftMessage(report);
            if (await stillOpen(report)) await draftChannel?.messages?.edit(report.draftMessageId, payload);
        } catch (err) {
            logger.warn(`[BUG] Could not refresh the draft for #${report.number}: ${err.message}`);
        }
    }
    logger.info(`[BUG] #${report.number} moved from Needs Info to New after a reply.`);
    return true;
}

// ---------------------------------------------------------------------------
// GitHub close sync
// ---------------------------------------------------------------------------

async function syncFiledIssues(client) {
    if (!hasToken()) return;
    const guildIds = [...client.guilds.cache.keys()];
    const open = await BugReport.find({ guildId: { $in: guildIds }, status: 'filed', issueNumber: { $ne: null } })
        .sort({ updatedAt: 1 }).limit(SYNC_BATCH).lean();

    for (const report of open) {
        let state;
        try {
            state = await getIssueState(reportRepo(report), report.issueNumber);
        } catch (err) {
            logger.warn(`[BUG] Issue ${reportRepo(report)}#${report.issueNumber} check failed: ${err.message}`);
            // Back of the queue as well. A deleted or moved issue fails every
            // time, and left at the front a batch of those stopped every other
            // report from ever being checked.
            await BugReport.updateOne({ _id: report._id }, { $set: { updatedAt: new Date() } }, { timestamps: false }).catch(() => {});
            continue;
        }
        if (state.state !== 'closed') {
            // Move it to the back of the queue so the batch walks every open report.
            await BugReport.updateOne({ _id: report._id }, { $set: { updatedAt: new Date() } }, { timestamps: false });
            continue;
        }
        const status = statusForClosedIssue(state.stateReason);
        // GitHub's own time, because a release can come out between the issue
        // closing and this check noticing.
        const change = status === 'fixed' ? { status, fixedAt: state.closedAt || new Date() } : { status };
        const done = await BugReport.findOneAndUpdate({ _id: report._id, status: 'filed' }, change).lean();
        if (!done) continue;
        const guild = client.guilds.cache.get(report.guildId);
        const note = status === 'fixed'
            ? `<@${report.reporterId}> this bug is fixed in the code. It ships with the next ${supportSettings(process.env, report.flavor).productName} release.`
            : `<@${report.reporterId}> the GitHub issue for this report was closed without a fix. Staff may add a note here.`;
        if (guild) await setThreadState(guild, { ...report, status }, note);
        logger.info(`[BUG] #${report.number} marked ${status} from GitHub.`);
    }
}

/**
 * Tells reporters when a full release comes out after their bug was fixed.
 * Marked before the post goes out, so nobody is ever told twice.
 */
async function announceShippedFixes(client) {
    const waiting = await BugReport.find({
        guildId: { $in: [...client.guilds.cache.keys()] }, status: 'fixed', shippedIn: null, fixedAt: { $ne: null },
    }).sort({ fixedAt: 1 }).limit(SYNC_BATCH).lean();

    for (const report of waiting) {
        const settings = supportSettings(process.env, report.flavor);
        const release = await getLatestRelease(settings.repo).catch(() => null);
        if (!release?.publishedAt || release.publishedAt <= report.fixedAt) continue;
        const done = await BugReport.findOneAndUpdate({ _id: report._id, shippedIn: null }, { shippedIn: release.tag }).lean();
        const guild = done && client.guilds.cache.get(report.guildId);
        if (!guild) continue;
        await setThreadState(guild, report, `<@${report.reporterId}> **${settings.productName} ${release.tag}** is out and should have the fix. Get it here: ${release.url || settings.curseforgeUrl}\nStill broken after updating? Say so in this post.`);
        logger.info(`[BUG] #${report.number} shipped in ${settings.productName} ${release.tag}.`);
    }
}

/**
 * A deleted forum post left its report open, so the GitHub sync kept checking
 * it and duplicate search kept offering it. Closes any open report on it.
 * @returns {Promise<boolean>} whether a report was closed
 */
async function handleThreadDelete(thread, env = process.env) {
    const { forumId } = bugSettings(env);
    if (!forumId || !thread || thread.parentId !== forumId) return false;
    const res = await BugReport.updateOne(
        { threadId: thread.id, status: { $in: OPEN_STATUSES } }, { $set: { status: 'closed' } },
    );
    return Boolean(res && res.modifiedCount);
}

async function syncReports(client) {
    await syncFiledIssues(client);
    await announceShippedFixes(client);
}

function startIssueSync(client) {
    if (!hasToken()) {
        logger.info('[BUG] GITHUB_TOKEN not set, GitHub issue sync is off.');
        return null;
    }
    return startPolling({
        name: 'BUG_SYNC', task: () => syncReports(client), intervalMs: SYNC_INTERVAL_MS, immediate: true, delayMs: 60 * 1000,
    });
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

/** The buttons share the /bug cooldown, so no path dodges another. */
async function refuseCooldown(interaction) {
    const { allowed, retryAfterMs } = consume('bug', interaction.user.id, START_COOLDOWN_S);
    if (allowed) return false;
    await interaction.reply(ephemeral(`You just opened a report. Try again in ${Math.max(1, Math.ceil(retryAfterMs / 1000))}s.`));
    return true;
}

async function handleBugButton(interaction) {
    const id = interaction.customId;
    if (id === ID.start || id === ID.lua) {
        // The panel button skipped the /bug cooldown, so it could be pressed to
        // file reports back to back. Same bucket, so neither path dodges the other.
        if (await refuseCooldown(interaction)) return;
        return openWizard(interaction, id === ID.lua ? ID.luaModal : ID.mainModal);
    }
    if (id.startsWith(ID.addExtra)) return handleAddExtraButton(interaction);
    if (id.startsWith(ID.submit)) return handleSubmitButton(interaction);
    if (id.startsWith(ID.approve)) return handleReview(interaction, true);
    if (id.startsWith(ID.reject)) return handleReview(interaction, false);
    if (id.startsWith(ID.game)) return handleSwitchGame(interaction);
    if (id.startsWith(ID.paste)) return handlePasteButton(interaction);
}

async function handleBugModal(interaction) {
    if (interaction.customId === ID.mainModal || interaction.customId === ID.luaModal) return handleMainModal(interaction);
    if (interaction.customId.startsWith(ID.extraModal)) return handleExtraModal(interaction);
}

/** Pins the how-to post with the Report a bug button in the forum. */
async function postPanel(guild) {
    const forum = forumChannel(guild);
    if (!forum) return { error: 'Set BUG_FORUM_CHANNEL_ID to the bug-reports forum channel first.' };
    const thread = await forum.threads.create({ name: 'How to report a bug', message: buildPanelPost() });
    await thread.pin().catch(err => logger.warn(`[BUG] Could not pin the panel post: ${err.message}`));
    return { thread };
}

const OVERVIEW_SCAN = 500;
const OVERVIEW_WAITING = 10;
const OVERVIEW_MODULES = 5;

/** What is open for each game, what waits for review longest, and which modules hurt. */
async function buildOverview(guildId) {
    const open = await BugReport.find(
        { guildId, status: { $in: OPEN_STATUSES } },
        { number: 1, flavor: 1, status: 1, module: 1, threadId: 1, createdAt: 1 },
    ).sort({ createdAt: 1 }).limit(OVERVIEW_SCAN).lean();

    const embed = brandedEmbed({ color: COLORS.hype, footer: footerFor('Bug reports') }).setTitle('Open bug reports');
    if (!open.length) return embed.setDescription('Nothing is open.');

    for (const [flavor, label] of Object.entries(FLAVORS)) {
        const mine = open.filter(r => productKey(r.flavor) === flavor);
        const count = status => mine.filter(r => r.status === status).length;
        const modules = new Map();
        for (const r of mine) if (r.module) modules.set(r.module, (modules.get(r.module) || 0) + 1);
        const top = [...modules].sort((a, b) => b[1] - a[1]).slice(0, OVERVIEW_MODULES).map(([m, n]) => `${m} ${n}`);
        embed.addFields({
            name: `${label}, ${mine.length} open`,
            value: `To review ${count('new')}, needs info ${count('needs_info')}, on GitHub ${count('filed')}${top.length ? `\nMost errors: ${top.join(', ')}` : ''}`.slice(0, 1024),
        });
    }
    const waiting = open.filter(r => r.status === 'new').slice(0, OVERVIEW_WAITING);
    if (waiting.length) {
        embed.addFields({
            name: 'Waiting for review longest',
            value: waiting.map(r => `#${r.number} ${r.threadId ? `<#${r.threadId}>` : ''} <t:${Math.floor(new Date(r.createdAt).getTime() / 1000)}:R>`).join('\n').slice(0, 1024),
        });
    }
    if (open.length === OVERVIEW_SCAN) embed.setDescription(`Counting the oldest ${OVERVIEW_SCAN} only.`);
    return embed;
}

const FORUM_NEEDS = ['ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'ManageThreads', 'EmbedLinks', 'AttachFiles', 'ReadMessageHistory'];
const REVIEW_NEEDS = ['ViewChannel', 'SendMessages', 'EmbedLinks', 'ReadMessageHistory'];

/** Names of the permissions the bot lacks in a channel. */
function lacking(channel, needs) {
    const perms = channel.permissionsFor?.(channel.guild.members.me);
    return perms ? needs.filter(n => !perms.has(PermissionFlagsBits[n])) : [];
}

/**
 * Walks everything a report passes through on its way to GitHub, for each
 * addon, so staff learn about a gap before a member runs into it.
 * @returns {Promise<{ ok: boolean, text: string }[]>}
 */
async function checkSetup(guild, env = process.env) {
    const out = [];
    const add = (ok, text) => out.push({ ok, text });

    const forum = forumChannel(guild, env);
    if (!forum) {
        add(false, 'No bug forum. Set BUG_FORUM_CHANNEL_ID to a forum channel in this server.');
    } else {
        const missing = lacking(forum, FORUM_NEEDS);
        add(!missing.length, missing.length ? `<#${forum.id}>: the bot is missing ${missing.join(', ')}.` : `<#${forum.id}>: the bot can post and manage reports.`);
        const names = new Set((forum.availableTags || []).map(t => t.name.toLowerCase()));
        const noTag = [...new Set([...Object.values(FLAVORS), ...Object.values(STATUS_TAG)])].filter(n => !names.has(n.toLowerCase()));
        add(!noTag.length, noTag.length ? `Forum tags to create: ${noTag.join(', ')}.` : 'All forum tags exist.');
    }

    const review = await reviewChannel(guild);
    if (!review) {
        add(false, 'No review channel, so no draft can be approved. Set BUG_REVIEW_CHANNEL_ID or the mod-log channel.');
    } else {
        const missing = lacking(review, REVIEW_NEEDS);
        add(!missing.length, `Drafts go to <#${review.id}>${missing.length ? `, but the bot is missing ${missing.join(', ')}` : ''}.`);
    }

    const gone = bugSettings(env).approverRoleIds.filter(id => !guild.roles.cache.has(id));
    if (gone.length) add(false, `BUG_APPROVER_ROLE_IDS lists roles that do not exist: ${gone.join(', ')}.`);

    if (!hasToken(env)) add(false, 'GITHUB_TOKEN is not set, so approved reports cannot be filed.');
    out.push(...await Promise.all(allSupportSettings(env).map(async ({ productName, repo }) => {
        try {
            const { hasIssues, archived } = await getRepoAccess(repo);
            if (archived || !hasIssues) return { ok: false, text: `${productName}: ${repo} ${archived ? 'is archived' : 'has issues turned off'}.` };
            return { ok: true, text: `${productName} reports file to ${repo}.` };
        } catch (err) {
            return { ok: false, text: `${productName}: ${githubFailureHint(err, repo)}` };
        }
    })));
    return out;
}

function _resetDrafts() {
    drafts.clear();
}

module.exports = {
    ID, FIELD, FLAVORS,
    bugSettings, canApprove, initialStatus, postTitle, pickTags, tagNamesFor, buildIssue, statusForClosedIssue,
    putDraft, takeDraft, _resetDrafts,
    buildMainModal, buildExtraModal, buildPanelPost, buildReportMessage, buildReviewMessage, imageExtension,
    openWizard, handleBugButton, handleBugModal, handleReview, syncFiledIssues, startIssueSync, postPanel,
    rankSimilar, promptWithDuplicates, errorOrigin, enrichReport, contextLines, relatedReason, findRelatedReports, githubFailureHint, extrasFromReply, noteBugReply, handleThreadDelete, START_COOLDOWN_S,
    reportRepo, sameAddonFlavors, draftFromPaste, offerPastedReport, draftPrompt, createPost, fileReport, checkSetup, announceShippedFixes, buildOverview,
};
