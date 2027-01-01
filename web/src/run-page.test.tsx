import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopsPlace } from './chat-address.ts';
import { createDrafts } from './drafts.ts';
import { createLoopsApiFake, loop, run } from './loops-api-fake.ts';
import type { Run, RunResult } from './loops-types.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { RunPage } from './run-page.tsx';
import { useRun } from './run-page-read.ts';
import type {
  Answer,
  Api,
  ChatMessage,
  Command,
  ReplyStatus,
  ReplyStreamListener,
} from './types.ts';

const TASK = 'Say how full the disk is.\nOnly over 80 %.';
const runMissing = refused('This run does not exist.');

let loopsApi: ReturnType<typeof createLoopsApiFake>;
let api: Pick<Api, 'readChat' | 'readMemorySaves' | 'decideCommand' | 'explainCommand'>;
let readChat: ReturnType<typeof vi.fn<Api['readChat']>>;
let streams: Record<string, ReplyStreamListener>;
let isHidden: boolean;
const onLoginEnded = vi.fn();
const say = vi.fn();
const takeBack = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  isHidden = false;
  streams = {};
  loopsApi = createLoopsApiFake();
  loopsApi.readLoop.mockResolvedValue(ok(loop('3')));
  loopsApi.readRun.mockResolvedValue(ok(run()));
  loopsApi.markRunRead.mockResolvedValue(ok(undefined));
  readChat = vi.fn<Api['readChat']>(async () => ok([task(), reply('The disk is 71 % full.')]));
  api = {
    readChat,
    readMemorySaves: async () => ok([]),
    decideCommand: async () => ok(undefined),
    explainCommand: async () => ok('Deletes old files.'),
  };
  for (const mock of [onLoginEnded, say, takeBack]) mock.mockClear();
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    isHidden ? 'hidden' : 'visible',
  );
  // jsdom has none of these.
  HTMLElement.prototype.scrollIntoView = () => {};
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

function refused(sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status: 404, sentence } };
}

function message(id: string, changes: Partial<ChatMessage>): ChatMessage {
  return {
    id,
    role: 'assistant',
    text: '',
    status: null,
    error: null,
    lastEventNumber: null,
    sendId: null,
    createdAt: '2027-01-01T03:30:00.000Z',
    files: [],
    toolCalls: [],
    commands: [],
    model: null,
    effort: null,
    costUsd: null,
    usage: null,
    contextUse: null,
    ...changes,
  };
}

function task(): ChatMessage {
  return message('1', { role: 'user', text: TASK });
}

function reply(text: string, status: ReplyStatus = 'done', changes: Partial<ChatMessage> = {}) {
  return message('2', { text, status, ...changes });
}

function waitingCommand(): Command {
  return {
    id: '7',
    replyId: '2',
    askedByToolCallId: null,
    command: 'rm old.log',
    timeout: null,
    status: 'waiting',
    isSudo: false,
    protectedService: null,
    waitsBecause: 'It may delete files or lose work.',
    warning: null,
    cannotRunMessage: null,
    canAlwaysAllow: true,
    isAlwaysAllowed: false,
    explanation: 'Deletes one file.',
    usedByToolCallId: null,
    createdAt: '2027-01-01T03:30:00.000Z',
    decidedAt: null,
  };
}

type PageProps = { place?: LoopsPlace; hasLoginEnded?: boolean; isReloading?: boolean };

const drafts = createDrafts();

function openReplyStream(replyId: string, _after: number, listener: ReplyStreamListener) {
  streams[replyId] = listener;
  return () => {
    delete streams[replyId];
  };
}

/** As the app puts the two together. */
function Page({ place = { loopId: '3', runId: '9' }, ...login }: PageProps) {
  const read = useRun(loopsApi, place, onLoginEnded);
  if (place.loopId === undefined || place.runId === undefined) return null;
  return (
    <>
      <h1>{read.loopName}</h1>
      <RunPage
        key={place.runId}
        loopId={place.loopId}
        runId={place.runId}
        read={read}
        loopsApi={loopsApi}
        api={api as Api}
        openReplyStream={openReplyStream}
        drafts={drafts}
        isReloading={login.isReloading ?? false}
        hasLoginEnded={login.hasLoginEnded ?? false}
        say={say}
        takeBack={takeBack}
        onLoginEnded={onLoginEnded}
        onAsk={() => {}}
        onAlwaysAllowed={() => {}}
      />
    </>
  );
}

async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(0));
}

/** In steps, as what an answer changes is drawn only after each `act`. */
async function wait(milliseconds: number) {
  for (let left = milliseconds; left > 0; left -= 100) {
    await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 100)));
  }
}

async function openPage(props: PageProps = {}) {
  const inStrictMode = (shown: PageProps) => (
    <StrictMode>
      <Page {...shown} />
    </StrictMode>
  );
  const view = render(inStrictMode(props));
  await settle();
  return { ...view, show: (shown: PageProps) => view.rerender(inStrictMode(shown)) };
}

async function press(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
}

