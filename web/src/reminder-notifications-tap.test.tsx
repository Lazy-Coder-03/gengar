import { act, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { listenForTaps, useTapOnNotification } from './reminder-notifications-tap.ts';

const onTap = vi.fn();
let worker: EventTarget;

beforeEach(() => {
  onTap.mockReset();
  worker = new EventTarget();
  // jsdom has none.
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
});

afterEach(() => void Reflect.deleteProperty(navigator, 'serviceWorker'));

function tap(address: unknown, type = 'open-reminders') {
  worker.dispatchEvent(new MessageEvent('message', { data: { type, address } }));
}

function Page() {
  useTapOnNotification(onTap);
  return null;
}

async function drawPage() {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(
      <StrictMode>
        <Page />
      </StrictMode>,
    );
  });
  return view;
}

test('the last tap before the first drawing is handed over once', async () => {
  listenForTaps();
  tap('/reminders/3');
  tap('/reminders/7');
  tap(7);
  tap('/reminders/9', 'another message');
  const first = await drawPage();
  expect(onTap.mock.calls).toEqual([['/reminders/7']]);

  tap('/reminders/3');
  expect(onTap.mock.calls.slice(1)).toEqual([['/reminders/3']]);
  first?.unmount();
  // Another drawing has nothing left to take.
  (await drawPage())?.unmount();
  expect(onTap).toHaveBeenCalledTimes(2);
  // Without a page a tap waits again.
  onTap.mockReset();
  tap('/reminders/5');
  expect(onTap).not.toHaveBeenCalled();
  await drawPage();
  expect(onTap.mock.calls).toEqual([['/reminders/5']]);
});

test('a browser without workers has no taps', async () => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  listenForTaps();
  await drawPage();
  expect(onTap).not.toHaveBeenCalled();
});
