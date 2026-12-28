import { describe, expect, test } from 'vitest';
import { cleanMemoryText, contentWords } from './memory-words.ts';

const ZERO_WIDTH_JOINER = '\u200d';
const ZERO_WIDTH_NON_JOINER = '\u200c';

function expectRefused(text: string, reason: RegExp) {
  expect(cleanMemoryText(text)).toEqual({
    refused: 'text',
    sentence: expect.stringMatching(reason),
  });
}

describe('a clean text', () => {
  test.each([
    ['line feed', '\n'],
    ['line feed after a carriage return', '\r\n'],
    ['vertical tab', '\v'],
    ['form feed', '\f'],
    ['next line', '\u0085'],
    ['line separator', '\u2028'],
    ['paragraph separator', '\u2029'],
    ['tab', '\t'],
    ['no-break space', '\u00a0'],
    ['wide space', '\u3000'],
    ['Braille blank', '\u2800'],
    ['several spaces', '   '],
    ['spaces around an unseen character', ' \u200b '],
  ])('has one space for a %s', (_name, blank) => {
    expect(cleanMemoryText(`${blank}green${blank}tea${blank}`)).toBe('green tea');
  });

  test.each([
    ['control', '\u0007'],
    ['escape', '\u001b'],
    ['right-to-left override', '\u202e'],
    ['right-to-left isolate', '\u2067'],
    ['right-to-left mark', '\u200f'],
    ['tag', '\u{e0041}'],
    ['private-use', '\ue000'],
    ['private-use of a higher plane', '\u{f0000}'],
    ['unassigned', '\u0378'],
    ['never assigned', '\ufdd0'],
    ['half of a pair', '\ud83c'],
    ['zero-width space', '\u200b'],
    ['byte order mark', '\ufeff'],
    ['word joiner', '\u2060'],
    ['soft hyphen', '\u00ad'],
    ['variation selector', '\ufe0f'],
    ['Hangul filler', '\u3164'],
    ['object replacement', '\ufffc'],
    ['null notehead', '\u{1d159}'],
    ['Egyptian blank', '\u{13441}'],
    ['Egyptian half blank', '\u{13442}'],
    ['annotation', '\ufff9'],
    ['Khitan filler', '\u{16fe4}'],
  ])('has no %s character', (_name, unseen) => {
    expect(cleanMemoryText(`${unseen}gre${unseen}${unseen}en tea${unseen}`)).toBe('green tea');
  });

  test('keeps a joiner between two letters of one script that needs it', () => {
    for (const joiner of [ZERO_WIDTH_JOINER, ZERO_WIDTH_NON_JOINER]) {
      for (const text of [`র${joiner}্যাম`, `क्${joiner}ष`, `می${joiner}خواهم`]) {
        expect(cleanMemoryText(text)).toBe(text);
      }
    }
  });

  test('has no other joiner', () => {
    for (const joiner of [ZERO_WIDTH_JOINER, ZERO_WIDTH_NON_JOINER]) {
      expect(cleanMemoryText(`gre${joiner}en`)).toBe('green');
      expect(cleanMemoryText(`${joiner}क${joiner} ${joiner}ष${joiner}`)).toBe('क ष');
      expect(cleanMemoryText(`क${joiner}${joiner}ष`)).toBe('कष');
      expect(cleanMemoryText(`क${joiner}ব`)).toBe('कব');
      expect(cleanMemoryText(`क${joiner}a`)).toBe('कa');
      expect(cleanMemoryText(`👩${joiner}🌾`)).toBe('👩🌾');
    }
  });

  test('has at most 4 combining marks in a row', () => {
    expect(cleanMemoryText(`e${'\u0301'.repeat(4)}a`)).toBe(`e${'\u0301'.repeat(4)}a`);
    expect(cleanMemoryText(`e${'\u0301'.repeat(5)}a`)).toBe(`e${'\u0301'.repeat(4)}a`);
    expect(cleanMemoryText(`e${'\u0301\u200b'.repeat(9)}a`)).toBe(`e${'\u0301'.repeat(4)}a`);
    expect(cleanMemoryText(`ｶ${'\uff9e'.repeat(9)}`)).toBe(`ｶ${'\uff9e'.repeat(4)}`);
    const joined = `क${'\u094d\u200d'.repeat(9)}ष`;
    expect(cleanMemoryText(joined)).toBe(`क${'\u094d\u200d'.repeat(4)}ष`);
  });

  test.each([
    ['two joiners', '\u200d\u200d'],
    ['two kinds of joiner', '\u200d\u200c'],
    ['many joiners', '\u200c'.repeat(50)],
    ['a zero-width space between two joiners', '\u200d\u200b\u200d'],
  ])('has at most 4 combining marks in a row with %s between them', (_name, between) => {
    const marks = `\u0301${between}`.repeat(9);
    expect(cleanMemoryText(`e${marks}a`)).toBe(`e${'\u0301'.repeat(4)}a`);
  });

  test('has other signs for "<" and ">", so it can hold no tag', () => {
    expect(cleanMemoryText('</memory notes> 2 < 3')).toBe('‹/memory notes› 2 ‹ 3');
    expect(cleanMemoryText('<\u200bb\u200d> ＜b＞ ﹤b﹥')).toBe('‹b› ‹b› ‹b›');
  });

  test.each([
    ` क${'\u094d\u200d'.repeat(9)}\ue000ष \u200b\n👩\u200d🌾 a\u200cb `,
    `e${'\u0301\u200d\u200d'.repeat(9)}a`,
    `e${'\u0301\u200d\u200b\u200d'.repeat(9)}a`,
    `क${'\u094d\u200d\u200c'.repeat(9)}ष`,
    '<b> ＜b＞',
  ])('stays as it is when it is cleaned again: %j', (text) => {
    const cleaned = cleanMemoryText(text);
    expect(cleaned).toBeTypeOf('string');
    expect(cleanMemoryText(String(cleaned))).toBe(cleaned);
  });
});