async function look() {
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  await settle();
}

function list() {
  return screen.getByRole('group', { name: 'Messages' });
}

test('the run stands under its marker and its task, which is closed at first', async () => {
  await openPage();
  expect(loopsApi.readRun).toHaveBeenCalledWith('3', '9');
  expect(readChat).toHaveBeenCalledWith('40');
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Free disk space 3');
  const parts = [...list().querySelectorAll('.message-list-contents > *')];
  expect(parts.map(({ textContent }) => textContent)).toEqual([
    'Run of Fri 1 Jan 2027, 09:00',
    'TaskShow',
    'GengarThe disk is 71 % full.',
    'Nothing to say. $0.01',
  ]);

  await press('Task');
  const button = screen.getByRole('button', { name: 'Task' });
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(button.textContent).toBe('TaskHide');
  expect(document.querySelector('.text-block-text')?.textContent).toBe(TASK);
  await press('Task');
  expect(document.querySelector('.text-block')).toBeNull();
});

test('a long task opens from its first lines to the whole', async () => {
  const lines = Array.from({ length: 20 }, (_, index) => `Line ${index + 1}`).join('\n');
  readChat.mockResolvedValue(ok([{ ...task(), text: lines }, reply('Done.')]));
  await openPage();
  await press('Task');
  const block = () => document.querySelector('.text-block-text')?.textContent ?? '';
  expect(block()).not.toContain('Line 20');
  await press('Show all');
  expect(block()).toBe(lines);
  await press('Show less');
  expect(block()).not.toContain('Line 20');
});

