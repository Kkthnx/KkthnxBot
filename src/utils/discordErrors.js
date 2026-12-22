/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Unknown Channel and Unknown Message.
const GONE_CODES = new Set([10003, 10008]);

/**
 * Whether Discord says the thing itself no longer exists. An outage, a rate
 * limit or lost access says nothing about that, so callers must not throw away
 * what they stored about it.
 */
function isGone(err) {
    return GONE_CODES.has(err?.code);
}

module.exports = { isGone };
