/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/InfractionSchema', () => ({ countDocuments: jest.fn().mockResolvedValue(0), create: jest.fn().mockResolvedValue({}) }));
jest.mock('../src/utils/guildConfigCache', () => ({ getGuildConfig: jest.fn() }));
jest.mock('../src/utils/auditLog', () => ({ getModLogChannel: jest.fn().mockResolvedValue(null) }));
jest.mock('../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const Infraction = require('../src/database/InfractionSchema');
const { getGuildConfig } = require('../src/utils/guildConfigCache');
const { checkStrikeEscalation, AUTOMOD_REASON_RE } = require('../src/utils/moderationManager');

const args = { guild: { id: 'g1', name: 'G' }, member: null, targetUser: { id: 'u1' }, moderator: { id: 'm1', tag: 'm#1' } };

beforeEach(() => jest.clearAllMocks());

describe('strike counting', () => {
    test('leaves auto-mod warns out when autoModStrikes is off', async () => {
        getGuildConfig.mockResolvedValue({ autoModStrikes: false });
        await checkStrikeEscalation(args);
        const query = Infraction.countDocuments.mock.calls[0][0];
        expect(query.reason).toEqual({ $not: AUTOMOD_REASON_RE });
    });

    test('counts every warn when autoModStrikes is on', async () => {
        getGuildConfig.mockResolvedValue({ autoModStrikes: true });
        await checkStrikeEscalation(args);
        expect(Infraction.countDocuments.mock.calls[0][0].reason).toBeUndefined();
    });

    test('the marker matches what auto-mod writes and nothing a moderator would', () => {
        expect(AUTOMOD_REASON_RE.test('Auto-mod: posted an invite link')).toBe(true);
        expect(AUTOMOD_REASON_RE.test('Spamming in #help (Auto-mod: missed it)')).toBe(false);
    });
});

describe('escalation timeout against one already running', () => {
    const memberUntil = until => ({ moderatable: true, communicationDisabledUntilTimestamp: until, timeout: jest.fn().mockResolvedValue() });
    const run = member => {
        getGuildConfig.mockResolvedValue({ strikeTimeoutMinutes: 60 });
        Infraction.countDocuments.mockResolvedValueOnce(3);
        const targetUser = { id: 'u1', tag: 'u#1', send: jest.fn().mockResolvedValue(null), displayAvatarURL: () => null };
        return checkStrikeEscalation({ ...args, member, targetUser });
    };

    test('a longer timeout stands', async () => {
        const member = memberUntil(Date.now() + 7 * 86400000);
        expect(await run(member)).toContain('longer');
        expect(member.timeout).not.toHaveBeenCalled();
        expect(Infraction.create).not.toHaveBeenCalled();
    });

    test.each([['none', null], ['an expired', Date.now() - 1000], ['a shorter', Date.now() + 60000]])('%s timeout is replaced', async (_name, until) => {
        const member = memberUntil(until);
        await run(member);
        expect(member.timeout).toHaveBeenCalledWith(3600000, expect.any(String));
    });
});
