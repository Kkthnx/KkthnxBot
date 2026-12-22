/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const mongoose = require('mongoose');

// A community suggestion posted to the suggestion board. Members up/down-vote
// via buttons; managers approve or deny, which ends the vote.
const suggestionSchema = new mongoose.Schema({
    guildId: { type: String, required: true },
    channelId: { type: String, required: true },
    messageId: { type: String, required: true, unique: true },
    authorId: { type: String, required: true },
    text: { type: String, required: true },

    upvotes: { type: [String], default: [] },
    downvotes: { type: [String], default: [] },
    status: { type: String, enum: ['pending', 'approved', 'denied'], default: 'pending' },
    // Set together with the decision. The reason is shown on the post.
    decisionReason: { type: String, default: '' },
    decidedById: { type: String, default: null },
    decidedAt: { type: Date, default: null },
}, { timestamps: true });

module.exports = mongoose.model('Suggestion', suggestionSchema);
