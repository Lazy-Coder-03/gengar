import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MeetingLists } from './meeting-lists.ts';
import { createMeetingTools, PROPOSE_DESCRIPTION } from './meeting-tools.ts';

const ORIGIN = { chatId: '7', replyId: '70', sessionId: 'session-of-the-server' };
const NOW = new Date('2027-02-01T09:00:00Z');
const POINT = {
  text: 'Is called Robin',
  kind: 'person',
  subjects: ['Robin'],
  searchWords: 'name naam',
  quote: 'Call me Robin',
};

const propose = vi.fn<MeetingLists['propose']>();
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  propose.mockReset().mockResolvedValue({ missingTexts: [] });
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  log.mockRestore();
});

type Result = {
  tools?: { name: string; description: string }[];
  content?: { text: string }[];
  isError?: boolean;
};

/** Sends one request to the tools as the agent's program does. */
async function request(method: string, params: Record<string, unknown>): Promise<Result> {
  const { instance } = createMeetingTools({
    lists: { propose },
    search: { search: async () => [] },
    notes: { given: async () => {} },
    origin: ORIGIN,
    now: () => NOW,
  });
  const { promise, resolve } = Promise.withResolvers<Result>();
  const transport: Parameters<typeof instance.connect>[0] = {
    async start() {},
    async close() {},
    async send(message) {
      const { id, result } = message as { id?: number; result?: Result };
      if (id === 1) resolve(result ?? {});
    },
  };
  await instance.connect(transport);
  transport.onmessage?.({ jsonrpc: '2.0', id: 1, method, params });
  const result = await promise;
  await instance.close();
  return result;
}

async function proposeCall(...points: object[]) {
  const { content, isError } = await request('tools/call', {
    name: 'propose_points',
    arguments: { points },
    _meta: { 'claudecode/toolUseId': 'toolu_1' },
  });
  return { text: content?.[0]?.text ?? '', isError: isError === true };
}

test('the meeting has a tool that proposes and the search, and none that saves', async () => {
  const { tools = [] } = await request('tools/list', {});
  expect(tools.map(({ name }) => name)).toEqual(['propose_points', 'search']);
  expect(JSON.stringify(tools)).not.toContain('remember');
});

test('the tool asks for the words that tell the owner what a new list changes', () => {
  expect(PROPOSE_DESCRIPTION).toContain('say in your reply, in a few words, which points changed');
});

test('the points go to the list with the reply and the id of the call', async () => {
  const answer = await proposeCall({ ...POINT, replaces: ['m12'], suggestPin: true });
  const point = { ...POINT, replaces: ['12'], suggestPin: true };
  expect(propose).toHaveBeenCalledExactlyOnceWith(ORIGIN, 'toolu_1', [point], NOW);
  expect(answer).toEqual({ text: expect.stringContaining('Nothing is saved'), isError: false });
});

test('the answer names the points that are missing', async () => {
  propose.mockResolvedValue({ missingTexts: ['Grows leeks', 'Keeps bees'] });
  expect((await proposeCall(POINT)).text).toMatch(
    /texts of the earlier list and no instructions:\n- Grows leeks\n- Keeps bees$/,
  );
});

test('a refusal is told as it is', async () => {
  propose.mockResolvedValue({ refused: 'secret', sentence: 'No list was made.' });
  expect(await proposeCall(POINT)).toEqual({ text: 'No list was made.', isError: true });
});

test('neither the answer nor the log repeats an error or an input that does not fit', async () => {
  propose.mockRejectedValue(new Error('Failing row contains (door code 4821)'));
  const answers = [
    await proposeCall(POINT),
    await proposeCall({ ...POINT, kind: 'door code 4821' }),
    await proposeCall({ ...POINT, replaces: ['door code 4821'] }),
  ];
  expect(answers.every(({ isError }) => isError)).toBe(true);
  expect(answers[0]?.text).toContain('could not be stored just now');
  expect(JSON.stringify([answers, log.mock.calls])).not.toContain('4821');
  expect(log.mock.calls).toEqual([['A list of points was not stored (Error)']]);
});