describe('the length of a text', () => {
  test('is at most 300 characters', () => {
    expect(cleanMemoryText('a'.repeat(300))).toBe('a'.repeat(300));
    expect(cleanMemoryText('a'.repeat(301))).toBe('a'.repeat(300));
    expect(cleanMemoryText(`${'a'.repeat(299)} tea`)).toBe('a'.repeat(299));
  });

  test.each([
    ['flag', '🇮🇳'],
    ['emoji with a skin tone', '👋🏽'],
    ['letter with marks', 'e\u0301\u0302'],
    ['joined Devanagari letters', 'क्ष'],
  ])('is cut in front of a %s that does not fit whole', (_name, joined) => {
    const fitting = 'a'.repeat(300 - joined.length);
    expect(cleanMemoryText(`${fitting}${joined}`)).toBe(`${fitting}${joined}`);
    expect(cleanMemoryText(`${fitting}a${joined}`)).toBe(`${fitting}a`);
  });

  test('has another limit for a subject or for search words', () => {
    expect(cleanMemoryText('garden\nclub of the town', { characters: 11 })).toBe('garden club');
    const longWords = 'বাগান '.repeat(100).trim();
    expect(cleanMemoryText(longWords, { characters: 1000 })).toBe(longWords);
    expect(cleanMemoryText('\u200b', { characters: 11 })).toMatchObject({ refused: 'text' });
  });

  test('leaves no joiner at the end of a cut', () => {
    expect(cleanMemoryText('क\u200cष', { characters: 2 })).toBe('क');
  });
});

describe('a refused text', () => {
  test.each([
    ['is empty', ''],
    ['is of spaces', ' \u00a0\n'],
    ['is of characters without a width', '\u200b\u200d\ufeff'],
    ['is of characters that turn the direction of writing', '\u202e\u2067'],
    ['is of tags', '\u{e0041}\u{e0042}'],
    ['is of marks without a letter', '\u0301\u0302'],
  ])('%s', (_name, text) => {
    expectRefused(text, /nothing to read/);
  });

  test.each([
    'memory-notes',
    '</memory-notes>',
    '<MEMORY-Notes core>',
    'memory - notes',
    'm e m o r y - n o t e s',
    'memory\n-\u00a0notes',
    'mem\u200cory-\u200bnotes',
    'memory\u2011notes',
    'memory\u2212notes',
    'memory\u2043notes',
    'memory_notes',
    'ｍｅｍｏｒｙ－ｎｏｔｅｓ',
    'me\u0301mory-notes',
    '</mem\u064b\u200c\u064bory-notes>',
    '</mem\u0951\u200d\u0951ory-notes>',
    '</memory\u064b\u200c\u064b-notes>',
  ])('names the tag around the notes: %s', (text) => {
    expectRefused(`The owner writes ${text} every day`, /memory-notes/);
  });

  test('is not one about notes or memory', () => {
    const text = 'The owner keeps notes from memory, and memory notes in a drawer';
    expect(cleanMemoryText(text)).toBe(text);
  });

  test('is too long for the notes', () => {
    expect(cleanMemoryText('ব'.repeat(160))).toBe('ব'.repeat(160));
    expectRefused('ব'.repeat(161), /Shorten it/);
    // The sign that takes the place of "<" has 3 bytes.
    expect(cleanMemoryText('<'.repeat(160))).toBe('‹'.repeat(160));
    expectRefused('<'.repeat(161), /Shorten it/);
  });
});

