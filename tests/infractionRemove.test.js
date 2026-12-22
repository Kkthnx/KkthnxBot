/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

jest.mock('../src/database/InfractionSchema', () => ({ find: jest.fn(), findOneAndDelete: jest.fn(), countDocuments: jest.fn().mockResolvedValue(2) }));
jest.mock('../src/utils/moderationManager', () => ({ logModAction: jest.fn().mockResolvedValue(), modEmbed: jest.fn(), MOD_FOOTER: 'x' }));

const Infraction = require('../src/database/InfractionSchema');
const { logModAction } = require('../src/utils/moderationManager');
const infractions = require('../src/commands/moderation/infractions');

const ID = '65a000000000000000000001';
const row = (over = {}) => ({ _id: ID, type: 'warn', reason: 'Auto-mod: American Politics', moderatorId: 'bot', createdAt: new Date('2026-01-02T00:00:00Z'), ...over });

function setup({ id = ID, manage = true } = {}) {
    return {
        member: { permissions: { has: () => manage } }, memberPermissions: { has: () => manage },
        user: { id: 'mod', tag: 'mod#1' }, guild: { id: 'g1' },
        options: {
            getSubcommand: () => 'remove', getUser: () => ({ id: 'u1', tag: 'u#1' }), getString: () => id,
            get: () => ({ value: 'u1' }), getFocused: () => ({ name: 'infraction', value: '' }),
        },
        reply: jest.fn().mockResolvedValue(), deferReply: jest.fn().mockResolvedValue(), editReply: jest.fn().mockResolvedValue(), respond: jest.fn().mockResolvedValue(),
    };
}

beforeEach(() => jest.clearAllMocks());

describe('/infractions remove', () => {
    test('deletes that one record, only for this member and server, and logs what it was', async () => {
        Infraction.findOneAndDelete.mockReturnValue({ lean: async () => row() });
        const i = setup();
        await infractions.execute(i);
        expect(Infraction.findOneAndDelete).toHaveBeenCalledWith({ _id: ID, guildId: 'g1', userId: 'u1' });
        const logged = JSON.stringify(logModAction.mock.calls[0][0].fields);
        for (const part of ['u1', 'warn', 'American Politics', '<@bot>']) expect(logged).toContain(part);
        expect(i.editReply.mock.calls[0][0].content).toContain('**2**');
    });

    test('needs Manage Server', async () => {
        const i = setup({ manage: false });
        await infractions.execute(i);
        expect(Infraction.findOneAndDelete).not.toHaveBeenCalled();
        await infractions.autocomplete(i);
        expect(i.respond).toHaveBeenCalledWith([]);
    });

    test('typed text and a record already gone are answered, not logged', async () => {
        const typed = setup({ id: 'the politics one' });
        await infractions.execute(typed);
        expect(Infraction.findOneAndDelete).not.toHaveBeenCalled();
        expect(typed.reply.mock.calls[0][0].content).toContain('from the list');

        Infraction.findOneAndDelete.mockReturnValue({ lean: async () => null });
        const gone = setup();
        await infractions.execute(gone);
        expect(gone.editReply.mock.calls[0][0].content).toContain('already');
        expect(logModAction).not.toHaveBeenCalled();
    });

    test('autocomplete lists the chosen member, fits the limits and matches typed words', async () => {
        const rows = Array.from({ length: 40 }, (_, n) => row({ _id: `id${n}`, reason: n === 30 ? 'needle' : 'x'.repeat(300) }));
        const chain = { sort: () => chain, limit: () => chain, lean: async () => rows };
        Infraction.find.mockReturnValue(chain);
        const i = setup();
        await infractions.autocomplete(i);
        expect(Infraction.find.mock.calls[0][0]).toEqual({ guildId: 'g1', userId: 'u1' });
        const all = i.respond.mock.calls[0][0];
        expect(all).toHaveLength(25);
        expect(all.every(c => c.name.length <= 100)).toBe(true);

        i.options.getFocused = () => ({ name: 'infraction', value: 'Needle' });
        await infractions.autocomplete(i);
        expect(i.respond.mock.calls[1][0].map(c => c.value)).toEqual(['id30']);
    });

    test('no member picked yet gives an empty list', async () => {
        const i = setup();
        i.options.get = () => null;
        await infractions.autocomplete(i);
        expect(i.respond).toHaveBeenCalledWith([]);
        expect(Infraction.find).not.toHaveBeenCalled();
    });
});
