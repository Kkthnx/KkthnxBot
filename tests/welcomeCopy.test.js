/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { welcomeText, helpChannels } = require('../src/utils/welcomeCopy');

// A guild stub whose channel cache answers find like a Collection.
function guildWith(names) {
    const list = names.map((name, i) => ({ id: String(100000000000000000n + BigInt(i)), name }));
    return { channels: { cache: { find: fn => list.find(fn) } } };
}

describe('welcome copy', () => {
    test('links the shared help channel when there is no flavor split', () => {
        const guild = guildWith(['help', 'rules']);
        expect(helpChannels(guild)).toBe('<#100000000000000000>');
        expect(welcomeText(guild)).not.toContain('help-retail');
    });

    test('links both flavor channels when they exist', () => {
        const guild = guildWith(['help-retail', 'help-classic']);
        expect(helpChannels(guild)).toBe('<#100000000000000000> or <#100000000000000001>');
    });

    test('puts the rules step first only when the gate is on', () => {
        const guild = guildWith(['rules']);
        expect(welcomeText(guild)).not.toContain('I agree');
        const gated = welcomeText(guild, { gate: true });
        expect(gated).toContain('<#100000000000000000>');
        expect(gated.indexOf('I agree')).toBeLessThan(gated.indexOf('New here?'));
    });
});
