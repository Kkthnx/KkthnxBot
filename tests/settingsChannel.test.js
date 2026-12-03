/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */


const { parseChannelId } = require('../src/commands/settings');

describe('settings channel values', () => {
    test('accepts a channel mention', () => {
        expect(parseChannelId('<#123456789012345678>')).toBe('123456789012345678');
    });

    test('accepts a bare ID with spaces around it', () => {
        expect(parseChannelId(' 123456789012345678 ')).toBe('123456789012345678');
    });

    test('rejects names and other mentions', () => {
        expect(parseChannelId('mod-log')).toBeNull();
        expect(parseChannelId('<@123456789012345678>')).toBeNull();
        expect(parseChannelId('')).toBeNull();
    });
});
