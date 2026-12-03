/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/InfractionSchema', () => ({ countDocuments: jest.fn().mockResolvedValue(0) }));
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
