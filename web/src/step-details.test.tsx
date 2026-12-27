import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { StepDetails } from './step-details.tsx';
import type { Answer, ToolCall, WholeToolCall } from './types.ts';

const readStep = vi.fn<(id: string) => Promise<Answer<WholeToolCall>>>();

beforeEach(() => {
  readStep.mockReset();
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
  const selector = '.step-details-label, .step-details-sentence, .text-block-text, [role="alert"]';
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
