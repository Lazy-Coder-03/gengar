import { expect, test } from 'vitest';
import {
  CLEARED_SENTENCE,
  compactionSentence,
  detailSentence,
  type LineWords,
  lineWords,
  readInput,
  shownInput,
  stateWord,
  stepKind,
  stepSubject,
} from './step-words.ts';
import type { ToolCall } from './types.ts';

function step(name: string, status = 'done', values: Partial<ToolCall> = {}): ToolCall {
  return {
    id: '1',
    parentToolCallId: null,
    name,
    status,
    textPosition: 0,
    inputText: '{}',
    isInputCut: false,
    result: null,
    isResultCut: false,
    ...values,
  };
}

/** A line's words in one string, with the tool's name in brackets and ordinary blanks. */
function joined({ before, tool, after }: LineWords): string {
  const words = tool === undefined ? before + after : `${before}[${tool}]${after}`;
  return words.replaceAll('\u00A0', ' ');
}

function line(name: string, statuses: string[], under: string[] = []): string {
  const steps = statuses.map((status) => step(name, status));
  const stepsUnder = under.map((status) => step('Read', status));
  return joined(lineWords(steps, 'kind', stepsUnder));
}

test.each([
  ['Bash', 'command'],
  ['Read', 'read'],
  ['Write', 'write'],
  ['Edit', 'write'],
  ['MultiEdit', 'write'],
  ['NotebookEdit', 'write'],
  ['Grep', 'file-search'],
  ['Glob', 'file-search'],
  ['WebSearch', 'web-search'],
  ['WebFetch', 'web-page'],
  ['Agent', 'subagent'],
  ['Task', 'subagent'],
  ['TodoWrite', 'tool TodoWrite'],
  ['bash', 'tool bash'],
  ['constructor', 'tool constructor'],
])('each tool has its kind: %s', (name, kind) => {
  expect(stepKind(name)).toBe(kind);
});

test.each([
  [
    'Bash',
    'Working on a command',
    'Working on 2 commands',
    'Ran a command',
    'Ran 2 commands',
    'A command failed',
    '2 commands: 2 failed',
  ],
  [
    'Read',
    'Reading a file',
    'Reading 2 files',
    'Read a file',
    'Read 2 files',
    'A read failed',
    '2 reads: 2 failed',
  ],
  [
    'Edit',
    'Changing a file',
    'Making 2 file changes',
    'Changed a file',
    'Made 2 file changes',
    'A file change failed',
    '2 file changes: 2 failed',
  ],
  [
    'Grep',
    'Searching files',
    'Searching files 2 times',
    'Searched files',
    'Searched files 2 times',
    'A file search failed',
    '2 file searches: 2 failed',
  ],
  [
    'WebSearch',
    'Searching the web',
    'Searching the web 2 times',
    'Searched the web',
    'Searched the web 2 times',
    'A web search failed',
    '2 web searches: 2 failed',
  ],
  [
    'WebFetch',
    'Reading a web page',
    'Reading 2 web pages',
    'Read a web page',
    'Read 2 web pages',
    'A web page failed',
    '2 web pages: 2 failed',
  ],
  [
    'Agent',
    'A subagent is working',
    '2 subagents are working',
    'A subagent did a task',
    'Subagents did 2 tasks',
    'A subagent task failed',
    '2 subagent tasks: 2 failed',
  ],
  [
    'Skill',
    'Using [Skill]',
    'Using [Skill], 2 times',
    'Used [Skill]',
    'Used [Skill] 2 times',
    '[Skill] failed',
    '2 uses of [Skill]: 2 failed',
  ],
])('the words of each kind: %s', (name, running, runningTwo, done, doneTwo, failed, failedTwo) => {
  expect(line(name, ['running'])).toBe(running);
  expect(line(name, ['running', 'running'])).toBe(runningTwo);
  expect(line(name, ['done'])).toBe(done);
  expect(line(name, ['done', 'done'])).toBe(doneTwo);
  expect(line(name, ['failed'])).toBe(failed);
  expect(line(name, ['failed', 'failed'])).toBe(failedTwo);
});