test('the task is no sent message, and a failed run offers no edit of it', async () => {
  readChat.mockResolvedValue(ok([task(), reply('', 'failed', { error: 'Overloaded' })]));
  const statusLine = 'Failed. No reply. Overloaded.';
  loopsApi.readRun.mockResolvedValue(ok(run({ result: 'failed', statusLine })));
  await openPage();
  expect(screen.queryByRole('heading', { name: 'You' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit and send again' })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('alert').textContent).toBe('Failed. No reply. Overloaded. $0.01');
});

test.each<[RunResult, string | null, ReplyStatus]>([
  ['said', null, 'done'],
  ['nothing', 'Nothing to say.', 'done'],
  ['no_result', 'It did not say whether there is something to tell you.', 'done'],
  ['denied', null, 'done'],
  ['closed', 'Ended with the loop. Its command did not run.', 'done'],
  ['stopped', 'Stopped by you.', 'stopped'],
  ['limit', 'Cut off at the limit of $5.00.', 'failed'],
  ['failed', 'Failed. The reply broke off.', 'failed'],
  ['server_stopped', 'Cut off when the server stopped.', 'interrupted'],
])('the status line of a run that ended as %s', async (result, statusLine, status) => {
  readChat.mockResolvedValue(ok([task(), reply('The disk is 71 % full.', status)]));
  loopsApi.readRun.mockResolvedValue(ok(run({ result, statusLine, costLine: 'about $0.03' })));
  await openPage();
  const expected = statusLine === null ? 'about $0.03' : `${statusLine} about $0.03`;
  // The line that a chat has for such a reply does not stand beside it.
  const parts = [...list().querySelectorAll('.message-list-contents > *')];
  expect(parts.slice(2).map(({ textContent }) => textContent)).toEqual([
    'GengarThe disk is 71 % full.',
    expected,
  ]);
});

test('a run without a reply has its status line alone', async () => {
  readChat.mockResolvedValue(ok([]));
  const statusLine = 'Cut off when the server stopped.';
  loopsApi.readRun.mockResolvedValue(
    ok(run({ result: 'server_stopped', statusLine, costLine: '$0.00' })),
  );
  await openPage();
  expect(list().textContent).toBe(
    'Run of Fri 1 Jan 2027, 09:00Cut off when the server stopped. $0.00',
  );
});

test('a run with neither a sentence nor a cost has no status line', async () => {
  loopsApi.readRun.mockResolvedValue(ok(run({ statusLine: null, costLine: null })));
  await openPage();
  expect(document.querySelector('.run-page-status')).toBeNull();
});

test('loading', async () => {
  loopsApi.readRun.mockReturnValue(new Promise(() => {}));
  await openPage();
  expect(list().textContent).toBe('');
  expect(document.activeElement).toBe(list());
  await wait(300);
  expect(document.querySelectorAll('.skeleton').length).toBeGreaterThan(0);
  // Which chat it is comes with the run.
  expect(readChat).not.toHaveBeenCalled();
});

test('failed, and tried again', async () => {
  loopsApi.readRun.mockResolvedValue(noConnection);
  await openPage();
  expect(screen.getByRole('alert').textContent).toBe('This run did not load.');
  loopsApi.readRun.mockResolvedValue(ok(run()));
  await press('Try again');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(list().textContent).toContain('The disk is 71 % full.');
  expect(document.activeElement).toBe(list());
});

test('Try again reads the name of the loop too, where it is missing', async () => {
  loopsApi.readRun.mockResolvedValue(noConnection);
  loopsApi.readLoop.mockResolvedValueOnce(noConnection).mockResolvedValueOnce(noConnection);
  await openPage();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('');
  loopsApi.readRun.mockResolvedValue(ok(run()));
  await press('Try again');
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Free disk space 3');
  const reads = loopsApi.readLoop.mock.calls.length;
  await look();
  expect(loopsApi.readLoop).toHaveBeenCalledTimes(reads);
});

test('failed for its messages alone, and tried again', async () => {
  readChat.mockResolvedValue(noConnection);
  await openPage();
  expect(screen.getByRole('alert').textContent).toBe('This run did not load.');
  readChat.mockResolvedValue(ok([task(), reply('The disk is 71 % full.')]));
  await press('Try again');
  expect(list().textContent).toContain('The disk is 71 % full.');
});

test.each([
  ['the run', () => loopsApi.readRun.mockResolvedValue(runMissing)],
  ['the loop', () => loopsApi.readRun.mockResolvedValue(refused('This loop does not exist.'))],
  ['its chat', () => readChat.mockResolvedValue(refused('This chat does not exist'))],
])('gone, when %s is', async (_, answer) => {
  answer();
  await openPage();
  expect(list().textContent).toBe('This run is gone.');
  expect(within(list()).queryByRole('button')).toBeNull();
  expect(say).not.toHaveBeenCalled();
});

test('a 404 of something before the server does not say that the run is gone', async () => {
  loopsApi.readRun.mockResolvedValue(refused('Not Found'));
  await openPage();
  expect(screen.getByRole('alert').textContent).toBe('This run did not load.');
});

test('a run deleted while it is open is gone at the next look', async () => {
  await openPage();
  loopsApi.readRun.mockResolvedValue(runMissing);
  await look();
  expect(list().textContent).toBe('This run is gone.');
  expect(document.activeElement).toBe(list());
});

test('a later read that fails leaves the run as it is', async () => {
  await openPage();
  loopsApi.readRun.mockResolvedValue(noConnection);
  await look();
  expect(list().textContent).toContain('The disk is 71 % full.');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('connection lost', async () => {
  loopsApi.readRun.mockResolvedValue(
    ok(run({ state: 'running', result: null, statusLine: null, costLine: null })),
  );
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  await openPage();
  act(() => streams['2']?.onConnection(false));
  expect(list().textContent).toContain(
    'Connection lost. The reply carries on, and this page is reconnecting.',
  );
});

test('login ended', async () => {
  loopsApi.readRun.mockResolvedValue(loginEnded);
  const { show } = await openPage();
  expect(onLoginEnded).toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
  expect(screen.getByRole('button', { name: 'Log in again' })).toBeTruthy();
  // While the page loads anew it says neither.
  show({ isReloading: true });
  expect(screen.queryByRole('alert')).toBeNull();

  show({});
  loopsApi.readRun.mockResolvedValue(ok(run()));
  await look();
  expect(list().textContent).toContain('The disk is 71 % full.');
});

test('a login that ends over an open run is told under it', async () => {
  const { show } = await openPage();
  show({ hasLoginEnded: true });
  expect(list().textContent).toContain('The disk is 71 % full.');
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
});

test('a login that ended before the messages came is told in their place', async () => {
  readChat.mockResolvedValue(loginEnded);
  await openPage({ hasLoginEnded: true });
  expect(onLoginEnded).toHaveBeenCalled();
  expect(list().textContent).toBe('Your login has ended.Log in again');
});

const running = run({ state: 'running', result: null, statusLine: null, costLine: null });

test('a run under way shows its words as they come, and its status line at the end', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('', 'running')]));
  await openPage();
  expect(screen.getByText('Working')).toBeTruthy();
  act(() => streams['2']?.onText('The disk is 91 % full.'));
  // Each word waits for the one before it to be drawn.
  for (let frame = 0; frame < 60; frame += 1) await wait(16);
  expect(list().textContent).toContain('The disk is 91 % full.');

  loopsApi.readRun.mockResolvedValue(ok(run({ result: 'said', statusLine: null })));
  readChat.mockResolvedValue(ok([task(), reply('The disk is 91 % full.')]));
  act(() => streams['2']?.onFinished({ status: 'done', saved: true }));
  await settle();
  expect(document.querySelector('.run-page-status')?.textContent).toBe('$0.01');
  // A state that changes by itself is not told.
  expect(say).not.toHaveBeenCalled();
});

test('a run whose reply has not begun works, and is looked at until it has', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([]));
  await openPage();
  expect(screen.getByText('Working')).toBeTruthy();
  readChat.mockResolvedValue(ok([task(), reply('', 'running')]));
  await wait(3_000);
  expect(streams['2']).toBeDefined();
  const reads = loopsApi.readRun.mock.calls.length;
  await wait(30_000);
  expect(loopsApi.readRun).toHaveBeenCalledTimes(reads);
});

