/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/ReminderSchema', () => ({ find: jest.fn(), findOneAndDelete: jest.fn() }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const Reminder = require('../src/database/ReminderSchema');
const { processDueReminders } = require('../src/utils/reminderManager');

const row = { _id: 'r1', userId: '200000000000000000', channelId: '300000000000000000', message: 'check the build' };

function setup(channel) {
    Reminder.find.mockReturnValue({ limit: () => Promise.resolve([row]) });
    Reminder.findOneAndDelete.mockReturnValue({ lean: () => ({ catch: () => Promise.resolve(row) }) });
    const user = { send: jest.fn().mockResolvedValue({}) };
    const client = {
        guilds: { cache: new Map([['g1', {}]]) },
        channels: { cache: new Map(channel ? [[row.channelId, channel]] : []) },
        users: { fetch: jest.fn().mockResolvedValue(user) },
    };
    return { client, user };
}

describe('reminder delivery', () => {
    test('posts in the channel when it can', async () => {
        const channel = { send: jest.fn().mockResolvedValue({}) };
        const { client, user } = setup(channel);
        await processDueReminders(client);
        expect(channel.send).toHaveBeenCalledTimes(1);
        expect(user.send).not.toHaveBeenCalled();
    });

    test('falls back to a DM when the channel post fails', async () => {
        const channel = { send: jest.fn().mockRejectedValue(new Error('Missing Permissions')) };
        const { client, user } = setup(channel);
        await processDueReminders(client);
        expect(user.send).toHaveBeenCalledTimes(1);
        expect(user.send.mock.calls[0][0]).toContain('check the build');
    });

    test('DMs when the channel is gone', async () => {
        const { client, user } = setup(null);
        await processDueReminders(client);
        expect(user.send).toHaveBeenCalledTimes(1);
    });
});
