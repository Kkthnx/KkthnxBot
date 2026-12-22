/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Discord turns a paste over the message limit into a message.txt attachment.
// Long Lua errors and full bug reports arrive that way more often than not, so
// anything that reads pastes has to read those files too.

const logger = require('./logger');

const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;
// Only Discord's own file hosts are fetched.
const HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

function textAttachment(message) {
    const files = message?.attachments ? [...message.attachments.values()] : [];
    return files.find(a => {
        if (!String(a.contentType || '').startsWith('text/plain') || !(a.size > 0 && a.size <= MAX_BYTES)) return false;
        try {
            const url = new URL(a.url);
            return url.protocol === 'https:' && HOSTS.has(url.hostname);
        } catch {
            return false;
        }
    }) || null;
}

// Several features look at the same message, so its file is fetched once.
const reads = new WeakMap();

/** The message text plus the text of its first .txt file. Never throws. */
function readFullText(message) {
    if (!textAttachment(message)) return Promise.resolve(String(message?.content || ''));
    if (!reads.has(message)) reads.set(message, fetchFullText(message));
    return reads.get(message);
}

async function fetchFullText(message) {
    const content = String(message?.content || '');
    const file = textAttachment(message);
    try {
        const res = await fetch(file.url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        return content ? `${content}\n${text}` : text;
    } catch (err) {
        // Not remembered, so a later try can still succeed.
        reads.delete(message);
        logger.warn(`[TEXT] Could not read an attached text file: ${err.message}`);
        return content;
    }
}

module.exports = { textAttachment, readFullText, MAX_BYTES };
