/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Every call style keeps what it was given: a string detail after the label,
// and the label in front of an Error's stack.

const TransportStream = require('winston-transport');
const logger = require('../src/utils/logger');

const MESSAGE = Symbol.for('message');

function capture() {
    const lines = [];
    const t = new TransportStream({ log(info, cb) { lines.push(info); cb(); } });
    logger.add(t);
    return { lines, done: () => logger.remove(t) };
}

let cap;
beforeEach(() => {
    logger.transports.forEach(t => { t.silent = true; });
    cap = capture();
});
afterEach(() => cap.done());

test('a string detail after the label is kept', () => {
    logger.warn('[DEPLOY] Lookup failed:', 'timed out');
    expect(cap.lines[0].message).toBe('[DEPLOY] Lookup failed: timed out');
});

test('several plain extras are all kept', () => {
    logger.error('Counts', 'a', 3);
    expect(cap.lines[0].message).toBe('Counts a 3');
});

test('an Error keeps its label and its stack', () => {
    logger.error('[TICKET] Transcript failed:', new TypeError('boom'));
    const out = cap.lines[0][MESSAGE];
    expect(out).toContain('[TICKET] Transcript failed: boom');
    expect(out).toContain('TypeError: boom');
});

test('an Error after a string is not lost', () => {
    logger.error('Step', 'two', new Error('inner'));
    expect(cap.lines[0].message).toBe('Step two inner');
    expect(cap.lines[0].stack).toContain('Error: inner');
});

test('a bare Error prints its stack once', () => {
    logger.error(new Error('alone'));
    const out = cap.lines[0][MESSAGE];
    expect(out.match(/alone/g)).toHaveLength(1);
});

test('renderEntry leaves a plain message alone', () => {
    expect(logger.renderEntry({ message: 'hi' })).toBe('hi');
});