test('one kind through every status', () => {
  expect(line('Bash', ['interrupted'])).toBe('A command was cut off');
  expect(line('Bash', ['taken_back'])).toBe('A command was taken back');
  expect(line('Skill', ['interrupted'])).toBe('[Skill] was cut off');
  expect(line('Skill', ['taken_back'])).toBe('[Skill] was taken back');
  expect(line('Bash', ['taken_back', 'interrupted', 'failed', 'running', 'done'])).toBe(
    '5 commands: 1 done, 1 running, 1 failed, 1 cut off, 1 taken back',
  );
  expect(line('Bash', ['done', 'failed', 'done', 'done', 'interrupted'])).toBe(
    '5 commands: 3 done, 1 failed, 1 cut off',
  );
  expect(line('Bash', ['interrupted', 'interrupted'])).toBe('2 commands: 2 cut off');
  expect(line('Skill', ['done', 'running'])).toBe('2 uses of [Skill]: 1 done, 1 running');
});

test('a whole run', () => {
  const run = (statuses: string[]) =>
    joined(
      lineWords(
        statuses.map((status) => step('Bash', status)),
        'run',
        [],
      ),
    );
  expect(run(Array(14).fill('done'))).toBe('14 steps');
  expect(run(['failed', 'done', 'running', 'done'])).toBe('4 steps: 1 running, 1 failed');
  expect(run(['taken_back', 'interrupted', 'failed', 'failed'])).toBe(
    '4 steps: 2 failed, 1 cut off, 1 taken back',
  );
  expect(run(Array(4).fill('running'))).toBe('4 steps: 4 running');
});

test('a status the page does not know', () => {
  expect(line('Bash', ['paused'])).toBe('Command');
  expect(line('Edit', ['constructor'])).toBe('File change');
  expect(line('Skill', ['paused'])).toBe('[Skill]');
  expect(line('Bash', ['paused', 'done'])).toBe('2 commands: 1 done');
  expect(line('Bash', ['paused', 'paused'])).toBe('2 commands');
  expect(joined(lineWords([step('Bash', 'paused')], 'allowed', []))).toBe('Command');
});

test.each([
  ['running', 'Working on the command you allowed'],
  ['done', 'Ran the command you allowed'],
  ['failed', 'The command you allowed failed'],
  ['interrupted', 'The command you allowed was cut off'],
  ['taken_back', 'The command you allowed was taken back'],
])('the command you allowed: %s', (status, words) => {
  expect(joined(lineWords([step('Bash', status)], 'allowed', []))).toBe(words);
});

test('no line breaks between a number and what it counts', () => {
  const kinds = ['Bash', 'Read', 'Edit', 'Grep', 'WebSearch', 'WebFetch', 'Agent', 'Skill 2 x'];
  const mixed = ['done', 'running', 'failed', 'interrupted', 'taken_back'];
  const lines = [lineWords([step('Agent', 'running')], 'kind', Array(12).fill(step('Read')))];
  for (const statuses of [['running', 'running'], ['done', 'done'], ['paused', 'paused'], mixed]) {
    for (const name of kinds) {
      const steps = statuses.map((status) => step(name, status));
      lines.push(lineWords(steps, 'kind', []), lineWords(steps, 'run', []));
    }
  }
  for (const { before, after } of lines) {
    expect(before + after).toMatch(/\d\u00A0/);
    expect(before + after).not.toMatch(/\d /);
  }
  // The name is the agent's, and stays as it is.
  expect(lineWords([step('Skill 2 x')], 'kind', []).tool).toBe('Skill 2 x');
});

