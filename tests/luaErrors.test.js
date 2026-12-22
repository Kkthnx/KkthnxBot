/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

// Long Lua errors must move into a thread without losing the text, ordinary
// chat must never be touched, and known fixes must reach the right thread.

jest.mock('../src/database/TagSchema', () => ({ find: jest.fn() }));
jest.mock('../src/utils/guildConfigCache', () => ({ getGuildConfig: jest.fn() }));

const { ChannelType } = require('discord.js');
const Tag = require('../src/database/TagSchema');
const { getGuildConfig } = require('../src/utils/guildConfigCache');
const lua = require('../src/utils/luaErrors');

const CHANNEL = '123456789012345678';
const ENV = { LUA_ERROR_CHANNEL_IDS: `${CHANNEL}, nope` };

const STACK = [
    'Message: Interface/AddOns/KkthnxUI/Modules/Inventory/Bags.lua:212: attempt to index local \'slot\' (a nil value)',
    'Time: Wed Nov 19 20:14:02 2026',
    'Count: 1',
    'Stack: Interface/AddOns/KkthnxUI/Modules/Inventory/Bags.lua:212: in function <Interface/AddOns/KkthnxUI/Modules/Inventory/Bags.lua:200>',
    '[string "=[C]"]: in function `UpdateSlot\'',
    'Interface/AddOns/KkthnxUI/Modules/Inventory/Bags.lua:340: in function `Refresh\'',
    'Locals: self = <table> {',
    '}',
    'slot = nil',
].join('\n');

const BUGSACK = '1x Details/functions/profiles.lua:88: attempt to call field \'Thing\' (a nil value)\n[string "@Details/functions/profiles.lua"]:88: in function <...>';
const BLOCKED = "AddOn 'KkthnxUI' tried to call the protected function 'CastSpellByName()'.";

beforeEach(() => {
    jest.clearAllMocks();
    getGuildConfig.mockResolvedValue({ luaFixes: [] });
    Tag.find.mockReturnValue({ lean: async () => [] });
});

describe('parseLuaError', () => {
    test('reads a full error with stack', () => {
        const p = lua.parseLuaError(STACK);
        expect(p).toMatchObject({ addon: 'KkthnxUI', file: 'Bags.lua', line: 212 });
        expect(p.message).toMatch(/attempt to index local 'slot'/);
        expect(lua.isLong(p)).toBe(true);
    });

    test('reads an error-catcher line without the Interface prefix', () => {
        expect(lua.parseLuaError(BUGSACK)).toMatchObject({ addon: 'Details', file: 'profiles.lua', line: 88 });
    });

    test('reads a protected call block', () => {
        expect(lua.parseLuaError(BLOCKED)).toMatchObject({ addon: 'KkthnxUI', file: null });
    });

    test('ignores code fences around the paste', () => {
        expect(lua.parseLuaError('```lua\n' + STACK + '\n```').text.startsWith('Message:')).toBe(true);
    });

    test('leaves ordinary chat alone, even with a file path in it', () => {
        expect(lua.parseLuaError('hey, my bags are broken after the update')).toBeNull();
        expect(lua.parseLuaError('Should I delete Interface/AddOns/KkthnxUI/Core.lua:12: or not?')).toBeNull();
        expect(lua.parseLuaError('')).toBeNull();
    });
});

