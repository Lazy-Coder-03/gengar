import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AllLoopsLimit } from './all-loops-limit.tsx';
import { createLoopsApiFake } from './loops-api-fake.ts';
import type { LoopsList } from './loops-types.ts';

const line = (limit: string) =>
  `$3.10 of ${limit} used this month. The next month starts on Mon 1 Feb 2027.`;
const first: LoopsList['all'] = { usedUsd: 3.1, limitUsd: 50, line: line('$50.00') };
const HINT = 'What loops use is not there for chats.';

let api: ReturnType<typeof createLoopsApiFake>;

beforeEach(() => {
  vi.useFakeTimers();
  api = createLoopsApiFake();
  api.setLimitForAll.mockResolvedValue({ ok: true, value: undefined });
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

async function pass(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

/** Reads the limit anew as the page does. */
function Page({ creditUsd, next }: { creditUsd?: number; next: LoopsList['all'] }) {
  const [all, setAll] = useState(first);
  return (
    <AllLoopsLimit
      all={all}
      creditUsd={creditUsd}
      api={api}
      readAgain={async () => setAll(next)}
      onLoginEnded={() => {}}
      noteForm={() => {}}
      say={() => {}}
      takeBack={() => {}}
    />
  );
}

async function show(creditUsd: number | undefined = 100) {
  const next = { usedUsd: 3.1, limitUsd: 30, line: line('$30.00') };
  render(
    <StrictMode>
      <Page creditUsd={creditUsd} next={next} />
    </StrictMode>,
  );
  await pass(400);
}

async function press(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
  await pass(400);
}

const field = () => screen.getByLabelText<HTMLInputElement>('Dollars a month for all loops');

test('shows the line of the server and Change under its heading', async () => {
  await show();

  expect(screen.getByRole('heading', { level: 2, name: 'Limit for all loops' })).toBeTruthy();
  expect(screen.getByText(line('$50.00'))).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy();
  expect(screen.queryByRole('spinbutton')).toBeNull();
});

test('the field takes whole dollars from 1 up to the credit', async () => {
  await show(80);
  await press('Change');

  expect(screen.getByRole('form', { name: 'Limit for all loops' })).toBeTruthy();
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe('50');
  expect(field().type).toBe('number');
  expect(field().required).toBe(true);
  expect([field().min, field().max, field().step]).toEqual(['1', '80', '1']);
  expect(field().inputMode).toBe('numeric');
  expect(document.getElementById(field().getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    HINT,
  );
});

test('without a known credit the server alone says what is too much', async () => {
  render(<Page next={first} />);
  await pass(400);
  await press('Change');

  expect(field().max).toBe('');
});

test.each(['0', '101', '2.5', ''])('the browser sends no amount of "%s"', async (usd) => {
  await show(100);
  await press('Change');
  fireEvent.change(field(), { target: { value: usd } });

  await press('Save');

  expect(api.setLimitForAll).not.toHaveBeenCalled();
});

test('the wheel over the field leaves the amount, and Escape still closes', async () => {
  await show();
  await press('Change');

  fireEvent.wheel(field(), { deltaY: 100 });

  const form = screen.getByRole('form');
  expect(document.activeElement).toBe(form);
  fireEvent.keyDown(form, { key: 'Escape' });
  expect(screen.queryByRole('form')).toBeNull();
});

test('the wheel over a field without the focus leaves the focus where it is', async () => {
  await show();
  await press('Change');
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  cancel.focus();

  fireEvent.wheel(field(), { deltaY: 100 });

  expect(document.activeElement).toBe(cancel);
});

test('after Save the new line shows', async () => {
  await show();
  await press('Change');
  fireEvent.change(field(), { target: { value: '30' } });

  await press('Save');

  expect(api.setLimitForAll).toHaveBeenCalledWith(30);
  expect(screen.queryByRole('spinbutton')).toBeNull();
  expect(screen.getByText(line('$30.00'))).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change' }));
});

test('a refusal of the server stands as it is and the amount stays', async () => {
  const sentence =
    'The limit for all loops is in whole dollars, from $1.00 up to the credit, $9.00.';
  api.setLimitForAll.mockResolvedValue({
    ok: false,
    failure: { kind: 'refused', status: 400, sentence, body: { error: sentence } },
  });
  await show();
  await press('Change');
  fireEvent.change(field(), { target: { value: '30' } });

  await press('Save');

  expect(screen.getByRole('alert').textContent).toBe(sentence);
  expect(field().value).toBe('30');
});

test('a limit read anew while the setting is open leaves the field as it was', async () => {
  api.setLimitForAll.mockResolvedValue({
    ok: false,
    failure: { kind: 'refused', status: 503, sentence: '', body: undefined },
  });
  await show();
  await press('Change');

  await press('Save');

  expect(screen.getByText(line('$30.00'))).toBeTruthy();
  expect(field().value).toBe('50');
});

test.each([
  ['closes with Saved. where the read brings the amount that was sent', '30', false],
  ['stays open where the read brings another amount', '40', true],
])('a save whose answer is lost %s', async (_, sent, staysOpen) => {
  api.setLimitForAll.mockResolvedValue({
    ok: false,
    failure: { kind: 'refused', status: 502, sentence: '', body: undefined },
  });
  await show();
  await press('Change');
  fireEvent.change(field(), { target: { value: sent } });
  await press('Save');
  await pass(0);
  expect(screen.queryByRole('spinbutton') !== null).toBe(staysOpen);
});

test('a lost save of the amount on show stays open until a read brings it again', async () => {
  api.setLimitForAll.mockResolvedValue({ ok: false, failure: { kind: 'no-connection' } });
  // A read that fails keeps what was read before.
  const view = render(
    <StrictMode>
      <Page creditUsd={100} next={first} />
    </StrictMode>,
  );
  await pass(400);
  await press('Change');
  await press('Save');
  await pass(0);
  // The page is drawn again, with nothing read.
  view.rerender(
    <StrictMode>
      <Page creditUsd={90} next={first} />
    </StrictMode>,
  );
  await pass(0);
  expect(screen.getByRole('alert').textContent).toBe(
    'Whether it was saved is not known. Press Save again.',
  );
  expect(screen.getByRole('spinbutton')).toBeTruthy();
});
