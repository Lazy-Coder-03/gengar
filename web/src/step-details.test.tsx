import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { Reply, type ReplyChat } from './reply.tsx';
import { StepDetails } from './step-details.tsx';
import type { StepExplanation } from './step-explanations.ts';
import type { Answer, Command, ShownMessage, ToolCall, WholeToolCall } from './types.ts';

const readStep = vi.fn<(id: string) => Promise<Answer<WholeToolCall>>>();
const openStepExplanation = vi.fn<(id: string) => void>();
const askStepExplanation = vi.fn<(id: string) => void>();

beforeEach(() => {
  readStep.mockReset();
  openStepExplanation.mockReset();
  askStepExplanation.mockReset();
  HTMLElement.prototype.scrollIntoView = () => {};
  return () => Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function step(name: string, input: unknown, changes: Partial<ToolCall> = {}): ToolCall {
  return {
    id: '4',
    parentToolCallId: null,
    name,
    status: 'done',
    textPosition: 0,
    inputText: JSON.stringify(input),
    isInputCut: false,
    result: 'Leeks, beans',
    isResultCut: false,
    ...changes,
  };
}

function whole(input: unknown, result: string | null, status = 'done'): Answer<WholeToolCall> {
  const value = { id: '4', replyId: '2', parentToolCallId: null, name: 'Bash' };
  return { ok: true, value: { ...value, status, input, result } };
}

function details(shown: ToolCall, isAlwaysAllowed = false) {
  return <StepDetails step={shown} isAlwaysAllowed={isAlwaysAllowed} readStep={readStep} />;
}

/** Each label, sentence and text of the details, the agent's text in brackets. */
function parts() {
  const own = '.step-details-label, .step-details-sentence, .step-details-note, [role="alert"]';
  const selector = `${own}, .text-block-text, .explanation-text, .explanation-note`;
  return [...document.querySelectorAll(selector)].map((part) => {
    return part.matches('.text-block-text') ? `[${part.textContent}]` : part.textContent;
  });
}

function partsOf(...args: Parameters<typeof details>) {
  const { unmount } = render(details(...args));
  const shown = parts();
  unmount();
  return shown;
}

/** The button of the input, or of the result, which come in this order. */
function button(place: number) {
  return screen.getAllByRole('button')[place] as HTMLElement;
}

/** Presses, and lets the answer arrive. */
async function press(element: HTMLElement) {
  await act(async () => fireEvent.click(element));
}

function lines(word: string) {
  return Array.from({ length: 20 }, (_, index) => `${word} ${index}`).join('\n');
}

test('the details of each kind', () => {
  const result = ['Result', '[Leeks, beans]'];
  const kinds: [string, object, string[]][] = [
    ['Bash', { command: 'ls notes' }, ['Command', '[ls notes]']],
    ['Read', { file_path: 'notes/leeks.md' }, ['File', '[notes/leeks.md]']],
    ['Grep', { pattern: 'leek' }, ['Search', '[leek]']],
    ['WebSearch', { query: 'leek soil' }, ['Search', '[leek soil]']],
    ['WebFetch', { url: 'https://leeks.example' }, ['Address', '[https://leeks.example]']],
    ['Agent', { description: 'Look', prompt: 'Look it up.' }, ['Task', '[Look it up.]']],
    ['Write', { file_path: 'a.md' }, ['Input', '[{\n  "file_path": "a.md"\n}]']],
    ['mcp__gmail__search', { q: 'leek' }, ['Input', '[{\n  "q": "leek"\n}]']],
  ];
  for (const [name, input, shown] of kinds) {
    expect(partsOf(step(name, input))).toEqual([...shown, ...result]);
  }
});

test('a sentence says how a step ended, before its input', () => {
  const read = { file_path: 'a.md' };
  expect(partsOf(step('Read', read, { status: 'failed' }))).toEqual([
    'Failed. The result says more.',
    'File',
    '[a.md]',
    'Result',
    '[Leeks, beans]',
  ]);
  expect(partsOf(step('Bash', { command: 'ls' }), true)[0]).toBe(
    'You always allow this command, so it did not ask.',
  );
});

test('an input that was not kept says so in its place', () => {
  expect(partsOf(step('Write', { notStored: 'too_large' }))).toEqual([
    'Input',
    'The input was too large to keep.',
    'Result',
    '[Leeks, beans]',
  ]);
});

test('a cut input shows as it is', () => {
  const inputText = '{"command":"cat <<END\\nle';
  const cut = step('Bash', {}, { inputText, isInputCut: true });
  expect(partsOf(cut).slice(0, 2)).toEqual(['Input', `[${inputText}]`]);
});

test('a result that is missing or empty says so', () => {
  const resultOf = (changes: Partial<ToolCall>) =>
    partsOf(step('Read', { file_path: 'a.md' }, changes)).slice(-2);
  expect(resultOf({ status: 'running', result: null })).toEqual(['Result', 'No result yet.']);
  expect(resultOf({ result: '' })).toEqual(['Result', 'No output.']);
  // Its sentence tells what came of it.
  expect(resultOf({ status: 'interrupted', result: null })).toEqual(['File', '[a.md]']);
});

test('texts that stay the same are not worked out again', () => {
  const shown = step('Bash', { command: 'ls' });
  const { rerender } = render(details(shown));
  const parse = vi.spyOn(JSON, 'parse');
  const search = vi.spyOn(String.prototype, 'search');
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  rerender(details({ ...shown }));
  expect(parse).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
});

test('markup in an input and a result is text', () => {
  const markup = '<b>bold</b> **strong** [a](https://a.example) https://a.example';
  const { container } = render(details(step('Bash', { command: markup }, { result: markup })));
  expect(parts()).toEqual(['Command', `[${markup}]`, 'Result', `[${markup}]`]);
  expect(container.querySelector('a, b, strong, h3')).toBeNull();
});

test('Show all reads only what was cut', async () => {
  readStep.mockResolvedValue(whole({ command: lines('ls') }, lines('leek')));
  const { unmount } = render(
    details(step('Bash', { command: lines('ls') }, { result: lines('leek') })),
  );
  await press(button(0));
  expect(button(0).textContent).toBe('Show less');
  expect(parts()[1]).toBe(`[${lines('ls')}]`);
  await press(button(1));
  expect(parts()[3]).toBe(`[${lines('leek')}]`);
  expect(readStep).not.toHaveBeenCalled();
  unmount();

  const cut = { inputText: '{"command":"ls 0', isInputCut: true, result: 'le', isResultCut: true };
  render(details(step('Bash', {}, cut)));
  await press(button(0));
  expect(readStep.mock.calls).toEqual([['4']]);
  // The result stays as short as it was.
  expect(parts()).toEqual(['Command', `[${lines('ls')}]`, 'Result', expect.any(String)]);
  expect(button(1).textContent).toBe('Show all');
  await press(button(1));
  expect(parts()[3]).toBe(`[${lines('leek')}]`);
  await press(button(1));
  await press(button(1));
  expect(parts()[3]).toBe(`[${lines('leek')}]`);
  expect(readStep).toHaveBeenCalledTimes(1);
});

test('two presses while it loads read once', async () => {
  let answer = (_: Answer<WholeToolCall>) => {};
  readStep.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const cut = { inputText: '{"command":"l', isInputCut: true, result: 'le', isResultCut: true };
  render(details(step('Bash', {}, cut)));
  await press(button(0));
  expect([button(0).textContent, button(1).textContent]).toEqual(['Loading', 'Show all']);
  await press(button(1));
  expect([button(0).textContent, button(1).textContent]).toEqual(['Loading', 'Loading']);
  await act(async () => answer(whole({ command: 'ls' }, 'leeks')));
  expect(parts()).toEqual(['Command', '[ls]', 'Result', '[leeks]']);
  // Both keep their button, which has the focus.
  expect([button(0).textContent, button(1).textContent]).toEqual(['Show less', 'Show less']);
  expect(readStep).toHaveBeenCalledTimes(1);
});

test('a failed read can be tried again', async () => {
  const noConnection = 'Not loaded: no connection to the server. Press Show all to try again.';
  const sentence = 'This step does not exist';
  const failures: [Answer<never>, string][] = [
    [{ ok: false, failure: { kind: 'no-connection' } }, noConnection],
    [{ ok: false, failure: { kind: 'login-ended' } }, noConnection],
    [
      { ok: false, failure: { kind: 'refused', status: 404, sentence } },
      'Not loaded. This step does not exist.',
    ],
  ];
  render(details(step('Bash', { command: 'ls' }, { result: 'le', isResultCut: true })));
  for (const [failure, notice] of failures) {
    readStep.mockResolvedValueOnce(failure);
    await press(button(0));
    expect(button(0).textContent).toBe('Show all');
    expect(screen.getByRole('alert').textContent).toBe(notice);
  }
  readStep.mockResolvedValueOnce(whole({ command: 'ls' }, 'leeks'));
  await press(button(0));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(parts()).toEqual(['Command', '[ls]', 'Result', '[leeks]']);
  expect(readStep).toHaveBeenCalledTimes(4);
});

test('a failed read is told under the text that was asked for alone', async () => {
  readStep.mockResolvedValue({ ok: false, failure: { kind: 'no-connection' } });
  const cut = { inputText: '{"command":"l', isInputCut: true, result: 'le', isResultCut: true };
  render(details(step('Bash', {}, cut)));
  await press(button(1));
  expect(parts()).toEqual(['Input', '[{"command":"l]', 'Result', '[le]', expect.any(String)]);
});

test('an answer that is not of this step is not shown', async () => {
  const cut = step('Bash', { command: 'ls' }, { result: 'le', isResultCut: true });
  render(details(cut));
  const { value } = whole({}, 'leeks') as { value: WholeToolCall };
  const wrongFields = [
    { id: '5' },
    { result: 7 },
    { result: undefined },
    { result: null },
    { input: undefined },
    { status: undefined },
  ];
  for (const wrong of wrongFields) {
    readStep.mockResolvedValueOnce({ ok: true, value: { ...value, ...wrong } as WholeToolCall });
    await press(button(0));
    expect(parts().slice(-2)).toEqual(['[le]', 'Not loaded. Press Show all to try again.']);
  }
});

test('Show all of the input reads once when the step ends meanwhile', async () => {
  readStep.mockResolvedValue(whole({ command: 'ls' }, 'leeks'));
  const cut = { inputText: '{"command":"l', isInputCut: true };
  render(details(step('Bash', {}, { ...cut, status: 'running', result: null })));
  await press(button(0));
  expect(parts()).toEqual(['Command', '[ls]', 'Result', 'No result yet.']);
  expect(readStep).toHaveBeenCalledTimes(1);
});

test('Show all of the result reads again when the read under way is of the step before', async () => {
  const answers: ((_: Answer<WholeToolCall>) => void)[] = [];
  readStep.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  const cut = { inputText: '{"command":"l', isInputCut: true };
  const runs = step('Bash', {}, { ...cut, status: 'running', result: null });
  const { rerender } = render(details(runs));
  await press(button(0));
  rerender(details({ ...runs, status: 'done', result: 'le', isResultCut: true }));
  await press(button(1));
  await act(async () => answers[0]?.(whole({ command: 'ls' }, null, 'running')));
  expect(button(1).textContent).toBe('Loading');
  // The input of the first answer stays when the second read fails.
  await act(async () => answers[1]?.({ ok: false, failure: { kind: 'no-connection' } }));
  expect(parts()).toEqual(['Command', '[ls]', 'Result', '[le]', expect.any(String)]);
  await press(button(1));
  await act(async () => answers[2]?.(whole({ command: 'ls' }, 'leeks')));
  expect(parts()).toEqual(['Command', '[ls]', 'Result', '[leeks]']);
});

test('Show all of the input while the step runs, then of the result once it has ended', async () => {
  const cutInput = { inputText: '{"command":"l', isInputCut: true };
  const runs = step('Bash', {}, { ...cutInput, status: 'running', result: null });
  readStep.mockResolvedValueOnce(whole({ command: 'ls notes' }, null, 'running'));
  const { rerender } = render(details(runs));
  await press(button(0));
  const input = ['Command', '[ls notes]', 'Result'];
  expect(parts()).toEqual([...input, 'No result yet.']);

  rerender(details({ ...runs, status: 'done', result: 'le', isResultCut: true }));
  // What the owner opened stays open.
  expect(parts()).toEqual([...input, '[le]']);
  let answer = (_: Answer<WholeToolCall>) => {};
  readStep.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await press(button(1));
  // The input that is there already stays meanwhile.
  expect(parts()).toEqual([...input, '[le]']);
  await act(async () => answer(whole({ command: 'ls notes' }, 'leeks')));
  expect(parts()).toEqual([...input, '[leeks]']);
  expect(readStep).toHaveBeenCalledTimes(2);

  // Taken back, it is another step than the one read.
  rerender(details({ ...runs, status: 'taken_back', result: 'le', isResultCut: true }));
  expect(parts().slice(1)).toEqual([...input, '[le]']);
  expect(button(1).textContent).toBe('Show all');
});

const ON_ITS_WAY = 'The explanation is on its way.';
const CAN_BE_WRONG = 'Written by a small model. It can be wrong: what counts is the command below.';

/** The details of a step in a chat that explains steps, after the button they were opened with. */
function explained(shown: ToolCall, explanation?: StepExplanation) {
  const stepExplanations: Record<string, StepExplanation> = explanation ? { '4': explanation } : {};
  return (
    <>
      <button type="button" className="step-line">
        Hide
      </button>
      <StepDetails
        step={shown}
        isAlwaysAllowed={false}
        readStep={readStep}
        explanations={{ stepExplanations, askStepExplanation }}
      />
    </>
  );
}

test("a command's details hold its explanation", () => {
  const failed = step('Bash', { command: 'ls' }, { status: 'failed' });
  const text = 'Lists <b>files</b>.';
  const { rerender, container } = render(explained(failed, { text, state: undefined }));
  expect(parts().slice(1, 5)).toEqual([text, CAN_BE_WRONG, 'Command', '[ls]']);
  expect(parts()[0]).toMatch(/^Failed\. /);
  expect(container.querySelector('b')).toBeNull();

  rerender(explained(failed, { text: null, state: { kind: 'on-its-way' } }));
  expect(parts()[1]).toBe(ON_ITS_WAY);
  rerender(explained(failed, { text: null, state: { kind: 'none' } }));
  expect(parts()[1]).toBe('There is no explanation. Read the command itself.');

  const explanations = () => container.querySelectorAll('.explanation').length;
  rerender(explained(step('Bash', {}, { inputText: '{"command":"l', isInputCut: true })));
  expect(explanations()).toBe(1);
  // The server has no command to explain where the input was not stored.
  for (const other of [step('Bash', { notStored: 'too_large' }), step('Read', {})]) {
    rerender(explained(other, { text, state: undefined }));
    expect(explanations()).toBe(0);
  }
  // The details themselves ask for nothing.
  expect(askStepExplanation).not.toHaveBeenCalled();
});

test('Ask again asks and moves the focus', () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  onTestFinished(() => focus.mockRestore());
  render(explained(step('Bash', { command: 'ls' }), { text: null, state: { kind: 'no-answer' } }));
  fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
  expect(askStepExplanation.mock.calls).toEqual([['4']]);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hide' }));
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
});

test("the agent's own note stands under the command", () => {
  const note = '**Lists** the\nnotes';
  const { container, unmount } = render(
    details(step('Bash', { command: 'ls', description: note })),
  );
  const label = 'The agent’s own note';
  expect(parts()).toEqual(['Command', '[ls]', label, note, 'Result', '[Leeks, beans]']);
  expect(container.querySelector('.step-details-note')?.getAttribute('translate')).toBe('no');
  expect(container.querySelector('strong')).toBeNull();
  unmount();

  const noteOf = (description: string) => {
    const shown = partsOf(step('Bash', { command: 'ls', description }));
    return shown[shown.indexOf(label) + 1];
  };
  expect(noteOf('a\u202Eb')).toBe('a[U+202E]b');
  expect(noteOf('a'.repeat(1001))).toBe(`${'a'.repeat(1000)}…`);
  expect(noteOf('a'.repeat(1000))).toBe('a'.repeat(1000));
  // One of line breaks alone would push the result out of sight.
  const twelve = Array.from({ length: 12 }, (_, index) => `line ${index}`).join('\n');
  // Between whole lines the sign of the cut has a line of its own.
  expect(noteOf(`${twelve}\nline 12`)).toBe(`${twelve}\n…`);
  expect(noteOf(`a${'\u2028'.repeat(900)}b`)).toBe(`a${'\u2028'.repeat(11)}\n…`);
  expect(noteOf(`${twelve}\n`)).toBe(twelve);
  expect(partsOf(step('Bash', { command: 'ls', description: ' \n' }))).not.toContain(label);
  expect(partsOf(step('Agent', { prompt: 'Look', description: 'x' }))).not.toContain(label);
});

function under(parentToolCallId: string, id: string, name: string, changes = {}): ToolCall {
  return step(name, {}, { id, parentToolCallId, result: null, ...changes });
}

const NO_EXPLANATION: StepExplanation = { text: null, state: { kind: 'none' } };
let stepExplanations: Record<string, StepExplanation> = {};

function replyWith(toolCalls: ToolCall[], commands: Command[] = []) {
  const message: ShownMessage = {
    id: '2',
    key: '2',
    role: 'assistant',
    text: '',
    readLength: 0,
    status: 'running',
    error: null,
    files: [],
    toolCalls,
    commands,
  };
  const chat: ReplyChat = {
    messages: [message],
    phase: 'running',
    connectionLost: false,
    commandRead: 'none',
    retryCommandRead: () => {},
    explanations: {},
    askExplanation: () => {},
    decisions: {},
    commandNotices: {},
    decide: () => {},
    readStep,
  };
  const explanations = { stepExplanations, openStepExplanation, askStepExplanation };
  return <Reply message={message} chat={chat} explanations={explanations} onNewChat={() => {}} />;
}

/** The words of the lines and rows inside a part of the page. */
function linesIn(place: ParentNode) {
  return [...place.querySelectorAll('.step-line-words')].map(({ textContent }) => textContent);
}

/** Presses the line or row with these words, and gives what stands under it after that. */
function openLine(words: string) {
  const all = [...document.querySelectorAll<HTMLElement>('.step-line')];
  const line = all.find((one) => one.firstElementChild?.textContent === words);
  if (!line) throw new Error(`No line says ${words}`);
  fireEvent.click(line);
  return line.nextElementSibling as HTMLElement;
}

const subagent = step('Agent', { prompt: 'Look it up.' });

test('a subagent shows its steps', () => {
  const steps = [
    subagent,
    under('4', '5', 'Read'),
    under('4', '6', 'Read'),
    under('4', '7', 'Agent'),
    under('7', '8', 'Bash', { inputText: '{"command":"wc"}' }),
  ];
  render(replyWith(steps));
  expect(linesIn(document)).toEqual(['A subagent did a task']);

  const own = openLine('A subagent did a task');
  const labels = [...own.querySelectorAll('.step-details-label')].map((label) => label.textContent);
  expect(labels).toEqual(['Task', 'Its steps', 'Result']);
  expect(linesIn(own)).toEqual(['Read 2\u00A0files', 'A subagent did a task']);
  expect(linesIn(openLine('Read 2\u00A0files'))).toEqual(['Read', 'Read']);
  expect(openStepExplanation).not.toHaveBeenCalled();

  const nested = [...own.querySelectorAll<HTMLElement>('.step-line')].at(-1) as HTMLElement;
  fireEvent.click(nested);
  const deeper = nested.nextElementSibling as HTMLElement;
  expect(linesIn(deeper)).toEqual(['Ran a command']);
  expect(deeper.parentElement?.closest('.step-details-steps')).not.toBeNull();
  const command = openLine('Ran a command');
  expect(command.textContent).toContain(ON_ITS_WAY);
  expect(openStepExplanation.mock.calls).toEqual([['8']]);
});

test('steps under a subagent follow the rules of a run', () => {
  const kinds = ['Read', 'Bash', 'Grep', 'WebSearch'].map((name, index) =>
    under('4', `${index + 5}`, name),
  );
  const { rerender } = render(replyWith([subagent, ...kinds.slice(0, 2)]));
  const own = openLine('A subagent did a task');
  openLine('Read a file');
  // An opened line ends its run, so what comes later joins nothing on screen.
  rerender(replyWith([subagent, ...kinds, under('4', '9', 'Edit'), under('4', '10', 'Read')]));
  expect(linesIn(own)).toEqual(['Read a file', 'Ran a command', '4\u00A0steps']);
  // Each row of a whole run says its kind.
  expect(linesIn(openLine('4\u00A0steps'))).toEqual([
    'Searched files',
    'Searched the web',
    'Changed a file',
    'Read a file',
  ]);
});

/** A command that was denied, asked for by a step. */
function asked(askedByToolCallId: string): Command {
  return {
    id: '1',
    replyId: '2',
    askedByToolCallId,
    command: 'rm old.txt',
    timeout: null,
    status: 'denied',
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    warning: null,
    cannotRunMessage: null,
    canAlwaysAllow: true,
    isAlwaysAllowed: false,
    explanation: null,
    usedByToolCallId: null,
    createdAt: '2026-01-05T09:30:00.000Z',
    decidedAt: null,
  };
}

/** The box of a command measures itself, which jsdom cannot. */
function stubResizeObserver() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

test('a step that asked is not under its subagent', () => {
  const steps = [{ ...subagent, status: 'running' }, under('4', '5', 'Bash')];
  const asking = under('4', '6', 'Bash', { status: 'failed' });
  stubResizeObserver();
  const { rerender } = render(replyWith([...steps, asking], [asked('6')]));
  // What is counted is what is there.
  const own = openLine('A subagent is working, 1\u00A0step so far');
  expect(linesIn(own)).toEqual(['Ran a command']);
  rerender(replyWith([steps[0] as ToolCall, asking], [asked('6')]));
  expect(own.textContent).not.toContain('Its steps');
  // One that is always allowed never waited, so its step is like any other.
  rerender(replyWith([...steps, asking], [{ ...asked('6'), status: 'always_allowed' }]));
  expect(linesIn(own)).toEqual(['2\u00A0commands: 1\u00A0done, 1\u00A0failed']);
});

test('a focus inside what closes goes to the line it was opened with', () => {
  render(replyWith([subagent, under('4', '5', 'Read'), under('4', '6', 'Read')]));
  const own = openLine('A subagent did a task');
  const line = own.previousElementSibling as HTMLElement;
  const rows = openLine('Read 2\u00A0files');
  rows.querySelector<HTMLElement>('.step-line')?.focus();
  fireEvent.click(line);
  expect(own.isConnected).toBe(false);
  expect(document.activeElement).toBe(line);
});

test('a focus deep in a row goes to the line of the row when that closes', () => {
  render(replyWith([subagent, { ...subagent, id: '5' }, under('5', '6', 'Read')]));
  const rows = openLine('Subagents did 2\u00A0tasks');
  const [, second] = rows.querySelectorAll<HTMLElement>('.step-line');
  fireEvent.click(second as HTMLElement);
  second?.nextElementSibling?.querySelector<HTMLElement>('.step-line')?.focus();
  const line = rows.previousElementSibling as HTMLElement;
  fireEvent.click(line);
  expect(document.activeElement).toBe(line);
});

test('the focus stays among the steps of a subagent when a line or a row goes', () => {
  stubResizeObserver();
  const steps = [
    subagent,
    under('4', '5', 'Read'),
    under('4', '6', 'Grep'),
    ...['7', '8', '9'].map((id) => under('4', id, 'Bash')),
  ];
  const { rerender, unmount } = render(replyWith(steps));
  const own = openLine('A subagent did a task');
  own.querySelectorAll<HTMLElement>('.step-line')[1]?.focus();
  rerender(replyWith([...steps, under('4', '10', 'Edit')]));
  expect(document.activeElement).toBe(own.querySelector('.step-line'));
  expect(linesIn(own)).toEqual(['6\u00A0steps']);
  unmount();

  const again = render(replyWith(steps));
  openLine('A subagent did a task');
  const rows = openLine('Ran 3\u00A0commands');
  rows.querySelectorAll<HTMLElement>('.step-line')[1]?.focus();
  again.rerender(replyWith(steps, [asked('8')]));
  expect(linesIn(rows)).toHaveLength(2);
  expect(document.activeElement).toBe(rows.previousElementSibling);
});

test('a step that becomes a card never leaves the focus on the page', () => {
  stubResizeObserver();
  const list = () => document.querySelector('.message-list');
  const inList = (steps: ToolCall[], commands?: Command[]) => (
    <div className="message-list" tabIndex={-1}>
      {replyWith(steps, commands)}
    </div>
  );
  const askAgain = () => screen.getByRole('button', { name: 'Ask again' });
  stepExplanations = { '5': NO_EXPLANATION, '6': NO_EXPLANATION };
  onTestFinished(() => {
    stepExplanations = {};
  });
  const bash = (id: string) => step('Bash', { command: 'ls' }, { id });

  // The line alone, and the place inside its details.
  for (const focusOn of [() => openLine('Ran a command').previousElementSibling, askAgain]) {
    const { rerender, unmount } = render(inList([bash('5')]));
    if (focusOn === askAgain) openLine('Ran a command');
    (focusOn() as HTMLElement).focus();
    rerender(inList([bash('5')], [asked('5')]));
    expect(document.activeElement).toBe(list());
    unmount();
  }

  // One row of three under a subagent, from inside its details.
  const under4 = (id: string) => ({ ...bash(id), parentToolCallId: '4' });
  const rows = [subagent, ...['5', '6', '7'].map(under4)];
  const several = render(inList(rows));
  openLine('A subagent did a task');
  const shownRows = openLine('Ran 3\u00A0commands');
  fireEvent.click(shownRows.querySelectorAll<HTMLElement>('.step-line')[1] as HTMLElement);
  askAgain().focus();
  several.rerender(inList(rows, [asked('6')]));
  expect(document.activeElement).toBe(shownRows.previousElementSibling);
  several.unmount();

  // The first of two lines there.
  const read = { ...under4('6'), name: 'Read' };
  const first = render(inList([subagent, under4('5'), read]));
  openLine('A subagent did a task');
  openLine('Ran a command');
  askAgain().focus();
  first.rerender(inList([subagent, under4('5'), read], [asked('5')]));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Read a file' }));
  first.unmount();

  // The only step under a subagent: the subagent's own line is what is left.
  const only = render(inList([subagent, under4('5')]));
  const own = openLine('A subagent did a task');
  openLine('Ran a command');
  askAgain().focus();
  only.rerender(inList([subagent, under4('5')], [asked('5')]));
  expect(document.activeElement).toBe(own.previousElementSibling);
});