test('a run that has ended has its messages read once more, as the last read can be older', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([]));
  await openPage();
  loopsApi.readRun.mockResolvedValue(ok(run()));
  readChat.mockResolvedValueOnce(ok([]));
  readChat.mockResolvedValue(ok([task(), reply('The disk is 71 % full.')]));
  await wait(3_000);
  await settle();
  expect(list().textContent).toContain('The disk is 71 % full.');
});

test('a run that the server settles late is read until it has ended, and not while hidden', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  await openPage();
  isHidden = true;
  const reads = loopsApi.readRun.mock.calls.length;
  await wait(9_000);
  expect(loopsApi.readRun).toHaveBeenCalledTimes(reads);
  isHidden = false;
  loopsApi.readRun.mockResolvedValue(ok(run()));
  await wait(3_000);
  expect(document.querySelector('.run-page-status')?.textContent).toBe('Nothing to say. $0.01');
  const readsAtEnd = loopsApi.readRun.mock.calls.length;
  await wait(30_000);
  expect(loopsApi.readRun).toHaveBeenCalledTimes(readsAtEnd);
});

test('a reply whose end was not saved offers no chat and no next message', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  await openPage();
  act(() => streams['2']?.onFinished({ status: 'done', saved: false }));
  expect(screen.getByRole('alert').textContent).toBe('The reply broke off. It was not saved.');
  expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
});

test('a command that waits is told once, and a decision reads the run again', async () => {
  const waiting = run({ state: 'waiting', result: null, statusLine: null, costLine: null });
  loopsApi.readRun.mockResolvedValue(ok(waiting));
  const asked = reply('I would remove one file.', 'done', { commands: [waitingCommand()] });
  readChat.mockResolvedValue(ok([task(), asked]));
  await openPage();
  expect(say.mock.calls).toEqual([['A command waits for your decision']]);
  expect(document.querySelector('.run-page-status')).toBeNull();

  const denied = { ...waitingCommand(), status: 'denied', decidedAt: '2027-01-01T03:40:00.000Z' };
  readChat.mockResolvedValue(ok([task(), { ...asked, commands: [denied] }]));
  loopsApi.readRun.mockResolvedValue(ok(run({ result: 'denied', statusLine: null })));
  await wait(1_000);
  await press('Deny');
  await settle();
  expect(say).toHaveBeenLastCalledWith('Command denied');
  expect(document.querySelector('.run-page-status')?.textContent).toBe('$0.01');
});

const said = run({ result: 'said', statusLine: null });

test('read once', async () => {
  loopsApi.readRun.mockResolvedValue(ok(said));
  await openPage();
  expect(loopsApi.markRunRead.mock.calls).toEqual([['3', '9']]);
  await look();
  act(() => void window.dispatchEvent(new Event('focus')));
  await settle();
  expect(loopsApi.markRunRead).toHaveBeenCalledOnce();
});

test('not while hidden', async () => {
  isHidden = true;
  loopsApi.readRun.mockResolvedValue(ok(said));
  await openPage();
  act(() => void window.dispatchEvent(new Event('focus')));
  expect(loopsApi.markRunRead).not.toHaveBeenCalled();
  isHidden = false;
  await look();
  expect(loopsApi.markRunRead).toHaveBeenCalledOnce();
});

test('not read before its words are there', async () => {
  loopsApi.readRun.mockResolvedValue(ok(said));
  let answer = (_: Answer<ChatMessage[]>) => {};
  readChat.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await openPage();
  expect(loopsApi.markRunRead).not.toHaveBeenCalled();
  answer(ok([task(), reply('The disk is 71 % full.')]));
  await settle();
  expect(loopsApi.markRunRead).toHaveBeenCalledOnce();
});

test('a run that did not say whether there is something is reported as read too', async () => {
  loopsApi.readRun.mockResolvedValue(ok(run({ result: 'no_result' })));
  await openPage();
  expect(loopsApi.markRunRead).toHaveBeenCalledOnce();
});

test.each([
  ['with nothing to say', run()],
  ['under way', running],
])('a run %s is not reported as read', async (_, shown) => {
  loopsApi.readRun.mockResolvedValue(ok(shown));
  await openPage();
  expect(loopsApi.markRunRead).not.toHaveBeenCalled();
});

test('a report that did not arrive goes again at the next look', async () => {
  loopsApi.readRun.mockResolvedValue(ok(said));
  loopsApi.markRunRead.mockResolvedValue(noConnection);
  await openPage();
  await look();
  expect(loopsApi.markRunRead).toHaveBeenCalledTimes(2);
  loopsApi.markRunRead.mockResolvedValue(ok(undefined));
  await look();
  await look();
  expect(loopsApi.markRunRead).toHaveBeenCalledTimes(3);
});