test('steps so far', () => {
  const three = ['done', 'interrupted', 'running'];
  expect(line('Agent', ['running'], ['running'])).toBe('A subagent is working, 1 step so far');
  expect(line('Agent', ['running'], ['failed', 'done'])).toBe(
    'A subagent is working, 2 steps so far',
  );
  expect(line('Task', ['running'], Array(12).fill('done'))).toBe(
    'A subagent is working, 12 steps so far',
  );
  expect(line('Agent', ['done'], three)).toBe('A subagent did a task');
  expect(line('Agent', ['running', 'running'], three)).toBe('2 subagents are working');
  expect(line('Bash', ['running'], three)).toBe('Working on a command');
});

test('a done subagent tells of the steps under it that failed', () => {
  const did = 'A subagent did a task';
  expect(line('Agent', ['done'], ['failed', 'done'])).toBe(`${did}, 1 step failed`);
  expect(line('Agent', ['done'], ['failed', 'done', 'failed'])).toBe(`${did}, 2 steps failed`);
  expect(line('Agent', ['done', 'done'], ['failed'])).toBe('Subagents did 2 tasks, 1 step failed');
  // It says of itself how it ended.
  expect(line('Agent', ['failed'], ['failed'])).toBe('A subagent task failed');
});

test('a tool’s name is shown apart', () => {
  expect(lineWords([step('Skill', 'failed')], 'kind', [])).toEqual({
    before: '',
    tool: 'Skill',
    after: ' failed',
  });
  expect(lineWords([step('Skill'), step('Skill')], 'kind', [])).toEqual({
    before: 'Used ',
    tool: 'Skill',
    after: ' 2\u00A0times',
  });
  expect(line('{n} {tool}', ['done', 'done'])).toBe('Used [{n} {tool}] 2 times');
  expect(line('a'.repeat(40), ['done'])).toBe(`Used [${'a'.repeat(40)}]`);
  expect(line('a'.repeat(41), ['done'])).toBe(`Used [${'a'.repeat(40)}…]`);
  // An emoji is one character, and none is cut in half.
  expect(line('🥕'.repeat(41), ['done'])).toBe(`Used [${'🥕'.repeat(40)}…]`);
});

test('only a connector’s tool gets blanks', () => {
  expect(line('mcp__gmail__send_message', ['done'])).toBe('Used [gmail: send message]');
  expect(line('mcp__gmail__send_a_message', ['done'])).toBe('Used [gmail: send a message]');
  // The server's name ends at the first two underscores.
  expect(line('mcp__files__read__all', ['done'])).toBe('Used [files: read  all]');
  expect(line('mcp__claude_ai_Gmail__send', ['done'])).toBe('Used [claude_ai_Gmail: send]');
  expect(line('The_command_you_allowed', ['failed'])).toBe('[The_command_you_allowed] failed');
  expect(line('mcp__a__b\nc', ['done'])).toBe('Used [a: b\nc]');
  expect(line('mcp__gmail', ['done'])).toBe('Used [mcp__gmail]');
  expect(line('my_mcp__gmail__send_message', ['done'])).toBe('Used [my_mcp__gmail__send_message]');
});

test('a tool’s name cannot turn or empty its line', () => {
  expect(line('\u2069\u202Exyz', ['failed'])).toBe('[[U+2069][U+202E]xyz] failed');
  expect(line('\u200B', ['done'])).toBe('Used [[U+200B]]');
  // The codes are there before the name is cut.
  const cut = `${'a'.repeat(32)}[U+202E]`;
  expect(line(`${'a'.repeat(32)}\u202E`, ['done'])).toBe(`Used [${cut}]`);
  expect(line(`${'a'.repeat(32)}\u202Eb`, ['done'])).toBe(`Used [${cut}…]`);
});

test('the input is read only when it is whole JSON', () => {
  expect(readInput('{"command": "ls"}')).toEqual({ command: 'ls' });
  expect(readInput('null')).toBeNull();
  expect(readInput('{"command": "ls')).toBeUndefined();
  expect(readInput('')).toBeUndefined();
});

