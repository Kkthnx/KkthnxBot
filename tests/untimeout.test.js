/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/utils/moderationManager', () => ({
    blockReason: jest.fn().mockReturnValue(null),
    tryRecordInfraction: jest.fn().mockResolvedValue(true),
    notifyTarget: jest.fn().mockResolvedValue(null),
    auditReason: jest.fn((tag, reason) => `${tag}: ${reason}`),
    RECORD_FAILED_NOTE: 'no record',
}));

const mod = require('../src/utils/moderationManager');
const Infraction = require('../src/database/InfractionSchema');
const untimeout = require('../src/commands/moderation/untimeout');

function setup({ member = {} } = {}) {
    const m = member && { id: 'u1', isCommunicationDisabled: () => true, timeout: jest.fn().mockResolvedValue(), ...member };
    return {
        member: m,
        user: { id: 'mod', tag: 'mod#1' },
        guild: { id: 'g1', name: 'G' },
        options: { getUser: () => ({ id: 'u1', tag: 'u#1' }), getMember: () => m, getString: () => 'talked it over' },
        reply: jest.fn().mockResolvedValue(), deferReply: jest.fn().mockResolvedValue(), editReply: jest.fn().mockResolvedValue(),
    };
}

beforeEach(() => { jest.clearAllMocks(); mod.blockReason.mockReturnValue(null); mod.tryRecordInfraction.mockResolvedValue(true); });

describe('/untimeout', () => {
    test('lifts the timeout, records it and tells the member', async () => {
        const i = setup();
        await untimeout.execute(i);
        expect(i.member.timeout).toHaveBeenCalledWith(null, 'mod#1: talked it over');
        expect(mod.tryRecordInfraction).toHaveBeenCalledWith(expect.objectContaining({ type: 'untimeout', reason: 'talked it over' }));
        expect(mod.notifyTarget).toHaveBeenCalled();
        expect(i.editReply.mock.calls[0][0].content).toContain('talked it over');
    });

    test('hierarchy, absent members and members without a timeout are refused', async () => {
        const blocked = setup();
        mod.blockReason.mockReturnValueOnce('nope');
        const absent = setup({ member: null });
        const free = setup({ member: { isCommunicationDisabled: () => false } });
        for (const i of [blocked, absent, free]) {
            await untimeout.execute(i);
            expect(i.reply).toHaveBeenCalledTimes(1);
            expect(i.deferReply).not.toHaveBeenCalled();
        }
        expect(blocked.member.timeout).not.toHaveBeenCalled();
        expect(free.member.timeout).not.toHaveBeenCalled();
    });

    test('a refused action is neither recorded nor announced to the member', async () => {
        const i = setup({ member: { timeout: jest.fn().mockRejectedValue(new Error('Missing Permissions')) } });
        await untimeout.execute(i);
        expect(mod.tryRecordInfraction).not.toHaveBeenCalled();
        expect(mod.notifyTarget).not.toHaveBeenCalled();
        expect(i.editReply.mock.calls[0][0].content).toContain('Missing Permissions');
    });

    test('the record type is one the schema and the log wording know', () => {
        const doc = new Infraction({ guildId: 'g', userId: 'u', moderatorId: 'm', type: 'untimeout' });
        expect(doc.validateSync()).toBeUndefined();
        expect(jest.requireActual('../src/utils/moderationManager').ACTION_VERB.untimeout).toBeDefined();
    });
});