describe('helpers', () => {
    test('thread name names the addon and spot, capped at 100', () => {
        expect(lua.threadName(lua.parseLuaError(STACK))).toBe('Lua error, KkthnxUI Bags.lua:212');
        expect(lua.threadName({ addon: 'x'.repeat(200), file: 'a.lua', line: 1 }).length).toBe(100);
    });

    test('preview keeps three short lines and cannot break the fence', () => {
        const p = lua.previewLines({ text: 'a\n' + 'b'.repeat(500) + '\nc```\nd' });
        expect(p.split('\n')).toHaveLength(3);
        expect(p.split('\n')[1].length).toBe(160);
        expect(p).not.toContain('```');
    });

    test('errors from other addons are flagged', () => {
        expect(lua.isOtherAddon({ addon: 'Details' })).toBe(true);
        expect(lua.isOtherAddon({ addon: 'KkthnxUI' })).toBe(false);
        expect(lua.isOtherAddon({ addon: 'KkthnxUI_Config' })).toBe(false);
    });

    test('fixes match case-insensitively and cap at three', () => {
        const fixes = ['bags.lua:212', 'nomatch', 'SLOT', 'nil value', 'Bags'].map((m, i) => ({ match: m, tag: `t${i}` }));
        expect(lua.matchFixes(fixes, STACK).map(f => f.tag)).toEqual(['t0', 't2', 't3']);
    });

    test('channel list keeps real ids only', () => {
        expect(lua.luaChannelIds(ENV)).toEqual([CHANNEL]);
    });

    test('thread body inlines a short error and files a long one, never over 2000', () => {
        const short = lua.buildThreadBody(lua.parseLuaError(STACK), 'u1', []);
        expect(short[0].content).toContain('```lua');
        expect(short[0].files).toBeUndefined();
        const big = lua.buildThreadBody({ ...lua.parseLuaError(STACK), text: STACK + '\n' + 'x'.repeat(5000) }, 'u1', [{ name: 'fix', content: 'y'.repeat(3000) }]);
        expect(big[0].files[0].name).toBe('lua-error.txt');
        for (const msg of big) expect(msg.content.length).toBeLessThanOrEqual(2000);
        expect(big[1].allowedMentions).toEqual({ parse: [] });
    });

    test('moved messages are remembered briefly', () => {
        lua.markMoved('m1', 0);
        expect(lua.wasMovedByBot('m1', 1000)).toBe(true);
        expect(lua.wasMovedByBot('m1', 61 * 1000)).toBe(false);
    });
});

function fakeMessage(content, { channelId = CHANNEL, deletable = true } = {}) {
    const thread = { send: jest.fn(async () => ({})) };
    const anchor = { startThread: jest.fn(async () => thread) };
    return {
        thread, anchor,
        message: {
            id: 'm9', content, channelId,
            guild: { id: 'g' },
            author: { id: 'u1', tag: 'user' },
            channel: { name: 'help-retail', type: ChannelType.GuildText, send: jest.fn(async () => anchor) },
            startThread: jest.fn(async () => thread),
            delete: jest.fn(async () => { if (!deletable) throw new Error('Missing Permissions'); }),
        },
    };
}

describe('handleLuaErrorMessage', () => {
    test('moves a long error into a thread and removes the paste', async () => {
        const { message, anchor, thread } = fakeMessage(STACK);
        expect(await lua.handleLuaErrorMessage(message, ENV)).toBe(true);
        const preview = message.channel.send.mock.calls[0][0];
        expect(preview.content).toContain('**KkthnxUI**');
        expect(preview.allowedMentions).toEqual({ parse: [] });
        expect(anchor.startThread.mock.calls[0][0].name).toBe('Lua error, KkthnxUI Bags.lua:212');
        expect(thread.send.mock.calls[0][0].content).toContain('attempt to index local');
        expect(message.delete).toHaveBeenCalled();
        expect(lua.wasMovedByBot('m9')).toBe(true);
    });

    test('keeps going when the paste cannot be removed', async () => {
        const { message, thread } = fakeMessage(STACK, { deletable: false });
        expect(await lua.handleLuaErrorMessage(message, ENV)).toBe(true);
        expect(thread.send).toHaveBeenCalled();
    });

    test('a thread that cannot be opened takes its preview away and leaves the paste', async () => {
        const { message, anchor } = fakeMessage(STACK);
        anchor.startThread.mockRejectedValue(new Error('Missing Permissions'));
        anchor.delete = jest.fn(async () => {});
        expect(await lua.handleLuaErrorMessage(message, ENV)).toBe(false);
        expect(anchor.delete).toHaveBeenCalled();
        expect(message.delete).not.toHaveBeenCalled();
    });

    test('a short error with no known fix is left alone', async () => {
        const { message } = fakeMessage(BUGSACK);
        expect(await lua.handleLuaErrorMessage(message, ENV)).toBe(false);
        expect(message.channel.send).not.toHaveBeenCalled();
        expect(message.startThread).not.toHaveBeenCalled();
    });

    test('a short error with a known fix gets a thread on the original message', async () => {
        getGuildConfig.mockResolvedValue({ luaFixes: [{ match: 'profiles.lua:88', tag: 'details-fix' }] });
        Tag.find.mockReturnValue({ lean: async () => [{ name: 'details-fix', content: 'Update Details.' }] });
        const { message, thread } = fakeMessage(BUGSACK);
        expect(await lua.handleLuaErrorMessage(message, ENV)).toBe(true);
        expect(message.delete).not.toHaveBeenCalled();
        expect(message.startThread).toHaveBeenCalled();
        expect(thread.send.mock.calls[0][0].content).toMatch(/comes from \*\*Details\*\*/);
        expect(thread.send.mock.calls[1][0].content).toContain('Update Details.');
    });

    test('channels outside the list are ignored', async () => {
        const { message } = fakeMessage(STACK, { channelId: '999999999999999999' });
        expect(await lua.handleLuaErrorMessage(message, ENV)).toBe(false);
        expect(getGuildConfig).not.toHaveBeenCalled();
    });

    test('ordinary chat in a support channel is ignored', async () => {
        const { message } = fakeMessage('how do I move the minimap?');
        expect(await lua.handleLuaErrorMessage(message, ENV)).toBe(false);
        expect(getGuildConfig).not.toHaveBeenCalled();
    });
});

