import { fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, useState } from 'react';
import { expect, test } from 'vitest';
import { StepLine } from './step-line.tsx';
import type { StepLine as Line } from './step-lines.ts';
import type { ToolCall } from './types.ts';

function step(id: string, name: string, status = 'done', input: object = {}): ToolCall {
  return {
    id,
    parentToolCallId: null,
    name,
    status,
    textPosition: 0,
    inputText: JSON.stringify(input),
    isInputCut: false,
    result: null,
    isResultCut: false,
  };
}

/** A line that opens and closes, as in a reply. */
function OpenedByItsButtons(props: Partial<ComponentProps<typeof StepLine>> & { line: Line }) {
  const [isOpen, setIsOpen] = useState(false);
  const [openRowIds, setOpenRowIds] = useState<ReadonlySet<string>>(new Set());
  return (
    <StepLine
      stepsUnder={new Map()}
      alwaysAllowedStepIds={new Set()}
      allowedStepIds={new Set()}
      readStep={async () => ({ ok: false, failure: { kind: 'no-connection' } })}
      {...props}
      isOpen={isOpen}
      openRowIds={openRowIds}
      onPress={() => setIsOpen(!isOpen)}
      onPressRow={({ id }) => setOpenRowIds(new Set([id]))}
    />
  );
}

function renderLine(steps: ToolCall[], as: Line['as'] = 'kind', stepsUnder = new Map()) {
  const line = { key: 'line-4', as, steps };
  return render(<OpenedByItsButtons line={line} stepsUnder={stepsUnder} />).container;
}

/** What a line of these steps says, without its Show. */
function wordsOf(...args: Parameters<typeof renderLine>) {
  return renderLine(...args).querySelector('.step-line-words')?.textContent;
}

function details() {
  return [...document.querySelectorAll('.step-details')];
}

test('a line says what was done', () => {
  const read = step('4', 'Read');
  expect(wordsOf([read])).toBe('Read a file');
  expect(wordsOf([read, step('5', 'Read', 'failed')])).toBe(
    '2\u00A0reads: 1\u00A0done, 1\u00A0failed',
  );
  expect(wordsOf([read, step('5', 'Bash')], 'run')).toBe('2\u00A0steps');
  expect(wordsOf([step('4', 'Bash')], 'allowed')).toBe('Ran the command you allowed');
});

test('a working subagent counts its steps', () => {
  const subagent = [step('4', 'Agent', 'running')];
  const stepsUnder = new Map([
    ['4', [step('5', 'Read'), step('6', 'Read'), step('7', 'Read')]],
    ['8', [step('9', 'Read')]],
  ]);
  expect(wordsOf(subagent, 'kind', stepsUnder)).toBe('A subagent is working, 3\u00A0steps so far');
  expect(wordsOf(subagent)).toBe('A subagent is working');
});

test('subagents side by side say how many steps under them failed, and so does each row', () => {
  const subagents = [
    step('4', 'Agent', 'done', { description: 'Look' }),
    step('5', 'Agent', 'done', { description: 'Compare' }),
    step('6', 'Agent', 'done', { description: 'Write' }),
  ];
  const stepsUnder = new Map([
    ['4', [step('7', 'Read', 'failed')]],
    ['5', [step('8', 'Read'), step('9', 'Read', 'interrupted')]],
    ['6', [step('10', 'Read', 'failed'), step('11', 'Bash', 'failed')]],
  ]);
  const container = renderLine(subagents, 'kind', stepsUnder);
  const [line] = screen.getAllByRole('button');
  expect(line?.textContent).toBe('Subagents did 3\u00A0tasks, 3\u00A0steps failedShow');
  fireEvent.click(line as HTMLElement);
  const rows = [...container.querySelectorAll('.step-line-rows .step-line-words')];
  const parts = rows.map((row) => [...row.children].map((part) => part.textContent));
  expect(parts).toEqual([
    ['Look', '1\u00A0step failed'],
    ['Compare'],
    ['Write', '2\u00A0steps failed'],
  ]);

  const running = [step('4', 'Agent', 'running'), step('5', 'Agent', 'running')];
  expect(wordsOf(running, 'kind', stepsUnder)).toBe('2\u00A0subagents are working');
});

test('the name of a tool stands apart from the words of the page, as text only', () => {
  const name = '<b>**Your** key</b>';
  const container = renderLine([step('4', name)]);
  expect(container.querySelector('.step-line-words')?.textContent).toBe(`Used ${name}`);
  const tool = container.querySelector('.step-line-tool');
  expect(tool?.textContent).toBe(name);
  expect(tool?.getAttribute('translate')).toBe('no');
  expect(tool?.children).toHaveLength(0);
  expect(renderLine([step('4', 'Read')]).querySelector('.step-line-tool')).toBeNull();
});

test('a line of a status or a tool the page does not know is drawn all the same', () => {
  expect(wordsOf([step('4', 'Read', 'constructor')])).toBe('Read');
  expect(wordsOf([step('4', '__proto__', 'lost')])).toBe('__proto__');
});

