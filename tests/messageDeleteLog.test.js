/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/utils/auditLog', () => ({ getAuditChannel: jest.fn().mockResolvedValue({}), postAudit: jest.fn() }));
jest.mock('../src/utils/starboardManager', () => ({ removeForDeletedOrigins: jest.fn().mockResolvedValue() }));
jest.mock('../src/utils/luaErrors', () => ({ wasMovedByBot: () => false }));

const { postAudit } = require('../src/utils/auditLog');
const messageDelete = require('../src/events/messageDelete');

const contentFor = async over => {
    postAudit.mockClear();
    await messageDelete.execute({ id: 'm', guild: { id: 'g' }, channel: '#c', author: { id: 'u', tag: 'u' }, content: '', ...over });
    return postAudit.mock.calls[0][1].fields[1].value;
};

describe('deleted message log', () => {
    test('a forward shows the text and files it carried', async () => {
        const snapshot = { content: 'join my server', attachments: new Map([['a', { name: 'gift.png' }]]) };
        const value = await contentFor({ messageSnapshots: new Map([['f', snapshot]]) });
        expect(value).toContain('Forwarded');
        expect(value).toContain('join my server');
        expect(value).toContain('gift.png');
    });

    test('plain messages are unchanged', async () => {
        expect(await contentFor({ content: 'hi', messageSnapshots: new Map() })).toBe('hi');
        expect(await contentFor({})).toContain('no text');
    });
});
