/*
 * KkthnxBot. Copyright (c) 2026 Kkthnx. All Rights Reserved.
 * Proprietary and confidential. Unauthorized copying, use, distribution, or
 * modification of this file or any part of it, via any medium, is strictly
 * prohibited. See the LICENSE file for full terms.
 */

const { checkMessage, getRandomClapback } = require('../src/utils/filterManager');

describe('checkMessage', () => {
    test('allows ordinary messages', () => {
        expect(checkMessage('hey everyone, ready to raid tonight?')).toBeNull();
    });

    test('does not false-positive on words that contain a slur substring', () => {
        // "spice" contains "spic" but should not trip the word-boundary regex
        expect(checkMessage('I love adding spice to my food')).toBeNull();
    });

    test('flags political content', () => {
        expect(checkMessage('the democrat and republican debate')).toBe('American Politics');
    });

    test('flags slurs', () => {
        expect(checkMessage('you are a retard')).toBe('Racism/Slurs');
    });

    test('a slur next to a political word is still a slur', () => {
        expect(checkMessage('the democrat is a retard')).toBe('Racism/Slurs');
    });

    test('flags the anal spammer pattern', () => {
        expect(checkMessage('anal')).toBe('"Anal" Spammer');
    });

    test('flags CJK characters', () => {
        expect(checkMessage('こんにちは')).toBe('Chinese/Korean/Japanese Characters');
    });

    test.each(['retards', 'retarded', 'faggots', 'trannies', 'camel jockeys', 'coons'])('flags the inflected form "%s"', text => {
        expect(checkMessage(`you ${text}`)).toBe('Racism/Slurs');
    });

    test.each(['_retard_', '__retard__', 'r\u00e9tard', 're\u0301tards'])('markdown and accents do not hide a slur: %s', text => {
        expect(checkMessage(text)).toBe('Racism/Slurs');
    });

    test.each([
        'spices, spicy and auspicious', 'raccoons, cocoons and tycoons', 'he sniggered, niggling issue',
        'flame retardant gear', 'le vol est retard\u00e9', 'Dykstra and Van Dyken', 'a fagin type', 'chinking sounds',
        'my Maine Coon sat on the keyboard', 'two maine coons', 'a chink in the armor', 'chinks in his plate armour',
        'local my_retarder_value = 1', 'anal_data.csv', 'na\u00efve caf\u00e9 r\u00e9sum\u00e9',
    ])('leaves ordinary text alone: %s', text => {
        expect(checkMessage(text)).toBeNull();
    });

    test('"chinks" without the armor is still flagged', () => {
        expect(checkMessage('chinks in this server')).toBe('Racism/Slurs');
    });

    test.each(['no idea \u00af\\_(ツ)_/\u00af', '┬─┬ノ( º _ ºノ)', 'ヽ(・∀・)ﾉ'])('kaomoji are not CJK text: %s', text => {
        expect(checkMessage(text)).toBeNull();
    });

    test.each(['안녕하세요', '你好', 'シャドウ', 'ﾊﾝﾀｰ', 'ツ 你'])('real CJK text is still flagged: %s', text => {
        expect(checkMessage(text)).toBe('Chinese/Korean/Japanese Characters');
    });
});

describe('getRandomClapback', () => {
    test('substitutes the user mention placeholder', () => {
        const result = getRandomClapback('<@123>');
        expect(result).toContain('<@123>');
        expect(result).not.toContain('{user}');
    });
});