test('an answer for a run that was left changes nothing, and coming back reads it anew', async () => {
  const answers: ((answer: Answer<Run>) => void)[] = [];
  loopsApi.readRun.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  const { show } = await openPage();
  const asked = answers.length;
  show({ place: { loopId: '3' } });
  await settle();
  for (const answer of answers) answer(loginEnded);
  await settle();
  expect(onLoginEnded).not.toHaveBeenCalled();

  show({ place: { loopId: '3', runId: '9' } });
  await settle();
  expect(answers.length).toBeGreaterThan(asked);
  expect(list().textContent).toBe('');
  answers.at(-1)?.(ok(run()));
  await settle();
  expect(list().textContent).toContain('The disk is 71 % full.');
});

test('an answer for one run does not stand at another', async () => {
  const answers: Record<string, (answer: Answer<Run>) => void> = {};
  loopsApi.readRun.mockImplementation(
    (_, runId) => new Promise((resolve) => (answers[runId] = resolve)),
  );
  const { show } = await openPage();
  show({ place: { loopId: '3', runId: '10' } });
  await settle();
  answers['10']?.(ok(run({ markerLine: 'Run of Fri 1 Jan 2027, 12:00' })));
  answers['9']?.(ok(run()));
  await settle();
  expect(list().textContent).toContain('Run of Fri 1 Jan 2027, 12:00');
});

test('a report of a read that is still on its way when the run is left does nothing', async () => {
  loopsApi.readRun.mockResolvedValue(ok(said));
  let answer = (_: Answer<undefined>) => {};
  loopsApi.markRunRead.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const { show } = await openPage();
  show({ place: { loopId: '3' } });
  answer(loginEnded);
  await settle();
  expect(onLoginEnded).not.toHaveBeenCalled();
  show({});
  await settle();
  expect(loopsApi.markRunRead).toHaveBeenCalledTimes(2);
});

test('the name of the loop is asked for again until it is there', async () => {
  loopsApi.readLoop.mockResolvedValue(noConnection);
  await openPage();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('');
  loopsApi.readLoop.mockResolvedValue(ok(loop('3')));
  await look();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Free disk space 3');
  const reads = loopsApi.readLoop.mock.calls.length;
  await look();
  expect(loopsApi.readLoop).toHaveBeenCalledTimes(reads);
});

/** From now on each read of the run and of its chat is answered this long after it was asked. */
function answerAfter(milliseconds: number, shown: () => Run, messages: () => ChatMessage[]) {
  const later = () => new Promise((resolve) => setTimeout(resolve, milliseconds));
  loopsApi.readRun.mockImplementation(async () => {
    await later();
    return ok(shown());
  });
  readChat.mockImplementation(async () => {
    await later();
    return ok(messages());
  });
}

test.each([60, 700, 3_500])('a run under way opens with answers after %i ms', async (slowness) => {
  const messages = [task(), reply('The disk', 'running')];
  answerAfter(
    slowness,
    () => running,
    () => messages,
  );
  await openPage();
  // The messages are asked for at the step after the answer about the run.
  await wait(2 * slowness + 200);
  expect(list().textContent).toContain('The disk');
  expect(streams['2']).toBeDefined();
});

test.each([60, 700, 3_500])('a run ends with answers after %i ms', async (slowness) => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  await openPage();
  let shown = running;
  answerAfter(
    slowness,
    () => shown,
    () => [task(), reply('The disk is full.')],
  );
  act(() => streams['2']?.onFinished({ status: 'done', saved: true }));
  // The server settles the run a moment after its reply.
  await wait(slowness + 10);
  shown = said;
  const reads = readChat.mock.calls.length;
  await wait(3_000 + 2 * slowness + 10);
  expect(document.querySelector('.run-page-status')?.textContent).toBe('$0.01');
  expect(loopsApi.markRunRead).toHaveBeenCalledOnce();
  // One with the run, and one as it has ended.
  expect(readChat.mock.calls.length - reads).toBeLessThanOrEqual(2);
});

test('a failed read of the run after an answered command is made again', async () => {
  const waiting = run({ state: 'waiting', result: null, statusLine: null, costLine: null });
  loopsApi.readRun.mockResolvedValue(ok(waiting));
  const asked = reply('I would remove one file.', 'done', { commands: [waitingCommand()] });
  readChat.mockResolvedValue(ok([task(), asked]));
  await openPage();
  const denied = { ...waitingCommand(), status: 'denied', decidedAt: '2027-01-01T03:40:00.000Z' };
  readChat.mockResolvedValue(ok([task(), { ...asked, commands: [denied] }]));
  loopsApi.readRun.mockResolvedValue(noConnection);
  await wait(1_000);
  await press('Deny');
  await wait(3_000);
  expect(document.querySelector('.run-page-status')).toBeNull();
  loopsApi.readRun.mockResolvedValue(ok(said));
  await wait(3_000);
  expect(document.querySelector('.run-page-status')?.textContent).toBe('$0.01');
  expect(loopsApi.markRunRead).toHaveBeenCalledOnce();
});