const FRAME = '[KkthnxUI/Modules/Bags/Core.lua]:40: in function <...>';
const BLIZZARD = 'Blizzard_ActionBar/Mainline/ActionButton.lua:812: attempt to compare number with a secret value';

describe('error formats players paste', () => {
    test.each([
        "attempt to perform boolean test on local 'hp' (a secret value)",
        "attempt to get length of local 't' (a number value)",
        'attempted to index a forbidden table',
        'Usage: C_Spell.GetSpellInfo(spellIdentifier)',
        'script ran too long',
        "Couldn't find region named 'X'",
        'invalid order function for sorting',
        "unexpected symbol near '}'",
    ])('%s', (message) => {
        expect(lua.parseLuaError(`1x KkthnxUI/Core/API.lua:40: ${message}`)).toMatchObject({ addon: 'KkthnxUI', file: 'API.lua', line: 40, message });
    });

    test('a stack alone is enough', () => {
        expect(lua.parseLuaError(`1x KkthnxUI/Core/API.lua:40: something custom\n${FRAME}`)).not.toBeNull();
    });

    test.each([
        ['...ace/AddOns/KkthnxUI/Modules/Castbar.lua', 'KkthnxUI'],
        ['...dOns/KkthnxUI/Modules/Castbar.lua', 'KkthnxUI'],
        ['...ce\\AddOns\\Details\\Castbar.lua', 'Details'],
        ['...dules/UnitFrames/Castbar.lua', null],
        ['Interface/SharedXML/Castbar.lua', 'SharedXML'],
    ])('a path cut at the front: %s', (path, addon) => {
        expect(lua.parseLuaError(`4x ${path}:88: attempt to index field 'x' (a nil value)`)).toMatchObject({ addon, file: 'Castbar.lua', line: 88 });
    });

    test('a long export string is read quickly', () => {
        const started = Date.now();
        for (const chunk of ['a', 'abc/', 'a.', '../']) expect(lua.parseLuaError(chunk.repeat(Math.floor(64000 / chunk.length)))).toBeNull();
        expect(Date.now() - started).toBeLessThan(2000);
    });
});

