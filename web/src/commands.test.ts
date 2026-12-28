import { expect, test } from 'vitest';
import { COMMANDS, type CommandName, listFor, whatSendDoes } from './commands.ts';

const every: CommandName[] = ['clear', 'compact', 'context', 'model', 'effort'];

function namesFor(text: string, offered = every) {
  return listFor(text, offered)?.map((row) => row.name);
}

test('when the list shows', () => {
  expect(namesFor('/')).toEqual(every);
  expect(namesFor('/CL')).toEqual(['clear']);
  expect(namesFor('/zz')).toEqual([]);
  expect(namesFor('/a-1_é')).toEqual([]);
  for (const text of ['', 'clear', ' /clear', '/clear ', '/model opus', '/clear\n', '//']) {
    expect(listFor(text, every), JSON.stringify(text)).toBeUndefined();
  }
  expect(listFor('/etc/hosts', every)).toBeUndefined();
});

test('narrows by the start of the name', () => {
  expect(namesFor('/c')).toEqual(['clear', 'compact', 'context']);
  expect(namesFor('/co')).toEqual(['compact', 'context']);
  expect(namesFor('/Co')).toEqual(['compact', 'context']);
  expect(namesFor('/e')).toEqual(['effort']);
  expect(namesFor('/odel')).toEqual([]);
});

test('offers only what it is given', () => {
  expect(namesFor('/', ['effort', 'context'])).toEqual(['context', 'effort']);
  expect(namesFor('/cl', ['context'])).toEqual([]);
});

test('the words of each row', () => {
  expect(COMMANDS).toEqual([
    { name: 'clear', words: 'Start anew, keep the messages' },
    { name: 'compact', words: 'Go on from a summary (paid)' },
    { name: 'context', words: 'Context, cost and credit' },
    { name: 'model', words: 'Choose the model' },
    { name: 'effort', words: 'Choose the effort' },
  ]);
  expect(listFor('/', every)).toEqual(COMMANDS);
});

test('Send with a whole name', () => {
  for (const name of every) {
    for (const isClosedByEscape of [true, false]) {
      expect(whatSendDoes(`/${name}`, isClosedByEscape, every)).toEqual({ kind: 'command', name });
    }
  }
  expect(whatSendDoes('/Clear', false, every)).toEqual({ kind: 'command', name: 'clear' });
  // A phone puts a blank after a word it completes.
  expect(whatSendDoes('/clear \n', true, every)).toEqual({ kind: 'command', name: 'clear' });
});

test('Send with a part of a name', () => {
  for (const text of ['/', '/cl', '/CO', '/effor']) {
    expect(whatSendDoes(text, false, every), text).toEqual({ kind: 'nothing' });
    expect(whatSendDoes(text, true, every), text).toEqual({ kind: 'text' });
  }
});

test('words after a command', () => {
  const afterModel = { kind: 'words-after', name: 'model' };
  expect(whatSendDoes('/model opus', true, every)).toEqual(afterModel);
  expect(whatSendDoes('/Model\nopus and more', true, every)).toEqual(afterModel);
  expect(whatSendDoes('/mod opus', true, every)).toEqual({ kind: 'text' });
  expect(whatSendDoes('/model opus', true, ['clear'])).toEqual({ kind: 'text' });
});

test('a slash that names no command is text', () => {
  for (const text of ['/etc/hosts', '/zz', '/clearer', '/model.ts', ' /clear', 'say /clear']) {
    for (const isClosedByEscape of [true, false]) {
      expect(whatSendDoes(text, isClosedByEscape, every), text).toEqual({ kind: 'text' });
    }
  }
  expect(whatSendDoes('/compact', false, ['clear'])).toEqual({ kind: 'text' });
  expect(whatSendDoes('', true, every)).toEqual({ kind: 'text' });
});
