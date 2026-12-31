import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { withCodes } from '../../web/src/shown-characters.ts';
import {
  type ExportedMemory,
  exportFiles,
  leastBytes,
  safeFileName,
} from './memory-export-files.ts';

// The evening before in UTC, and already the 30th in India.
const MADE = { on: new Date('2026-12-29T20:00:00Z'), withReplaced: false };
const WEB = join(import.meta.dirname, '../../web/src');

function memory(changes: Partial<ExportedMemory> = {}): ExportedMemory {
  return {
    text: 'Grows leeks',
    kind: 'preference',
    topics: ['Garden'],
    strength: 0.5,
    isPinned: false,
    createdAt: new Date('2026-01-05T06:00:00Z'),
    isChanged: false,
    lastUsedAt: null,
    endsOn: null,
    sources: [],
    sourcesGone: 'chat_deleted',
    replaced: [],
    ...changes,
  };
}

/** The text of each file by its name. */
function made(...memories: ExportedMemory[]): Record<string, string> {
  const files = [...exportFiles(memories, MADE)];
  const byName = Object.fromEntries(files.map(({ name, text }) => [name, text]));
  expect(Object.keys(byName)).toHaveLength(files.length);
  return byName;
}

function linesOf(changes: Partial<ExportedMemory>): string[] {
  return (made(memory({ topics: [], ...changes }))['no-topic.md'] ?? '').split('\n');
}

/** What stands behind the `## ` of the one memory. */
function headingOf(text: string): string | undefined {
  const headings = linesOf({ text }).filter((line) => line.startsWith('## '));
  expect(headings).toHaveLength(1);
  return headings[0]?.slice(3);
}

