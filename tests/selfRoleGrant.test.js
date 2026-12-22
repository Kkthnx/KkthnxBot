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
    const interaction = { guild, member, values: ['game', 'admin'], deferReply: jest.fn(async () => {}), editReply: jest.fn(async () => {}) };
    await handleSelfRoleSelect(interaction);
    expect(member.roles.add).toHaveBeenCalledTimes(1);
    expect(member.roles.add).toHaveBeenCalledWith('game');
});

describe('several changes at once', () => {
    const many = ['a', 'b', 'c'];
    const all = new Map(many.map(id => [id, role(id)]));
    const bigGuild = { ...guild, roles: { cache: all } };

    function pick({ set }) {
        getGuildConfig.mockResolvedValue({ selfRoles: many.map(id => ({ roleId: id, label: id })) });
        const roleManager = {
            // c is dropped, "other" is not on the menu, and g is @everyone.
            cache: new Map([['c', {}], ['other', {}], ['g', {}]]),
            set, add: jest.fn(async () => {}), remove: jest.fn(async () => {}),
        };
        return {
            guild: bigGuild, member: { roles: roleManager }, values: ['a', 'b'],
            deferReply: jest.fn(async () => {}), editReply: jest.fn(async () => {}),
        };
    }

    test('acknowledges first, then makes one call that keeps unrelated roles', async () => {
        const set = jest.fn(async () => {});
        const i = pick({ set });
        await handleSelfRoleSelect(i);
        expect(i.deferReply.mock.invocationCallOrder[0]).toBeLessThan(set.mock.invocationCallOrder[0]);
        expect([...set.mock.calls[0][0]].sort()).toEqual(['a', 'b', 'other']);
        expect(i.member.roles.add).not.toHaveBeenCalled();
    });

    test('falls back to one role at a time, so one bad role does not block the rest', async () => {
        const i = pick({ set: jest.fn(async () => { throw new Error('Missing Permissions'); }) });
        i.member.roles.add.mockImplementation(async (id) => { if (id === 'a') throw new Error('no'); });
        await handleSelfRoleSelect(i);
        expect(i.member.roles.remove).toHaveBeenCalledWith('c');
        const text = i.editReply.mock.calls[0][0].embeds[0].data.description;
        expect(text).toContain('**Added:** <@&b>');
        expect(text).toContain('update 1 role');
    });
});

test('the picker hides a role with staff permissions', () => {
    const row = buildSelfRolesRow(selfRoles, null, guild);
    const values = row.components[0].options.map(o => o.data.value);
    expect(values).toEqual(['game']);
});
