/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Which roles members may hand themselves, through the /roles picker or a
// reaction-role menu. Both used to accept any role below the bot, so a staff
// member with Manage Roles could list a role carrying Administrator or Ban
// Members and every member could take it with one click.

const { PermissionFlagsBits } = require('discord.js');

// Permissions that let someone moderate, reconfigure the server, or ping
// everyone. A role with any of these is never self-assignable.
const STAFF_PERMISSIONS = [
    'Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks',
    'ManageMessages', 'ManageThreads', 'ManageNicknames', 'ManageEvents', 'ManageGuildExpressions',
    'BanMembers', 'KickMembers', 'ModerateMembers', 'MentionEveryone', 'ViewAuditLog',
].map(name => PermissionFlagsBits[name]).filter(flag => flag !== undefined);

/** Whether a role carries any permission that must not be self-assigned. */
function hasStaffPermissions(role) {
    const perms = role && role.permissions;
    if (!perms || typeof perms.has !== 'function') return false;
    // checkAdmin false: Administrator is in the list on its own, and the check
    // should name what the role itself holds.
    return STAFF_PERMISSIONS.some(flag => perms.has(flag, false));
}

/**
 * Whether members may be given this role without staff involvement. Checked
 * again at hand-out time, since a role's permissions can change after it was
 * added to a menu.
 */
function isSelfAssignable(role, guild) {
    if (!role || !guild) return false;
    if (role.managed || role.id === guild.id) return false;
    if (hasStaffPermissions(role)) return false;
    const me = guild.members && guild.members.me;
    return Boolean(me && me.roles.highest.comparePositionTo(role) > 0);
}

/**
 * Why a staff member cannot add this role to a self-assign menu, or null when
 * they can. They also have to outrank it, so Manage Roles can't be used to give
 * out a role above the staff member's own.
 */
function selfAssignBlock(role, guild, staffMember) {
    if (role.managed || role.id === guild.id) return 'That role is managed by Discord or an integration and cannot be self-assigned.';
    if (hasStaffPermissions(role)) return `${role} has moderation or server permissions, so members cannot be allowed to take it themselves.`;
    const me = guild.members.me;
    if (!me || me.roles.highest.comparePositionTo(role) <= 0) return `My highest role must be **above** ${role} for me to assign it. Move my role up.`;
    if (guild.ownerId !== staffMember.id && staffMember.roles.highest.comparePositionTo(role) <= 0) {
        return `You can only add roles below your own highest role, and ${role} is not.`;
    }
    return null;
}

module.exports = { STAFF_PERMISSIONS, hasStaffPermissions, isSelfAssignable, selfAssignBlock };