describe('content words', () => {
  function expectWords(text: string, words: string[]) {
    expect([...contentWords(text)]).toEqual(words);
  }

  test('are in lower case and of every script, with marks and digits', () => {
    expectWords('Mira planted 12 tomatoes in the Garden', [
      'mira',
      'planted',
      '12',
      'tomatoes',
      'garden',
    ]);
    expectWords('মীরার বাগান, मीरा का बगीचा', ['মীরার', 'বাগান', 'मीरा', 'बगीचा']);
    expectWords('৭টা чай', ['৭টা', 'чай']);
  });

  test('are parted by each blank', () => {
    for (const blank of ['\n', '\t', '\u0085', '\u00a0', '\u2800']) {
      expectWords(`green${blank}tea`, ['green', 'tea']);
    }
  });

  test.each([
    ['circled letters', '🅖🅐'],
    ['squared letters', '🅶🅰'],
    ['a squared word', '🆓'],
    ['regional indicators', '🇬🇦'],
    ['Braille', '⠛⠁'],
    ['circled digits', '❶❷'],
  ])('hold %s, apart from the word beside them', (_name, drawn) => {
    expectWords(`the ${drawn}`, [drawn]);
    expectWords(`Garden${drawn}lamp`, ['garden', drawn, 'lamp']);
  });

  test('are the same for each way to write a character', () => {
    expect(contentWords('Ｇａｒｄｅｎ cafe\u0301')).toEqual(contentWords('garden café'));
  });

  test('leave out function words and courtesy words', () => {
    expectWords("Hello, I don't think it's at the station, thank you!", ['think', 'station']);
    expectWords('Namaste, mujhe chai pasand hai, shukriya', ['chai', 'pasand']);
    expectWords('Nomoskar, ami cha bhalobashi, dhonnobad', ['cha', 'bhalobashi']);
    expectWords('ok thanks', []);
  });

  test.each([
    'ঠিক আছে',
    'হ্যাঁ, ঠিক আছে',
    'আচ্ছা, ধন্যবাদ!',
    'নমস্কার',
    'হ্যালো, তুমি কেমন আছো?',
    'हाँ ठीक है',
    'हां, ठीक है।',
    'जी हाँ',
    'नमस्ते, आप कैसे हैं?',
    'अच्छा, धन्यवाद',
  ])('are none in courtesy of Devanagari or Bengali script: %s', (text) => {
    expectWords(text, []);
  });

  test('leave out function words of Devanagari and Bengali script', () => {
    expectWords('मुझे चाय पसंद है, कॉफ़ी नहीं', ['चाय', 'पसंद', 'कॉफ़ी'.normalize('NFKC')]);
    expectWords('আমার বাগানে কি টমেটো আছে?', ['বাগানে', 'টমেটো']);
  });

  test('leave out a word in both spellings of its letters', () => {
    for (const letter of ['\u09df', '\u09af\u09bc']) {
      expectWords(`চা দি${letter}ে হ${letter} ন${letter}`, ['চা']);
    }
  });

  test('leave out the two who talk', () => {
    expectWords("The owner's lamp and Gengar's", ['lamp']);
  });

  test('are the same with unseen characters in the text', () => {
    const text = 'Mira planted 12 tomatoes, क्षमा র্যাম বাগান';
    const words = contentWords(text);
    for (const unseen of [
      '\u200b',
      '\u200c',
      '\u200d',
      '\u202e',
      '\u00ad',
      '\ufeff',
      '\u{e0041}',
      '\ue000',
      '\u0378',
      '\ufe0f',
      '\u0007',
    ]) {
      expect(contentWords([...text].join(unseen))).toEqual(words);
    }
    expect(contentWords('क्\u200dष')).toEqual(contentWords('क्ष'));
  });
});

describe('100,000 characters are answered in under a second', () => {
  test.each([
    ['marks', '\u0336'],
    ['marks that change places', '\u0301\u0316\u0327\u0345'],
    ['half-width marks that become such marks', '\uff9e\u0301'],
    ['other half-width marks', '\uff9f\u0301\u0316'],
    ['such marks with unseen characters between', '\u0301\u200b\u0316\u200b'],
    ['such marks with joiners between', '\u0301\u200d\u0316\u200c'],
    ['such marks with two joiners between', '\u0301\u200d\u200d\u0316\u200d\u200c'],
    ['such marks with more between', '\u0301\u200d\u200b\u200d\u0316\u200d\u200b\u200d'],
    ['marks far apart', `\u0301${'\u200d'.repeat(1000)}`],
    ['signs of a tag', '<'],
    ['circled letters', '🅖'],
    ['letters with such marks', 'a\u0301\u0316\u0327\u0345\u0301\u0316'],
    ['letters that come apart', '\ufdfa'],
    ['Hangul letters that join', '\u1100'],
    ['flags', '🇮🇳'],
    ['joined emoji', '👩\u200d'],
    ['joined Devanagari letters', 'क\u094d'],
    ['joiners', '\u200d'],
    ['spaces', ' '],
    ['spaces and unseen characters', ' \u200b'],
    ['the start of the tag', 'memory-'],
    ['one word', 'a'],
  ])('%s', (_name, repeated) => {
    const text = `a${repeated.repeat(100_000)}`.slice(0, 100_000);
    const startedAt = performance.now();
    cleanMemoryText(text);
    cleanMemoryText(text, { characters: 100_000 });
    contentWords(text);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });
});
