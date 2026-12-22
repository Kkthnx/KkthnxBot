/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// A shard that dies must come back, without hammering Discord when it dies
// before ever logging in (a bad token, no DNS at boot).

const { EventEmitter } = require('events');
const { superviseShard } = require('../src/utils/shardSupervisor');
const { backoffFor } = require('../src/utils/spawnBackoff');

const log = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

function makeShard() {
    const shard = new EventEmitter();
    shard.id = 0;
    shard.spawn = jest.fn(async () => ({}));
    superviseShard(shard, log);
    return shard;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
});

test('a shard that keeps dying before ready waits longer each time', async () => {
    const shard = makeShard();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
        shard.emit('death', { exitCode: 1 });
        await jest.advanceTimersByTimeAsync(backoffFor(null, attempt) - 1);
        expect(shard.spawn).toHaveBeenCalledTimes(attempt - 1);
        await jest.advanceTimersByTimeAsync(1);
        expect(shard.spawn).toHaveBeenCalledTimes(attempt);
    }
});

test('a shard that was running is respawned at once, and starts the count over', async () => {
    const shard = makeShard();
    shard.emit('death', { exitCode: 1 });
    await jest.advanceTimersByTimeAsync(backoffFor(null, 1));
    shard.emit('ready');
    shard.emit('death', { exitCode: 1 });
    await jest.advanceTimersByTimeAsync(0);
    expect(shard.spawn).toHaveBeenCalledTimes(2);

    // Ready is per run: this one died before getting there.
    shard.emit('death', { exitCode: 1 });
    await jest.advanceTimersByTimeAsync(backoffFor(null, 1) - 1);
    expect(shard.spawn).toHaveBeenCalledTimes(2);
});

test('a failed respawn and a shard error are logged, never thrown', async () => {
    const shard = makeShard();
    shard.spawn.mockRejectedValue(new Error('took too long'));
    shard.emit('ready');
    shard.emit('death', { exitCode: 1 });
    await jest.advanceTimersByTimeAsync(0);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('took too long'));
    expect(() => shard.emit('error', new Error('boom'))).not.toThrow();
});

test('a restarted shard gets longer than the 30 second default to load', async () => {
    const shard = makeShard();
    shard.emit('death', { exitCode: 1 });
    await jest.runOnlyPendingTimersAsync();
    expect(shard.spawn.mock.calls[0][0]).toBeGreaterThanOrEqual(5 * 60 * 1000);
});