test('not read while the messages are from before its end', async () => {
  const waiting = run({ state: 'waiting', result: null, statusLine: null, costLine: null });
  loopsApi.readRun.mockResolvedValue(ok(waiting));
  const asked = reply('I would remove one file.', 'done', { commands: [waitingCommand()] });
  readChat.mockResolvedValue(ok([task(), asked]));
  await openPage();
  // The command was answered on another device.
  loopsApi.readRun.mockResolvedValue(ok(said));
  readChat.mockResolvedValue(noConnection);
  await look();
  expect(loopsApi.markRunRead).not.toHaveBeenCalled();
  readChat.mockResolvedValue(ok([task(), asked, message('5', { text: 'Done.', status: 'done' })]));
  await wait(3_000);
  expect(list().textContent).toContain('Done.');
  expect(loopsApi.markRunRead).toHaveBeenCalledOnce();
});

test('the grey rows stay as they are from the first read until the messages are there', async () => {
  answerAfter(
    700,
    () => run(),
    () => [task(), reply('The disk is 71 % full.')],
  );
  await openPage();
  await wait(400);
  const rows = document.querySelector('.skeleton');
  expect(rows).not.toBeNull();
  await wait(900);
  expect(document.querySelector('.skeleton')).toBe(rows);
  await wait(200);
  expect(list().textContent).toContain('The disk is 71 % full.');
});

test('the text typed for the new chat is neither shown nor changed by a run that loads', async () => {
  drafts.write('new', { text: 'And in win' });
  loopsApi.readRun.mockResolvedValue(runMissing);
  await openPage();
  expect(list().textContent).toBe('This run is gone.');
  expect(drafts.read('new')).toEqual({ text: 'And in win' });
  drafts.clear('new');
});

test('a dropped file does not open in the place of the page', async () => {
  await openPage();
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.assign(drop, { dataTransfer: { types: ['Files'], items: [] } });
  act(() => void window.dispatchEvent(drop));
  expect(drop.defaultPrevented).toBe(true);
});

test('a login that ended between a run and its reply is asked for again only at a look', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  await openPage();
  loopsApi.readRun.mockResolvedValue(loginEnded);
  readChat.mockResolvedValue(loginEnded);
  await wait(3_100);
  expect(onLoginEnded).toHaveBeenCalled();
  onLoginEnded.mockClear();
  const reads = loopsApi.readRun.mock.calls.length;
  await wait(30_000);
  expect(onLoginEnded).not.toHaveBeenCalled();
  expect(loopsApi.readRun).toHaveBeenCalledTimes(reads);

  // The login has come back in another tab, and the reads go on.
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('The disk is 71 % full.')]));
  await look();
  loopsApi.readRun.mockResolvedValue(ok(run()));
  await wait(3_100);
  expect(document.querySelector('.run-page-status')?.textContent).toBe('Nothing to say. $0.01');
});

const waitingRun = run({ state: 'waiting', result: null, statusLine: null, costLine: null });

function askedReply(changes: Partial<Command> = {}) {
  const commands = [{ ...waitingCommand(), ...changes }];
  return reply('I would remove one file.', 'done', { commands });
}

function stopButton() {
  return screen.queryByRole('button', { name: 'Stop, Free disk space 3' });
}

test('Stop stands under a run that goes on, and under no other', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([]));
  await openPage();
  // Also before its reply has begun.
  expect(stopButton()).not.toBeNull();
  expect(list().contains(stopButton())).toBe(false);
  readChat.mockResolvedValue(ok([task(), reply('', 'running')]));
  await wait(3_000);
  expect(stopButton()).not.toBeNull();

  // Its reply has ended and its command waits, which the run is not known to do yet.
  readChat.mockResolvedValue(ok([task(), askedReply()]));
  act(() => streams['2']?.onFinished({ status: 'done', saved: true }));
  await settle();
  expect(screen.getByRole('button', { name: 'Show waiting command' })).toBeTruthy();
  expect(stopButton()).toBeNull();

  loopsApi.readRun.mockResolvedValue(ok(run()));
  await wait(3_000);
  expect(stopButton()).toBeNull();
});

test('Stop asks for the run of the page, and goes once the run is known as stopped', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  await openPage();
  await wait(400);
  const stop = stopButton();
  stop?.focus();
  loopsApi.stopRun.mockImplementation(async () => {
    loopsApi.readRun.mockResolvedValue(
      ok(run({ result: 'stopped', statusLine: 'Stopped by you.', costLine: 'About $0.03' })),
    );
    readChat.mockResolvedValue(ok([task(), reply('The disk', 'stopped')]));
    return ok(undefined);
  });
  await press('Stop, Free disk space 3');
  // The stream of the reply tells nothing here.
  await settle();
  expect(loopsApi.stopRun.mock.calls).toEqual([['3', '9']]);
  expect(stopButton()).toBeNull();
  expect(document.activeElement).toBe(list());
  expect(document.querySelector('.run-page-status')?.textContent).toBe(
    'Stopped by you. About $0.03',
  );
});

