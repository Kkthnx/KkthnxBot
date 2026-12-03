/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const mongoose = require('mongoose');

// A support question the bot could not answer, or an answer the asker marked
// "Not it". Staff turn the common ones into FAQ entries. Rows expire on their
// own after 30 days, so the bot never keeps member messages for long.
const RETAIN_SECONDS = 30 * 24 * 60 * 60;

const unansweredSchema = new mongoose.Schema({
    guildId: { type: String, required: true },
    channelId: { type: String, required: true },
    userId: { type: String, required: true },
    text: { type: String, required: true },
    // The FAQ entry the bot offered when the asker said it was not it.
    missedTag: { type: String, default: null },
    createdAt: { type: Date, default: Date.now, expires: RETAIN_SECONDS },
});

unansweredSchema.index({ guildId: 1, createdAt: -1 });
unansweredSchema.index({ guildId: 1, userId: 1 });

module.exports = mongoose.model('Unanswered', unansweredSchema);
module.exports.RETAIN_SECONDS = RETAIN_SECONDS;
