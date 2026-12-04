/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// A menu cache that failed to load at startup retries instead of leaving every
// reaction-role menu dead until a restart.

jest.mock('../src/database/ReactionRoleSchema', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const ReactionRole = require('../src/database/ReactionRoleSchema');
const rr = require('../src/utils/reactionRoleManager');

const found = docs => ({ lean: async () => docs });
const failed = () => ({ lean: async () => { throw new Error('db down'); } });

afterEach(() => jest.useRealTimers());

test('a failed load retries and the menu then answers reactions', async () => {
    jest.useFakeTimers();
    ReactionRole.find.mockReturnValueOnce(failed()).mockReturnValueOnce(found([{ messageId: 'menu1' }]));

    expect(await rr.loadMenuCache()).toBe(false);
    await jest.advanceTimersByTimeAsync(60 * 1000);
    expect(ReactionRole.find).toHaveBeenCalledTimes(2);

    // The menu is now known, so a reaction on it reaches the database lookup.
    ReactionRole.findOne.mockResolvedValue(null);
    await rr.handleReactionRole({ message: { id: 'menu1', guild: {} }, emoji: { name: 'x' } }, { id: 'u' }, true);
    expect(ReactionRole.findOne).toHaveBeenCalledWith({ messageId: 'menu1' });
});

test('repeated failures keep a single retry pending', async () => {
    jest.useFakeTimers();
    ReactionRole.find.mockReturnValue(failed());
    await rr.loadMenuCache();
    await rr.loadMenuCache();
    expect(jest.getTimerCount()).toBe(1);
    jest.clearAllTimers();
});