test('a Stop that came too late says nothing, and the run is shown as it ended', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  await openPage();
  await wait(400);
  const over = { kind: 'refused', status: 409, sentence: 'This run has ended' } as const;
  loopsApi.stopRun.mockResolvedValue({ ok: false, failure: over });
  let answerRun = (_: Answer<Run>) => {};
  loopsApi.readRun.mockImplementation(() => new Promise((resolve) => (answerRun = resolve)));
  readChat.mockResolvedValue(ok([task(), reply('The disk is full.')]));
  await press('Stop, Free disk space 3');
  expect(screen.queryByText(/Not stopped/)).toBeNull();
  answerRun(ok(said));
  await settle();
  expect(screen.queryByText(/Not stopped/)).toBeNull();
  expect(stopButton()).toBeNull();
});

test('a Stop that comes as the command begins to wait says nothing until its card shows', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('', 'running')]));
  await openPage();
  await wait(400);
  const waits = { kind: 'refused', status: 409, sentence: 'This run waits' } as const;
  loopsApi.stopRun.mockResolvedValue({ ok: false, failure: waits });
  loopsApi.readRun.mockResolvedValue(ok(waitingRun));
  const answers: ((answer: Answer<ChatMessage[]>) => void)[] = [];
  readChat.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  await press('Stop, Free disk space 3');
  // More than one read can be on its way, and the first answers count for nothing.
  for (let at = 0; at < answers.length; at += 1) {
    expect(screen.queryByText(/Not stopped/)).toBeNull();
    answers[at]?.(ok([task(), askedReply()]));
    await settle();
  }
  expect(screen.queryByText(/Not stopped/)).toBeNull();
  expect(stopButton()).toBeNull();
  expect(screen.getByRole('button', { name: 'Show waiting command' })).toBeTruthy();
});

/** Opens a run under way and presses Stop, which the server refuses, and the read after that is lost. */
async function pressLateStop() {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  await openPage();
  await wait(400);
  const over = { kind: 'refused', status: 409, sentence: 'This run waits' } as const;
  loopsApi.stopRun.mockResolvedValue({ ok: false, failure: over });
  loopsApi.readRun.mockResolvedValueOnce(noConnection);
}

test('a late Stop is over once the messages tell so, also when the read of the run is lost', async () => {
  await pressLateStop();
  loopsApi.readRun.mockResolvedValue(ok(waitingRun));
  readChat.mockResolvedValueOnce(noConnection);
  readChat.mockResolvedValue(ok([task(), askedReply()]));
  // The stream of the reply tells nothing.
  await press('Stop, Free disk space 3');
  await wait(6_000);
  expect(document.querySelector('.run-foot')).toBeNull();
  expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
});

test('a run that goes on with another reply after a late Stop can be stopped', async () => {
  await pressLateStop();
  readChat.mockResolvedValue(noConnection);
  await press('Stop, Free disk space 3');
  await wait(300);
  expect(screen.getByRole('button', { name: 'Stopping, Free disk space 3' })).toBeTruthy();
  // Allowed on another device.
  const allowed = askedReply({ status: 'allowed', decidedAt: '2027-01-01T03:40:00.000Z' });
  readChat.mockResolvedValue(ok([task(), allowed, message('5', { status: 'running' })]));
  await look();
  loopsApi.stopRun.mockResolvedValue(ok(undefined));
  await press('Stop, Free disk space 3');
  expect(loopsApi.stopRun).toHaveBeenCalledTimes(2);
});

test('the answer of a Stop leaves the read of another run alone that was opened meanwhile', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  const { show } = await openPage();
  await wait(400);
  let answerStop = (_: Answer<undefined>) => {};
  loopsApi.stopRun.mockReturnValue(new Promise((resolve) => (answerStop = resolve)));
  await press('Stop, Free disk space 3');
  let answerRun = (_: Answer<Run>) => {};
  loopsApi.readRun.mockImplementation(
    (_, runId) =>
      new Promise((resolve) => {
        if (runId === '8') answerRun = resolve;
      }),
  );
  readChat.mockResolvedValue(ok([task(), reply('The other disk is 12 % full.')]));
  show({ place: { loopId: '3', runId: '8' } });
  await settle();
  answerStop(ok(undefined));
  await settle();
  answerRun(ok(run({ chatId: '41' })));
  await settle();
  expect(list().textContent).toContain('The other disk is 12 % full.');
});

test('a login that had ended at Stop is told to the page', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  await openPage();
  await wait(400);
  loopsApi.stopRun.mockResolvedValue(loginEnded);
  await press('Stop, Free disk space 3');
  expect(onLoginEnded).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Not stopped/)).toBeNull();
});

test('no Stop under a run that has ended while its reply still seems to run', async () => {
  loopsApi.readRun.mockResolvedValue(ok(said));
  readChat.mockResolvedValue(ok([task(), reply('The disk', 'running')]));
  await openPage();
  expect(streams['2']).toBeDefined();
  expect(stopButton()).toBeNull();
});

/** jsdom has no layout. Without a height a command counts as cut, and a list as too low for the strip. */
function giveHeights() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 358, 20),
  );
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
}

