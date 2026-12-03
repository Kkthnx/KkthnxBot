/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Members must never be able to hand themselves a role that moderates or
// reconfigures the server, through either self-role path.

const { PermissionFlagsBits, PermissionsBitField } = require('discord.js');
const { hasStaffPermissions, isSelfAssignable, selfAssignBlock } = require('../src/utils/roleSafety');

const role = ({ id = 'r1', position = 5, perms = [], managed = false } = {}) => ({
    id, position, managed,
    permissions: new PermissionsBitField(perms),
    toString: () => `<@&${id}>`,
});
const ranked = position => ({ roles: { highest: { comparePositionTo: r => position - r.position } } });
const guild = ({ botPosition = 10 } = {}) => ({ id: 'g', ownerId: 'owner', members: { me: ranked(botPosition) } });

describe('hasStaffPermissions', () => {
    test('plain game and ping roles are fine', () => {
        expect(hasStaffPermissions(role({ perms: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.ChangeNickname] }))).toBe(false);
    });

    test('administration, moderation and mass pings are caught', () => {
        for (const flag of ['Administrator', 'BanMembers', 'ManageRoles', 'ModerateMembers', 'MentionEveryone']) {
            expect(hasStaffPermissions(role({ perms: [PermissionFlagsBits[flag]] }))).toBe(true);
        }
    });
});

describe('isSelfAssignable', () => {
    test('a plain role below the bot can be given out', () => {
        expect(isSelfAssignable(role(), guild())).toBe(true);
    });

    test('staff roles, managed roles, @everyone and roles above the bot cannot', () => {
        expect(isSelfAssignable(role({ perms: [PermissionFlagsBits.Administrator] }), guild())).toBe(false);
        expect(isSelfAssignable(role({ managed: true }), guild())).toBe(false);
        expect(isSelfAssignable(role({ id: 'g' }), guild())).toBe(false);
        expect(isSelfAssignable(role({ position: 12 }), guild())).toBe(false);
        expect(isSelfAssignable(undefined, guild())).toBe(false);
    });
});

describe('selfAssignBlock', () => {
    test('allows a plain role the staff member outranks', () => {
        expect(selfAssignBlock(role(), guild(), { id: 'mod', ...ranked(8) })).toBeNull();
    });

    test('refuses a role with staff permissions', () => {
        expect(selfAssignBlock(role({ perms: [PermissionFlagsBits.BanMembers] }), guild(), { id: 'mod', ...ranked(8) })).toMatch(/moderation or server permissions/);
    });

    test('refuses a role at or above the staff member, unless they own the server', () => {
        expect(selfAssignBlock(role({ position: 8 }), guild(), { id: 'mod', ...ranked(8) })).toMatch(/below your own highest role/);
        expect(selfAssignBlock(role({ position: 8 }), guild(), { id: 'owner', ...ranked(1) })).toBeNull();
    });

    test('refuses a role the bot cannot reach', () => {
        expect(selfAssignBlock(role({ position: 11 }), guild(), { id: 'owner', ...ranked(20) })).toMatch(/My highest role/);
    });
});