describe('the files', () => {
  test('an index, a file for each topic and one for the rest', () => {
    const files = made(
      memory({ text: 'Has two cats', topics: ['Pets'] }),
      memory({ text: 'Grows leeks', topics: ['Garden', 'Food'] }),
      memory({ text: 'Likes mint', topics: ['Garden'] }),
      memory({ text: 'Wakes at six', topics: [] }),
    );
    expect(Object.keys(files)).toEqual([
      'index.md',
      'food.md',
      'garden.md',
      'pets.md',
      'no-topic.md',
    ]);
    expect(files['index.md']).toBe(
      [
        '# Memories',
        '',
        'Made on 30 December 2026.',
        '',
        '- [Food](food.md): 1',
        '- [Garden](garden.md): 2',
        '- [Pets](pets.md): 1',
        '- [No topic](no-topic.md): 1',
        '',
      ].join('\n'),
    );
    expect(files['garden.md']).toMatch(/^# Garden\n\n## Grows leeks\n[^#]+\n## Likes mint\n[^#]+$/);
    expect(files['no-topic.md']).toMatch(/^# No topic\n\n## Wakes at six\n/);
  });

  test('a memory with several topics stands whole in each', () => {
    const files = made(memory({ topics: ['Garden', 'Food'] }));
    const afterTitle = (text = '') => text.slice(text.indexOf('## '));
    expect(afterTitle(files['garden.md'])).toContain('- Kind: preference');
    expect(afterTitle(files['food.md'])).toBe(afterTitle(files['garden.md']));
  });

  test('they come one at a time', () => {
    const files = exportFiles([memory()], MADE);
    expect(files.next().value?.name).toBe('index.md');
    expect(files.next().value?.name).toBe('garden.md');
    expect(files.next().done).toBe(true);
  });

  test('without a memory there is only the index', () => {
    expect(made()).toEqual({ 'index.md': '# Memories\n\nMade on 30 December 2026.\n' });
  });

  test('the index says when the replaced ones were asked for, also when there are none', () => {
    const [index] = exportFiles([], { ...MADE, withReplaced: true });
    expect(index?.text).toBe(
      '# Memories\n\nMade on 30 December 2026. With the memories that were replaced.\n',
    );
  });

  test('a topic cannot take the place of the index or of the file for the rest', () => {
    const files = made(memory({ topics: ['Index', 'No topic'] }), memory({ topics: [] }));
    expect(Object.keys(files)).toEqual([
      'index.md',
      'topic-index.md',
      'no-topic-2.md',
      'no-topic.md',
    ]);
  });
});

describe('one memory', () => {
  test('its text and a list of what is known of it', () => {
    const lines = linesOf({
      kind: 'plan',
      // The evening before in UTC.
      createdAt: new Date('2026-01-04T19:00:00Z'),
      lastUsedAt: new Date('2026-02-03T06:00:00Z'),
      endsOn: '2027-03-31',
      sources: [
        { name: 'Spring beds', address: 'https://gengar.example.com/chats/12' },
        { name: 'Chat 7', address: 'https://gengar.example.com/chats/7' },
      ],
      sourcesGone: null,
    });
    expect(lines).toEqual([
      '# No topic',
      '',
      '## Grows leeks',
      '',
      '- Strength: Clear',
      '- Kind: plan',
      '- Learned: 5 January 2026',
      '- Last used: 3 February 2026',
      '- Ends: 31 March 2027',
      '- Pinned: no',
      '- Source: [Spring beds](https://gengar.example.com/chats/12)',
      '- Source: [Chat 7](https://gengar.example.com/chats/7)',
      '',
    ]);
  });

  test('what is missing is said', () => {
    const lines = linesOf({});
    expect(lines).toContain('- Last used: not yet');
    expect(lines).toContain('- Ends: no day given');
  });

  test('the day of one that replaced another is called Changed, as on the page', () => {
    const page = readFileSync(join(WEB, 'one-memory.tsx'), 'utf8');
    expect(page).toContain("what === 'changed_in_chat')) return 'Changed';");
    const lines = linesOf({ isChanged: true });
    expect(lines).toContain('- Changed: 5 January 2026');
    expect(lines.join()).not.toContain('Learned');
  });

  test('without a source it says why, in the words of the page', () => {
    const page = readFileSync(join(WEB, 'one-memory.tsx'), 'utf8');
    const sentences = /=== 'before_sources'\s+\? 'It (.+)\.'\s+: 'Its (.+)\.';/.exec(page);
    if (!sentences) throw new Error('one-memory.tsx says it in another way');
    const [, beforeSources, chatDeleted] = sentences;
    const sourceLines = (sourcesGone: ExportedMemory['sourcesGone']) =>
      linesOf({ sourcesGone }).filter((line) => line.startsWith('- Source: '));
    expect(sourceLines('before_sources')).toEqual([`- Source: it ${beforeSources}`]);
    expect(sourceLines('chat_deleted')).toEqual([`- Source: its ${chatDeleted}`]);
    expect(chatDeleted).toBe('chat was deleted');
  });

  test('an end day that cannot be read does not stop the others', () => {
    expect(linesOf({ endsOn: 'infinity' })).toContain('- Ends: infinity');
  });

  test('a pinned one', () => {
    const lines = linesOf({ isPinned: true, strength: 1 });
    expect(lines).toContain('- Strength: Pinned');
    expect(lines).toContain('- Pinned: yes');
  });

  test('replaced ones stand under it with their dates', () => {
    const lines = linesOf({
      replaced: [
        {
          text: 'Grows *onions*',
          createdAt: new Date('2025-11-02T06:00:00Z'),
          replacedAt: new Date('2026-01-05T06:00:00Z'),
        },
        {
          text: 'Grows nothing',
          createdAt: new Date('2025-10-01T06:00:00Z'),
          replacedAt: new Date('2025-11-02T06:00:00Z'),
        },
      ],
    });
    expect(lines.slice(-4)).toEqual([
      '- Replaced:',
      '  - Grows \\*onions\\* (learned 2 November 2025, replaced 5 January 2026)',
      '  - Grows nothing (learned 1 October 2025, replaced 2 November 2025)',
      '',
    ]);
    expect(linesOf({}).join()).not.toContain('Replaced');
  });

  test('the strength has the words and limits of the page', () => {
    const page = readFileSync(join(WEB, 'strength-words.ts'), 'utf8');
    const limits = [...page.matchAll(/strength >= ([\d.]+)\) return '(\w+)'/g)];
    expect(limits.map(([, , word]) => word)).toEqual(['Strong', 'Clear', 'Fading']);
    const wordOf = (strength: number) =>
      linesOf({ strength })
        .find((line) => line.startsWith('- Strength: '))
        ?.slice('- Strength: '.length);
    const words = [...limits.map(([, , word]) => word), 'Faint'];
    for (const [index, [, limit]] of limits.entries()) {
      expect(wordOf(Number(limit))).toBe(words[index]);
      expect(wordOf(Number(limit) - 0.000001)).toBe(words[index + 1]);
    }
  });
});

describe('leastBytes', () => {
  const MAY = new Date('2027-05-01T06:00:00Z');
  // Nothing that a file says of a memory can be shorter.
  const shortest = memory({
    text: 'a',
    kind: 'plan',
    topics: [],
    strength: 0,
    createdAt: MAY,
    endsOn: 'infinity',
    sources: [{ name: 'b', address: 'c' }],
    sourcesGone: null,
  });
  const older = { text: 'd', createdAt: MAY, replacedAt: MAY };
  /** The bytes of all files without what they hold beside the memories. */
  function writtenBytes(one: ExportedMemory): number {
    const { 'index.md': _index, ...files } = made(one);
    const sections = Object.values(files).map((text) => text.slice(text.indexOf('\n')));
    return Buffer.byteLength(sections.join(''));
  }

  test.each([
    ['the shortest memory', shortest],
    ['one that replaced others', { ...shortest, replaced: Array(1_000).fill(older) }],
    ['one with topics', { ...shortest, topics: ['x', 'y', 'z'], replaced: [older] }],
    ['one with signs and other scripts', { ...shortest, text: '\\ <ক> \u202e', isPinned: true }],
  ])('%s is written with at least as many, and hardly more', (_, one) => {
    const written = writtenBytes(one);
    expect(leastBytes(one)).toBeLessThanOrEqual(written);
    // Else many short memories would be read before it shows that they are too much.
    expect(leastBytes(one)).toBeGreaterThan(written * 0.75);
  });
});

describe('safeFileName', () => {
  test.each([
    ['Garden', 'garden'],
    ['Spring & summer beds, 2026', 'spring-summer-beds-2026'],
    ['../x', 'x'],
    ['..\\..\\etc/passwd', 'etc-passwd'],
    ['ÉTÉ', 'été'],
    ['e\u0301te\u0301', 'été'],
    ['বাগান ২', 'বাগান-২'],
    ['庭', '庭'],
    // The sign that asks for a picture in place of a letter has no width.
    ['a\ufe0fb', 'a-b'],
    ['a\u202eb', 'a-b'],
    ['\u3164', 'topic'],
    ['', 'topic'],
    ['.', 'topic'],
    ['..', 'topic'],
    ['🌱', 'topic'],
    ['.git', 'git'],
    ['Index', 'topic-index'],
  ])('%j becomes %s', (topic, name) => {
    expect(safeFileName(topic)).toBe(name);
  });

  const numbered = ['com', 'lpt'].flatMap((port) =>
    Array.from({ length: 9 }, (_, index) => `${port}${index + 1}`),
  );
  test.each(['con', 'prn', 'aux', 'nul', ...numbered])('%s is kept by Windows', (name) => {
    expect(safeFileName(name)).toBe(`topic-${name}`);
    expect(safeFileName(` ${name.toUpperCase()}.`)).toBe(`topic-${name}`);
    expect(safeFileName(`${name}x`)).toBe(`${name}x`);
  });

  test('at most 60 characters', () => {
    expect(safeFileName('a'.repeat(60))).toBe('a'.repeat(60));
    expect(safeFileName('a'.repeat(61))).toBe('a'.repeat(60));
    // The cut leaves no sign at the end.
    expect(safeFileName(`${'a'.repeat(59)} b`)).toBe('a'.repeat(59));
    // Letters of four bytes, so the bytes end it first.
    expect(safeFileName('𐐨'.repeat(61))).toBe('𐐨'.repeat(30));
  });

  test('200 Bengali letters are cut at 120 bytes', () => {
    const name = safeFileName('ক'.repeat(200));
    expect(name).toBe('ক'.repeat(40));
    expect(Buffer.byteLength(name)).toBe(120);
  });

  test('the cut is not inside a character', () => {
    // Two characters of three bytes that are drawn as one, behind a letter that shifts them.
    expect(safeFileName(`a${'কি'.repeat(100)}`)).toBe(`a${'কি'.repeat(19)}`);
    // Unicode has no single code for this letter with its two dots.
    expect(safeFileName(`${'a'.repeat(59)}q\u0308`)).toBe('a'.repeat(59));
  });

  test('a single character that is too long leaves nothing', () => {
    expect(safeFileName(`x${'\u0308'.repeat(80)}`)).toBe('topic');
  });
});

describe('equal names', () => {
  const namesFor = (...topics: string[]) =>
    Object.keys(made(memory({ topics }))).filter((name) => name !== 'index.md');

  test('two topics that differ only in case', () => {
    expect(namesFor('garden', 'Garden', 'GARDEN')).toEqual([
      'garden.md',
      'garden-2.md',
      'garden-3.md',
    ]);
  });

  test('a number that a topic has already is passed over', () => {
    expect(namesFor('(a 2)', 'a', 'A')).toEqual(['a-2.md', 'a.md', 'a-3.md']);
  });

  test('letters that differ only until they are made capital count as equal', () => {
    // Windows takes both for one file.
    expect(namesFor('λόγος', 'λόγοσ')).toHaveLength(2);
    expect(namesFor('λόγος', 'λόγοσ').some((name) => name.endsWith('-2.md'))).toBe(true);
  });

  test('the number fits into the limits', () => {
    const names = namesFor('ক'.repeat(200), 'ক'.repeat(201), 'ক'.repeat(202));
    expect(names).toEqual([
      `${'ক'.repeat(40)}.md`,
      `${'ক'.repeat(38)}-2.md`,
      `${'ক'.repeat(38)}-3.md`,
    ]);
  });

  test('a character that leaves no room for the number gives way to `topic`', () => {
    const marks = '\u0308'.repeat(59);
    expect(namesFor(`q${marks}`, `Q${marks}`)).toEqual([`q${marks}.md`, 'topic-2.md']);
  });

  test('many equal names are found in little time', { timeout: 30_000 }, () => {
    const topics = Array.from({ length: 6_000 }, (_, index) => `${'a'.repeat(70)}${index}`);
    const start = performance.now();
    expect(new Set(namesFor(...topics)).size).toBe(6_000);
    // Under 1 s here. A search that begins at 2 for each name takes about ten times as long.
    expect(performance.now() - start).toBeLessThan(4_000);
  });
});

describe('no text breaks a file', () => {
  test('a text of Markdown signs is one heading', () => {
    expect(headingOf('# *a* _b_ `c` [d](e) ![f] ~~g~~ | h \\ 1. - + {i} ==j== $k$ %%l%%')).toBe(
      '\\# \\*a\\* \\_b\\_ \\`c\\` \\[d\\]\\(e\\) \\!\\[f\\] \\~\\~g\\~\\~ \\| h \\\\ 1\\. \\- \\+ \\{i\\} \\=\\=j\\=\\= \\$k\\$ \\%\\%l\\%\\%',
    );
  });

  test('the signs of an address are escaped', () => {
    expect(headingOf('https://a.example www.b.example c@d.example')).toBe(
      'https\\://a\\.example www\\.b\\.example c\\@d\\.example',
    );
  });

  test('a text with a tag is no tag', () => {
    expect(headingOf('<script>x</script> &lt; &')).toBe(
      '&lt;script&gt;x&lt;/script&gt; &amp;lt; &amp;',
    );
  });

  test('a text of several lines stands on one', () => {
    expect(headingOf('a\n\n# b\r\nc\u2028d\u0085e\tf\u00a0 g ')).toBe('a \\# b c d e f g');
  });

  test('a topic and the name of a chat are written like a text', () => {
    const topic = 'a](x)\n# <b>';
    const address = 'https://gengar.example.com/chats/1';
    const shown = 'a\\]\\(x\\) \\# &lt;b&gt;';
    const sources = [{ name: topic, address }];
    const files = made(memory({ topics: [topic], sources, sourcesGone: null }));
    expect(files['index.md']).toContain(`\n- [${shown}](a-x-b.md): 1\n`);
    expect(files['a-x-b.md']).toMatch(/^# a/);
    expect(files['a-x-b.md']?.split('\n')[0]).toBe(`# ${shown}`);
    expect(files['a-x-b.md']).toContain(`\n- Source: [${shown}](${address})\n`);
  });

  test('a direction turn is written as its code', () => {
    expect(headingOf('a\u202eb\u2066c')).toBe('a\\[U\\+202E\\]b\\[U\\+2066\\]c');
  });

  test.each([
    ['without a width', '\u200b', '200B'],
    ['with no width that is also a blank', '\ufeff', 'FEFF'],
    ['a tag', '\u{e0041}', 'E0041'],
    ['for private use', '\ue000', 'E000'],
    ['unassigned', '\u0378', '0378'],
    ['half of one', '\ud800', 'D800'],
    ['a control', '\u0007', '0007'],
    ['an empty Braille cell', '\u2800', '2800'],
    ['in place of an object', '\ufffc', 'FFFC'],
    ['a joiner between Latin letters', '\u200d', '200D'],
  ])('a character %s is written as its code', (_, character, code) => {
    expect(headingOf(`a${character}b`)).toBe(`a\\[U\\+${code}\\]b`);
  });

  test('joiners stay in the words and the emoji that need them', () => {
    for (const text of ['می\u200cخواهم', 'র\u200d্যাম', '👩\u200d🌾', '❤\ufe0f', 'x\u0301']) {
      expect(headingOf(text)).toBe(text);
    }
  });

  test('a text of blanks is written as codes', () => {
    expect(headingOf(' \u00a0')).toBe('\\[U\\+0020\\]\\[U\\+00A0\\]');
  });

  test('every character that the page writes as its code is written so here too', () => {
    const characters = [];
    for (let code = 0; code <= 0x10ffff; code += 1) characters.push(String.fromCodePoint(code));
    const alone = characters.filter((character) => withCodes(character) !== character);
    const inText = characters.filter(
      (character) => withCodes(`a${character}b`) !== `a${character}b`,
    );
    expect(alone.length).toBeGreaterThan(4_000);
    expect(inText.length).toBeGreaterThan(4_000);

    const texts = [...alone, ...inText.map((character) => `a${character}b`)];
    const file = made(...texts.map((text) => memory({ text, topics: [] })))['no-topic.md'];
    const headings = [...(file ?? '').matchAll(/^## (.*)$/gm)].map(([, heading]) => heading);
    expect(headings).toEqual(texts.map((text) => withCodes(text).replace(/[[\]+]/g, '\\$&')));
  });
});
