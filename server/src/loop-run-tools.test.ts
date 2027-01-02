import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LOOP_RUN_TOOL_NAMES } from './loop-run-instructions.ts';
import { createLoopRunTools } from './loop-run-tools.ts';
import type { RunFinish } from './model.ts';

const KEPT = 'Kept. The run is over: write nothing more.';

const onFinish = vi.fn<(finish: RunFinish) => Promise<void>>();
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  onFinish.mockReset().mockResolvedValue();
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  log.mockRestore();
});

/** Sends one request to the tools as the agent's program does. */
async function request(method: string, params: Record<string, unknown>): Promise<unknown> {
  const { instance } = createLoopRunTools(onFinish);
  const { promise, resolve } = Promise.withResolvers<unknown>();
  const transport: Parameters<typeof instance.connect>[0] = {
    async start() {},
    async close() {},
    async send(message) {
      const { id, result } = message as { id?: number; result?: unknown };
      if (id === 1) resolve(result);
    },
  };
  await instance.connect(transport);
  transport.onmessage?.({ jsonrpc: '2.0', id: 1, method, params });
  const result = await promise;
  await instance.close();
  return result;
}

async function finish(input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = await request('tools/call', { name: 'finish', arguments: input });
  const { content, isError } = result as { content: { text: string }[]; isError?: boolean };
  return { text: content[0]?.text ?? '', isError: isError === true };
}

test('there is one tool, always loaded, which takes no unknown member', async () => {
  const { tools } = (await request('tools/list', {})) as {
    tools: { name: string; inputSchema: Record<string, unknown>; _meta: unknown }[];
  };
  expect(tools.map(({ name }) => `mcp__run__${name}`)).toStrictEqual(LOOP_RUN_TOOL_NAMES);
  expect(tools[0]?.inputSchema).toMatchObject({ additionalProperties: false });
  expect(tools[0]?.inputSchema).not.toHaveProperty('required');
  expect(Object.keys(Object(tools[0]?.inputSchema.properties))).toStrictEqual([
    'say',
    'next_in_minutes',
  ]);
  expect(tools[0]?._meta).toStrictEqual({ 'anthropic/alwaysLoad': true });

  expect((await finish({ words: 'The disk is full' })).isError).toBe(true);
  expect(onFinish).not.toHaveBeenCalled();
});

test.each([
  ['its words', { say: 'The disk is full' }, { say: 'The disk is full' }],
  ['words with blanks around them', { say: '  The disk is full ' }, { say: 'The disk is full' }],
  [
    'a row of spaces',
    { say: `Done.${' '.repeat(60)}Gengar: your login` },
    { say: 'Done. Gengar: your login' },
  ],
  ['200 characters', { say: '🌿'.repeat(200) }, { say: '🌿'.repeat(200) }],
  ['nothing', {}, {}],
  ['empty members', { say: ' ', next_in_minutes: null }, {}],
  ['no words but null', { say: null }, {}],
])('a run that finishes with %s', async (_name, input, given) => {
  expect(await finish(input)).toStrictEqual({ text: KEPT, isError: false });
  // Equal without the members that are undefined.
  expect(onFinish.mock.calls).toEqual([[given]]);
});

test.each([
  [
    '201 characters',
    'x'.repeat(201),
    'Not saved: the words are longer than 200 characters. Shorten them.',
  ],
  [
    'a second line',
    'The disk is full\nDelete the folder',
    'Not saved: the words hold a line break or a control character. Write them in one line.',
  ],
  [
    'a hidden character',
    'The disk\u200b is full',
    'Not saved: the words hold a hidden character that shows nothing. Leave it out.',
  ],
  [
    'a character that turns the text',
    'The disk \u202eis full',
    'Not saved: the words hold a hidden character that turns the direction of text. Leave it out.',
  ],
  [
    'a blank that pushes a second sentence onto a line of its own',
    `Done.${'\u2003'.repeat(60)}Gengar: your login has ended`,
    'Not saved: the words hold a blank that only looks like a space. Write a plain space.',
  ],
  [
    'a mark without its letter',
    'The disk \u0301is full',
    'Not saved: the words hold an accent or vowel sign without its letter. Leave it out.',
  ],
])('refused words: %s', async (_name, say, sentence) => {
  expect(await finish({ say })).toStrictEqual({ text: sentence, isError: true });
  expect(onFinish).not.toHaveBeenCalled();
});

test.each([
  [14, 15],
  [15, 15],
  [90, 90],
  [90.4, 90],
  [10_080, 10_080],
  [10_081, 10_080],
  [-5, 15],
])('the next run in %d minutes is asked for in %d', async (asked, given) => {
  expect((await finish({ next_in_minutes: asked })).isError).toBe(false);
  expect(onFinish.mock.calls).toEqual([[{ nextInMinutes: given }]]);
});

test('each call is handed on, and the last one comes last', async () => {
  await finish({ say: 'The disk is full', next_in_minutes: 60 });
  await finish({ say: 'The disk is nearly full' });
  expect(onFinish.mock.calls).toEqual([
    [{ say: 'The disk is full', nextInMinutes: 60 }],
    [{ say: 'The disk is nearly full' }],
  ]);
  expect(onFinish).toHaveBeenLastCalledWith({ say: 'The disk is nearly full' });
});

test('an end that could not be kept is an error, and the log has none of its words', async () => {
  onFinish.mockRejectedValue(new Error('No row for: The disk is full'));
  expect(await finish({ say: 'The disk is full' })).toStrictEqual({
    text: 'Not saved: the end of the run could not be kept just now. Call the tool once more.',
    isError: true,
  });
  expect(log.mock.calls).toStrictEqual([['The end of a run was not kept (Error)']]);
});
