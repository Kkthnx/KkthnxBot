/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Throttled error alerts still say how many errors they skipped.

const { DiscordErrorTransport } = require('../src/utils/errorAlerts');

function transport() {
    const send = jest.fn(async () => {});
    const t = new DiscordErrorTransport({ client: { channels: { cache: new Map([['c', { send }]]) } }, channelId: 'c', throttleMs: 5000 });
    return { t, send };
}
const footer = call => call[0].embeds[0].data.footer.text;

test('errors inside the window are counted and reported with the next alert', () => {
    jest.useFakeTimers();
    const { t, send } = transport();
    const log = msg => t.log({ level: 'error', message: msg }, () => {});
    log('first');
    log('second');
    log('third');
    expect(send).toHaveBeenCalledTimes(1);
    expect(footer(send.mock.calls[0])).toBe('Shard 0');
    jest.advanceTimersByTime(6000);
    log('fourth');
    expect(send).toHaveBeenCalledTimes(2);
    expect(footer(send.mock.calls[1])).toMatch(/2 more errors since the last alert/);
    jest.useRealTimers();
});

test('warnings never alert', () => {
    const { t, send } = transport();
    t.log({ level: 'warn', message: 'meh' }, () => {});
    expect(send).not.toHaveBeenCalled();
});