test('a line of one step opens its details', () => {
  renderLine([step('4', 'Read', 'done', { file_path: 'notes/leeks.md' })]);
  // Show is no part of the name, since the state says it.
  const line = screen.getByRole('button', { name: 'Read a file' });
  expect(line.textContent).toBe('Read a fileShow');
  expect(line.getAttribute('aria-expanded')).toBe('false');
  expect(details()).toEqual([]);

  fireEvent.click(line);
  expect(line.textContent).toBe('Read a fileHide');
  expect(line.getAttribute('aria-expanded')).toBe('true');
  expect(details()).toHaveLength(1);
  expect(details()[0]?.textContent).toBe('Filenotes/leeks.md');

  fireEvent.click(line);
  expect(line.textContent).toBe('Read a fileShow');
  expect(details()).toEqual([]);
});

test('a line of several opens its rows', () => {
  const steps = [
    step('4', 'Bash', 'done', { command: 'ls <b>notes</b>' }),
    step('5', 'Bash', 'failed', { command: 'wc notes' }),
    step('6', 'Bash', 'interrupted'),
  ];
  renderLine(steps);
  fireEvent.click(screen.getByRole('button'));
  expect(details()).toEqual([]);
  const [line, first, second, third] = screen.getAllByRole('button');
  const parts = (row: HTMLElement | undefined) => {
    const words = row?.querySelector('.step-line-words');
    return [...(words?.childNodes ?? [])].map((part) => part.textContent);
  };
  expect(line?.getAttribute('aria-expanded')).toBe('true');
  expect(parts(first)).toEqual(['ls <b>notes</b>']);
  expect(parts(second)).toEqual(['wc notes', 'Failed']);
  // A noun is the page's own word.
  expect(parts(third)).toEqual(['Command', 'Cut off']);
  const subject = first?.querySelector('.step-line-subject');
  expect(subject?.textContent).toBe('ls <b>notes</b>');
  expect(subject?.getAttribute('translate')).toBe('no');
  expect(subject?.getAttribute('dir')).toBe('ltr');
  expect(second?.querySelector('.step-line-subject')?.textContent).toBe('wc notes');
  expect(third?.querySelector('.step-line-subject')).toBeNull();

  fireEvent.click(second as HTMLElement);
  expect(second?.getAttribute('aria-expanded')).toBe('true');
  expect(first?.getAttribute('aria-expanded')).toBe('false');
  expect(details()).toHaveLength(1);
  expect(second?.nextElementSibling).toBe(details()[0]);
  expect(details()[0]?.textContent).toContain('wc notes');
});

test('a row of a whole run says its kind too', () => {
  const plan = { file_path: 'notes/plan.md' };
  const steps = [
    step('4', 'Read', 'done', plan),
    step('5', 'Edit', 'done', plan),
    step('6', 'Read', 'failed', plan),
    step('7', 'Grep', 'done', { pattern: 'leeks' }),
    step('8', 'WebSearch', 'done', { query: 'leeks' }),
    step('9', 'Agent', 'running', { description: 'Look' }),
    // Nothing is known of these but the kind.
    step('10', 'Bash', 'interrupted'),
    step('11', 'mcp__mail__send'),
  ];
  renderLine(steps, 'run', new Map([['9', [step('10', 'Read'), step('11', 'Read')]]]));
  fireEvent.click(screen.getByRole('button'));
  const rows = [...document.querySelectorAll('.step-line-rows .step-line-words')];
  const parts = rows.map((row) => [...row.children].map((part) => part.textContent));
  expect(parts).toEqual([
    ['Read a file', 'notes/plan.md'],
    ['Changed a file', 'notes/plan.md'],
    ['A read failed', 'notes/plan.md'],
    ['Searched files', '“leeks”'],
    ['Searched the web', '“leeks”'],
    ['A subagent is working, 2\u00A0steps so far', 'Look'],
    ['A command was cut off'],
    ['Used mail: send'],
  ]);
  expect(rows[0]?.querySelector('.step-line-subject')?.textContent).toBe('notes/plan.md');
  expect(rows[7]?.querySelector('.step-line-tool')?.textContent).toBe('mail: send');
});

test('the focus stays on the line', () => {
  renderLine([step('4', 'Read'), step('5', 'Read')]);
  const line = screen.getByRole('button');
  line.focus();
  fireEvent.click(line);
  expect(document.activeElement).toBe(line);
  const row = screen.getAllByRole('button')[1] as HTMLElement;
  row.focus();
  fireEvent.click(row);
  expect(document.activeElement).toBe(row);
  line.focus();
  fireEvent.click(line);
  expect(document.activeElement).toBe(line);
});

test('a focused row that goes gives its focus to its own line', () => {
  const line = (id: string) => ({
    key: id,
    as: 'kind' as const,
    steps: [step(id, 'Read'), step(`${id}0`, 'Read')],
  });
  render(
    <div className="reply-steps">
      <OpenedByItsButtons line={line('4')} />
      <OpenedByItsButtons line={line('5')} />
    </div>,
  );
  const second = screen.getAllByRole('button')[1] as HTMLElement;
  fireEvent.click(second);
  screen.getAllByRole('button')[2]?.focus();
  fireEvent.click(second);
  expect(document.activeElement).toBe(second);
});

test('lines and rows are not announced', () => {
  const container = renderLine([step('4', 'Read'), step('5', 'Read')]);
  fireEvent.click(screen.getByRole('button'));
  expect(container.querySelector('[role], [aria-live]')).toBeNull();
});
