/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// A boot only skips command registration when the same commands went up
// recently. Changed commands register right away.

jest.mock('../src/database/BotStateSchema', () => ({}));

const { commandHash, shouldSkipRegister } = require('../src/utils/registerCommands');

const body = [{ name: 'faq', description: 'Answers' }];
const NOW = Date.parse('2026-12-03T12:00:00Z');
const minutesAgo = (m) => new Date(NOW - m * 60000);

describe('shouldSkipRegister', () => {
    test('skips when the same commands were registered recently', () => {
        const state = { lastCommandRegisterAt: minutesAgo(5), lastCommandHash: commandHash(body) };
        expect(shouldSkipRegister(state, commandHash(body), NOW)).toBe(true);
    });

    test('registers when the commands changed, however recent the last one was', () => {
        const state = { lastCommandRegisterAt: minutesAgo(5), lastCommandHash: commandHash(body) };
        const changed = commandHash([...body, { name: 'ticket', description: 'Open a ticket' }]);
        expect(shouldSkipRegister(state, changed, NOW)).toBe(false);
    });

    test('registers when no hash was stored yet', () => {
        expect(shouldSkipRegister({ lastCommandRegisterAt: minutesAgo(5) }, commandHash(body), NOW)).toBe(false);
    });

    test('registers once the interval has passed', () => {
        const state = { lastCommandRegisterAt: minutesAgo(120), lastCommandHash: commandHash(body) };
        expect(shouldSkipRegister(state, commandHash(body), NOW)).toBe(false);
    });

    test('registers with no saved state', () => {
        expect(shouldSkipRegister(null, commandHash(body), NOW)).toBe(false);
    });
});