function subject(name: string, inputText: string) {
  return stepSubject(step(name, 'done', { inputText }));
}

function fromAgent(text: string) {
  return { text, isFromAgent: true };
}

function fromPage(text: string) {
  return { text, isFromAgent: false };
}

test('the subject of each kind', () => {
  expect(subject('Bash', '{"command": "\\n  \\r\\nls -l\\nrm x"}')).toEqual(fromAgent('ls -l …'));
  const path = '{"file_path": "/home/me/notes/groceries.md"}';
  expect(subject('Read', path)).toEqual(fromAgent('…/notes/groceries.md'));
  expect(subject('Write', path)).toEqual(fromAgent('…/notes/groceries.md'));
  expect(subject('NotebookEdit', '{"notebook_path": "/a/b/c.ipynb"}')).toEqual(
    fromAgent('…/b/c.ipynb'),
  );
  expect(subject('Read', '{"file_path": "/etc/hosts"}')).toEqual(fromAgent('/etc/hosts'));
  expect(subject('Read', '{"file_path": "todo.md"}')).toEqual(fromAgent('todo.md'));
  expect(subject('Grep', '{"pattern": "lee\\nks"}')).toEqual(fromAgent('“lee ks”'));
  expect(subject('WebSearch', '{"query": "leek soup"}')).toEqual(fromAgent('“leek soup”'));
  expect(subject('WebFetch', '{"url": "https://example.com:8080/a?b"}')).toEqual(
    fromAgent('example.com:8080'),
  );
  // The part before the @ is a user name, made to look like the host.
  expect(subject('WebFetch', '{"url": "https://example.com@evil.example/x"}')).toEqual(
    fromAgent('evil.example'),
  );
  expect(subject('Agent', '{"description": "Find the recipe"}')).toEqual(
    fromAgent('Find the recipe'),
  );
  expect(subject('mcp__gmail__send_message', '{"to": "a"}')).toEqual(
    fromAgent('gmail: send message'),
  );
  expect(subject('Skill', '{"cut')).toEqual(fromAgent('Skill'));
});

test.each([
  ['Bash', '{"command": "ls', 'Command'],
  ['Bash', '{"command": " \\n "}', 'Command'],
  ['Bash', 'null', 'Command'],
  ['Read', '{}', 'Read'],
  ['Read', '{"file_path": "/"}', 'Read'],
  ['Edit', '{"file_path": 3}', 'File change'],
  ['Glob', '["a"]', 'File search'],
  ['WebSearch', '{"query": ""}', 'Web search'],
  ['WebFetch', '{"url": "not an address"}', 'Web page'],
  ['WebFetch', '{"url": "mailto:a@example.com"}', 'Web page'],
  ['Task', '{"notStored": "too_large"}', 'Subagent task'],
])('the subject of each kind: the noun for %s %s', (name, inputText, noun) => {
  expect(subject(name, inputText)).toEqual(fromPage(noun));
});

test('a subject is at most 200 characters', () => {
  const command = (length: number) => JSON.stringify({ command: 'a'.repeat(length) });
  expect(subject('Bash', command(200)).text).toBe('a'.repeat(200));
  expect(subject('Bash', command(201)).text).toBe(`${'a'.repeat(199)}…`);
  const query = (length: number) => JSON.stringify({ query: 'a'.repeat(length) });
  expect(subject('WebSearch', query(198)).text).toBe(`“${'a'.repeat(198)}”`);
  expect(subject('WebSearch', query(199)).text).toBe(`“${'a'.repeat(197)}…”`);
});