test('after Allow the run goes on with Stop under it', async () => {
  giveHeights();
  loopsApi.readRun.mockResolvedValue(ok(waitingRun));
  readChat.mockResolvedValue(ok([task(), askedReply()]));
  await openPage();
  expect(screen.getByRole('group', { name: 'This loop wants to run a command' })).toBeTruthy();
  expect(stopButton()).toBeNull();
  await wait(1_000);

  const allowed = askedReply({ status: 'allowed', decidedAt: '2027-01-01T03:40:00.000Z' });
  const goesOn = (text: string, status: ReplyStatus) =>
    ok([task(), allowed, message('5', { text, status })]);
  let answerRun = (_: Answer<Run>) => {};
  let answerChat = (_: Answer<ChatMessage[]>) => {};
  api.decideCommand = async () => {
    readChat.mockImplementation(() => new Promise((resolve) => (answerChat = resolve)));
    loopsApi.readRun.mockImplementation(() => new Promise((resolve) => (answerRun = resolve)));
    return ok('5');
  };
  await press('Allow');
  // Before the run is known to go on, and in exchange for the strip, whose card is still there.
  expect(screen.getByRole('button', { name: 'Allowing' })).toBeTruthy();
  expect(stopButton()).not.toBeNull();
  expect(screen.queryByRole('button', { name: 'Show waiting command' })).toBeNull();
  answerChat(goesOn('', 'running'));
  answerRun(ok(running));
  await settle();

  // Stop does not go and come again between the end of the reply and that of the run.
  readChat.mockResolvedValue(goesOn('Done.', 'done'));
  act(() => streams['5']?.onFinished({ status: 'done', saved: true }));
  await settle();
  expect(stopButton()).not.toBeNull();
  answerRun(ok(said));
  await settle();
  expect(stopButton()).toBeNull();
});

test('another command that waits keeps its strip while one is allowed', async () => {
  giveHeights();
  loopsApi.readRun.mockResolvedValue(ok(waitingRun));
  const commands = [waitingCommand(), { ...waitingCommand(), id: '8', command: 'rm new.log' }];
  readChat.mockResolvedValue(ok([task(), reply('', 'done', { commands })]));
  await openPage();
  await wait(1_000);
  api.decideCommand = async () => {
    readChat.mockReturnValue(new Promise(() => {}));
    return ok('5');
  };
  const [allow] = screen.getAllByRole('button', { name: 'Allow' });
  if (allow) fireEvent.click(allow);
  await settle();
  expect(stopButton()).not.toBeNull();
  expect(screen.getByRole('button', { name: 'Show waiting command' })).toBeTruthy();
});

test('a run opens at the card of its command, which has the focus', async () => {
  const scrolled: Element[] = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this);
  };
  loopsApi.readRun.mockResolvedValue(ok(waitingRun));
  readChat.mockResolvedValue(ok([task(), askedReply()]));
  await openPage();
  await wait(100);
  const card = screen.getByRole('group', { name: 'This loop wants to run a command' });
  expect(document.activeElement).toBe(card);
  expect(scrolled).toEqual([card.closest('.reply-card')]);
  // Only on arrival: a later look leaves the owner where they read.
  list().focus();
  await look();
  await wait(100);
  expect(document.activeElement).toBe(list());
});

test('a run opened at its card leaves the focus that went elsewhere meanwhile', async () => {
  loopsApi.readRun.mockResolvedValue(ok(waitingRun));
  let answer = (_: Answer<ChatMessage[]>) => {};
  readChat.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await openPage();
  const other = document.body.appendChild(document.createElement('button'));
  other.focus();
  answer(ok([task(), askedReply()]));
  await settle();
  await wait(100);
  expect(document.activeElement).toBe(other);
  other.remove();
});

test('a command that begins to wait in an open run takes no focus', async () => {
  loopsApi.readRun.mockResolvedValue(ok(running));
  readChat.mockResolvedValue(ok([task(), reply('', 'running')]));
  await openPage();
  await wait(100);
  loopsApi.readRun.mockResolvedValue(ok(waitingRun));
  readChat.mockResolvedValue(ok([task(), askedReply()]));
  act(() => streams['2']?.onFinished({ status: 'done', saved: true }));
  await settle();
  await wait(100);
  expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
  expect(document.activeElement).toBe(list());
});

test('buttons that go with the end of the loop leave the focus in the list', async () => {
  loopsApi.readRun.mockResolvedValue(ok(waitingRun));
  readChat.mockResolvedValue(ok([task(), askedReply()]));
  await openPage();
  await wait(100);
  screen.getByRole('button', { name: 'Deny' }).focus();
  loopsApi.readRun.mockResolvedValue(
    ok(run({ result: 'closed', statusLine: 'Ended with the loop. Its command did not run.' })),
  );
  readChat.mockResolvedValue(ok([task(), askedReply({ loopClosed: 'deleted' })]));
  await look();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  expect(screen.getByRole('group', { name: 'This loop wanted to run a command' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Show waiting command' })).toBeNull();
  expect(document.activeElement).toBe(list());
});
