import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { StepLine } from './step-line.tsx';
import type { StepLine as Line } from './step-lines.ts';
import type { ToolCall } from './types.ts';

function step(id: string, name: string, status = 'done'): ToolCall {
  return {
    id,
    parentToolCallId: null,
    name,
    status,
    textPosition: 0,
    inputText: '{}',
    isInputCut: false,
    result: null,
    isResultCut: false,
  };
}

function renderLine(steps: ToolCall[], as: Line['as'] = 'kind', stepsUnder = new Map()) {
  const line = { key: 'line-4', as, steps };
  const { container } = render(<StepLine line={line} stepsUnder={stepsUnder} />);
  return container;
}

test('a line says what was done', () => {
  const read = step('4', 'Read');
  expect(renderLine([read]).textContent).toBe('Read a file');
  expect(renderLine([read, step('5', 'Read', 'failed')]).textContent).toBe(
    '2\u00A0reads: 1\u00A0done, 1\u00A0failed',
  );
  expect(renderLine([read, step('5', 'Bash')], 'run').textContent).toBe('2\u00A0steps');
  expect(renderLine([step('4', 'Bash')], 'allowed').textContent).toBe(
    'Ran the command you allowed',
  );
});

test('a line of a subagent counts the steps directly under it', () => {
  const subagent = [step('4', 'Agent', 'running')];
  const stepsUnder = new Map([
    ['4', 3],
    ['5', 9],
  ]);
  expect(renderLine(subagent, 'kind', stepsUnder).textContent).toBe(
    'A subagent is working, 3\u00A0steps so far',
  );
  expect(renderLine(subagent).textContent).toBe('A subagent is working');
});

test('the name of a tool stands apart from the words of the page, as text only', () => {
  const name = '<b>**Your** key</b>';
  const container = renderLine([step('4', name)]);
  expect(container.textContent).toBe(`Used ${name}`);
  const tool = container.querySelector('.step-line-tool');
  expect(tool?.textContent).toBe(name);
  expect(tool?.getAttribute('translate')).toBe('no');
  expect(tool?.children).toHaveLength(0);
  expect(renderLine([step('4', 'Read')]).querySelector('.step-line-tool')).toBeNull();
});

test('a line is no button and is not announced', () => {
  const container = renderLine([step('4', 'Read')]);
  expect(container.querySelector('button, [tabindex], [role], [aria-live]')).toBeNull();
});

test('a line of a status or a tool the page does not know is drawn all the same', () => {
  expect(renderLine([step('4', 'Read', 'constructor')]).textContent).toBe('Read');
  expect(renderLine([step('4', '__proto__', 'lost')]).textContent).toBe('__proto__');
});