test('the subject of a command of several lines shows that it goes on', () => {
  const command = (text: string) => subject('Bash', JSON.stringify({ command: text })).text;
  expect(command('# Tidy up\nrm -r notes')).toBe('# Tidy up …');
  expect(command('cd /srv\r\n\r\nrm -r notes')).toBe('cd /srv …');
  expect(command('ls\n\u200B')).toBe('ls …');
  expect(command('\u200B\nrm x')).toBe('[U+200B] …');
  expect(command('\n ls -l \n\n')).toBe('ls -l');
  expect(command(`${'a'.repeat(198)}\nls`)).toBe(`${'a'.repeat(198)} …`);
  expect(command(`${'a'.repeat(199)}\nls`)).toBe(`${'a'.repeat(199)}…`);
  expect(command(`${'a'.repeat(200)}\nls`)).toBe(`${'a'.repeat(199)}…`);
});

test('a subject cannot turn or be empty to the eye', () => {
  const command = (text: string) => subject('Bash', JSON.stringify({ command: text }));
  expect(command('ls \u202Egpj.exe')).toEqual(fromAgent('ls [U+202E]gpj.exe'));
  expect(command('\u200B')).toEqual(fromAgent('[U+200B]'));
  expect(command(`${'a'.repeat(199)}\u202E`).text).toBe(`${'a'.repeat(199)}…`);
  expect(subject('Read', '{"file_path": "/a/b/\u3164"}')).toEqual(fromAgent('…/b/[U+3164]'));
  expect(subject('Read', '{"file_path": "\u3164"}')).toEqual(fromAgent('[U+3164]'));
  expect(subject('Grep', '{"pattern": "\u200B"}')).toEqual(fromAgent('“[U+200B]”'));
  const query = JSON.stringify({ query: `${'a'.repeat(190)}\u202E` });
  expect(subject('WebSearch', query).text).toBe(`“${'a'.repeat(190)}[U+202E]”`);
  expect(subject('Agent', '{"description": "می\u200Cخواهم"}')).toEqual(fromAgent('می\u200Cخواهم'));
  expect(subject('\u202E', '{}')).toEqual(fromAgent('[U+202E]'));
});

test('the sentence of a step that did not end', () => {
  const sentence = (name: string, status: string, result: string | null = null) =>
    detailSentence(step(name, status, { result }), false);
  expect(sentence('Bash', 'failed', 'no')).toBe(
    'Failed. The command may have run in part or not at all. The result says more.',
  );
  expect(sentence('Bash', 'failed')).toBe(
    'Failed, with no result. The command may have run in part or not at all.',
  );
  expect(sentence('Bash', 'failed', '')).toBe(
    'Failed, with no result. The command may have run in part or not at all.',
  );
  expect(sentence('Read', 'failed', 'no')).toBe('Failed. The result says more.');
  expect(sentence('Read', 'failed')).toBe('Failed, with no result.');
  expect(sentence('Bash', 'interrupted')).toBe(
    'Cut off: the reply ended before this step did. It may have done part of its work.',
  );
  expect(sentence('Read', 'taken_back')).toBe(
    'Taken back by the agent’s program. It may have run all the same, and what it did is not undone.',
  );
  expect(sentence('Bash', 'done')).toBeUndefined();
  expect(sentence('Bash', 'running')).toBeUndefined();
  expect(sentence('Bash', 'paused')).toBeUndefined();
  expect(detailSentence(step('Bash'), true)).toBe(
    'You always allow this command, so it did not ask.',
  );
  expect(detailSentence(step('Bash', 'interrupted'), true)).toMatch(/^Cut off/);
});

test.each([
  ['running', 'Running'],
  ['failed', 'Failed'],
  ['interrupted', 'Cut off'],
  ['taken_back', 'Taken back'],
  ['done', undefined],
  ['constructor', undefined],
])('the state of a row: %s', (status, word) => {
  expect(stateWord(status)).toBe(word);
});