describe('who an error is blamed on', () => {
    const intro = text => lua.buildThreadBody(lua.parseLuaError(text), 'u1', [])[0];

    test('an error in Blizzard code with KkthnxUI in the stack is not called another addon', () => {
        const first = intro(`${BLIZZARD}\n[!BugGrabber/BugGrabber.lua]:5: in function <...>\n${FRAME}`);
        expect(first.content).toContain('**KkthnxUI**');
        expect(first.content).not.toMatch(/turned off/);
        expect(first.components).toHaveLength(1);
    });

    test('taint names the addon when the stack does not', () => {
        expect(lua.culprit(lua.parseLuaError(`${BLIZZARD} (execution tainted by 'KkthnxUI')`))).toBe('KkthnxUI');
    });

    test('an error in Blizzard code called from another addon names that addon', () => {
        const first = intro(`${BLIZZARD}\n[Details/core.lua]:5: in function <...>`);
        expect(first.content).toMatch(/Try with Details turned off/);
        expect(first.components).toBeUndefined();
    });

    test('an error with only Blizzard code never asks to turn Blizzard code off', () => {
        const first = intro(BLIZZARD);
        expect(first.content).toMatch(/Blizzard/);
        expect(first.content).not.toMatch(/turned off/);
        expect(first.components).toBeUndefined();
    });

    test('a KkthnxUI thread offers the bug report button, another addon does not', () => {
        expect(intro(STACK).components[0].toJSON().components[0].custom_id).toBe('bug:start');
        expect(intro(BUGSACK).components).toBeUndefined();
    });
});

describe('files on a paste', () => {
    const files = list => new Map(list.map((f, n) => [String(n), { url: `https://cdn.discordapp.com/${f.name}`, size: 1000, contentType: 'image/png', ...f }]));
    const TXT = { name: 'message.txt', contentType: 'text/plain; charset=utf-8' };
    let realFetch;
    beforeEach(() => { realFetch = global.fetch; global.fetch = jest.fn(async () => ({ ok: true, text: async () => STACK })); });
    afterEach(() => { global.fetch = realFetch; });

    test('a screenshot moves into the thread before the paste is removed', async () => {
        const { message, thread } = fakeMessage(STACK);
        message.attachments = files([{ name: 'shot.png' }]);
        await lua.handleLuaErrorMessage(message, ENV);
        const carried = thread.send.mock.calls.at(-1)[0].files;
        expect(carried.map(f => f.name)).toEqual(['shot.png']);
        expect(thread.send.mock.invocationCallOrder.at(-1)).toBeLessThan(message.delete.mock.invocationCallOrder[0]);
    });

    test('a file that cannot be carried over keeps the paste', async () => {
        const failing = fakeMessage(STACK);
        failing.message.attachments = files([{ name: 'shot.png' }]);
        failing.thread.send.mockImplementation(async (p) => { if (p.files) throw new Error('too large'); });
        expect(await lua.handleLuaErrorMessage(failing.message, ENV)).toBe(true);
        expect(failing.message.delete).not.toHaveBeenCalled();

        const huge = fakeMessage(STACK);
        huge.message.attachments = files([{ name: 'clip.mp4', size: 200 * 1024 * 1024 }]);
        expect(await lua.handleLuaErrorMessage(huge.message, ENV)).toBe(true);
        expect(huge.thread.send).toHaveBeenCalledTimes(1);
        expect(huge.message.delete).not.toHaveBeenCalled();
    });

    test('an error pasted as message.txt is read, and the file is not carried over', async () => {
        const { message, thread } = fakeMessage('');
        message.attachments = files([TXT]);
        expect(await lua.handleLuaErrorMessage(message, ENV)).toBe(true);
        expect(thread.send).toHaveBeenCalledTimes(1);
        expect(thread.send.mock.calls[0][0].content).toContain('attempt to index local');
        expect(message.delete).toHaveBeenCalled();
    });

    test('a text file that could not be read is kept', async () => {
        global.fetch.mockRejectedValue(new Error('offline'));
        const { message, thread } = fakeMessage(STACK);
        message.attachments = files([TXT]);
        await lua.handleLuaErrorMessage(message, ENV);
        expect(thread.send.mock.calls.at(-1)[0].files[0].name).toBe('message.txt');
    });

    test('files outside the support channels are never fetched', async () => {
        const { message } = fakeMessage('', { channelId: '999999999999999999' });
        message.attachments = files([TXT]);
        await lua.handleLuaErrorMessage(message, ENV);
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

test('a full-length known fix is posted whole', () => {
    const content = `${'y'.repeat(1790)} the end`;
    expect(lua.buildThreadBody(lua.parseLuaError(STACK), 'u1', [{ name: 'n'.repeat(32), content }])[1].content).toContain('the end');
});
