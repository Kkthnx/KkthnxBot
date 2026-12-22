/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// The bot outranks most staff, so a command that only checks the bot's own
// position lets someone act on roles above their own.

jest.mock('../src/utils/guildConfigCache', () => ({
    getGuildConfig: jest.fn(), getOrCreateGuildConfig: jest.fn(), invalidateGuildConfig: jest.fn(),
}));

const { PermissionFlagsBits: P, PermissionsBitField } = require('discord.js');
const { getGuildConfig, getOrCreateGuildConfig } = require('../src/utils/guildConfigCache');
const roles = require('../src/commands/roles/roles');
const verify = require('../src/commands/verify');
const { handleVerifyButton } = require('../src/utils/verifyManager');

const role = (id, position, perms = 0n) => ({
    id, name: id, position, managed: false, deletable: position < 50, permissions: new PermissionsBitField(perms),
    comparePositionTo: other => position - other.position, delete: jest.fn(async () => {}), toString: () => `<@&${id}>`,
});

function interactionFor(target, { sub, ownerId = 'owner', userId = 'staff' }) {
    return {
        guild: {
            id: 'g', ownerId, roles: { cache: new Map([[target.id, target]]) },
            members: { me: { permissions: new PermissionsBitField(P.ManageRoles), roles: { highest: role('bot', 50) } } },
        },
        member: { id: userId, permissions: new PermissionsBitField(P.ManageRoles | P.ManageGuild), roles: { highest: role('staff', 5) } },
        options: { getSubcommand: () => sub, getRole: () => target, getBoolean: () => true },
        reply: jest.fn(async () => {}),
    };
}

let cfg;
beforeEach(() => {
    cfg = { selfRoles: [], verifyRoleId: null, save: jest.fn(async () => {}) };
    getOrCreateGuildConfig.mockResolvedValue(cfg);
});

describe('/roles remove delete_role', () => {
    test('refuses to delete a role above the staff member', async () => {
        const target = role('admin', 40);
        const i = interactionFor(target, { sub: 'remove' });
        await roles.execute(i);
        expect(target.delete).not.toHaveBeenCalled();
        expect(i.reply.mock.calls[0][0].content).toMatch(/below your own highest role/);
    });

    test('still deletes a role below them, and any role for the owner', async () => {
        const low = role('game', 2);
        await roles.execute(interactionFor(low, { sub: 'remove' }));
        expect(low.delete).toHaveBeenCalled();

        const high = role('admin', 40);
        await roles.execute(interactionFor(high, { sub: 'remove', userId: 'owner' }));
        expect(high.delete).toHaveBeenCalled();
    });
});

describe('/verify setup', () => {
    test.each([
        ['has staff permissions', role('mod', 3, P.BanMembers)],
        ['is above the staff member', role('vip', 40)],
    ])('refuses a role that %s', async (_label, target) => {
        const i = interactionFor(target, { sub: 'setup' });
        await verify.execute(i);
        expect(cfg.verifyRoleId).toBeNull();
        expect(i.reply.mock.calls[0][0].allowedMentions).toEqual({ parse: [] });
    });

    test('accepts a plain role below them', async () => {
        await verify.execute(interactionFor(role('member', 2), { sub: 'setup' }));
        expect(cfg.verifyRoleId).toBe('member');
    });
});

test('the verify button never gives a role that gained staff permissions', async () => {
    getGuildConfig.mockResolvedValue({ verifyRoleId: 'admin' });
    const i = interactionFor(role('admin', 3, P.Administrator), {});
    i.member.roles = { cache: new Map(), add: jest.fn(async () => {}) };
    await handleVerifyButton(i);
    expect(i.member.roles.add).not.toHaveBeenCalled();
});
