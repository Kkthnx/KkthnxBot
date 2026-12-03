/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// A listed role that has staff permissions is never handed out, even if it
// was added to the menu before it gained them.

jest.mock('../src/utils/guildConfigCache', () => ({ getGuildConfig: jest.fn() }));

const { PermissionFlagsBits, PermissionsBitField } = require('discord.js');
const { getGuildConfig } = require('../src/utils/guildConfigCache');
const { handleSelfRoleSelect, buildSelfRolesRow } = require('../src/utils/selfRoleManager');

const role = (id, perms = []) => ({ id, position: 2, managed: false, permissions: new PermissionsBitField(perms) });
const roles = new Map([['game', role('game')], ['admin', role('admin', [PermissionFlagsBits.Administrator])]]);
const guild = { id: 'g', roles: { cache: roles }, members: { me: { roles: { highest: { comparePositionTo: r => 10 - r.position } } } } };
const selfRoles = [{ roleId: 'game', label: 'Game' }, { roleId: 'admin', label: 'Admin' }];

test('only the safe role is given, even when both are picked', async () => {
    getGuildConfig.mockResolvedValue({ selfRoles });
    const member = { roles: { cache: new Map(), add: jest.fn(async () => {}), remove: jest.fn(async () => {}) } };
    const interaction = { guild, member, values: ['game', 'admin'], reply: jest.fn(async () => {}) };
    await handleSelfRoleSelect(interaction);
    expect(member.roles.add).toHaveBeenCalledTimes(1);
    expect(member.roles.add).toHaveBeenCalledWith('game');
});

test('the picker hides a role with staff permissions', () => {
    const row = buildSelfRolesRow(selfRoles, null, guild);
    const values = row.components[0].options.map(o => o.data.value);
    expect(values).toEqual(['game']);
});