test('what is shown of an input', () => {
  expect(shownInput('Bash', { command: 'ls\n-l', description: 'List' })).toEqual({
    label: 'Command',
    text: 'ls\n-l',
    agentNote: 'List',
  });
  expect(shownInput('Bash', { command: 'ls' })).toEqual({ label: 'Command', text: 'ls' });
  expect(shownInput('Bash', { command: 'ls', description: ' ' })).toEqual({
    label: 'Command',
    text: 'ls',
  });
  expect(shownInput('Read', { file_path: '/a/b/c' })).toEqual({ label: 'File', text: '/a/b/c' });
  expect(shownInput('Grep', { pattern: 'x' })).toEqual({ label: 'Search', text: 'x' });
  expect(shownInput('WebSearch', { query: 'y' })).toEqual({ label: 'Search', text: 'y' });
  expect(shownInput('WebFetch', { url: 'https://a.example/b' })).toEqual({
    label: 'Address',
    text: 'https://a.example/b',
  });
  expect(shownInput('Agent', { prompt: 'Look', description: 'd' })).toEqual({
    label: 'Task',
    text: 'Look',
  });
  const written = { file_path: '/a', content: 'b' };
  const asJson = '{\n  "file_path": "/a",\n  "content": "b"\n}';
  expect(shownInput('Write', written)).toEqual({ label: 'Input', text: asJson });
  expect(shownInput('Skill', written)).toEqual({ label: 'Input', text: asJson });
  expect(shownInput('Bash', { cmd: 'ls' })).toEqual({
    label: 'Input',
    text: '{\n  "cmd": "ls"\n}',
  });
  expect(shownInput('Read', null)).toEqual({ label: 'Input', text: 'null' });
  expect(shownInput('Bash', readInput('{"command": "ls'))).toEqual({ label: 'Input', text: '' });
  expect(shownInput('Bash', { notStored: 'too_large' })).toEqual({
    label: 'Input',
    text: '',
    notStored: 'The input was too large to keep.',
  });
  expect(shownInput('Skill', { notStored: 'too_deeply_nested' }).notStored).toBe(
    'The input was too deeply nested to keep.',
  );
  expect(shownInput('mcp__memory__propose_points', { notStored: 'points' }).notStored).toBe(
    'The points are not kept with this step, because one of them could hold a secret.',
  );
  expect(shownInput('mcp__memory__remember', { notStored: 'fact' }).notStored).toBe(
    'The input is not kept, because it could hold a secret.',
  );
  // A tool may have a member of that name among its own.
  expect(shownInput('Skill', { notStored: 'too_large', more: 1 }).notStored).toBeUndefined();
  expect(shownInput('Skill', { notStored: 'toString' }).notStored).toBeUndefined();
});

function compaction(status: string, inputText = '{}') {
  return compactionSentence(step('compact', status, { inputText }));
}

test('the sentence of a marker', () => {
  const short = 'Chat compacted. Gengar goes on from a summary of what is above.';
  expect(
    compaction('done', '{"trigger": "auto", "tokensAfter": 8000, "tokensBefore": 123456}'),
  ).toBe(
    'Chat compacted, from about 120,000 to 8,000 tokens. Gengar goes on from a summary of what is above.',
  );
  expect(compaction('done', '{"tokensBefore": 120000}')).toBe(short);
  expect(compaction('done', '{"tokensAfter": 8000}')).toBe(short);
  expect(compaction('done', '{"tokensBefore": 1')).toBe(short);
  expect(compaction('running')).toBe('Compacting the chat');
  expect(compaction('failed')).toBe('The chat was not compacted.');
  expect(compaction('paused')).toBe('The chat was not compacted.');
  expect(CLEARED_SENTENCE).toBe('Chat cleared. Gengar starts anew from here.');
});

test('an input that indentation makes far longer is shown in one line', () => {
  let nested: unknown = Array.from({ length: 49_900 }, () => 1);
  for (let level = 0; level < 19; level += 1) nested = [nested];
  expect(shownInput('Write', nested).text).toBe(JSON.stringify(nested));
  expect(shownInput('Write', { a: 1 }).text).toBe('{\n  "a": 1\n}');
});
