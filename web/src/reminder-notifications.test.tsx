import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RemindersPlace } from './chat-address.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { createPushApiFake, PUBLIC_KEY, refusedDevice, saved } from './push-api-fake.ts';
import { beDevice, installPushBrowser, removePushBrowser } from './push-device-fake.ts';
import { usePush } from './push-device-state.ts';
import { createRemindersApiFake, electrician, remindersList } from './reminders-api-fake.ts';
import { RemindersPage } from './reminders-page.tsx';

const ON = 'This device gets notifications.';
const OFF = 'This device gets no notifications.';
const BLOCKED =
  "Notifications from Gengar are blocked here: allow them in the browser's settings for this site, or in the phone's settings for the app, then come back.";
const NO_DEVICE = 'No device gets notifications. Reminders show only here.';
const OFF_HERE = 'Notifications were turned off on this device.';
const STOPPED = refusedDevice('Not turned on: this device was turned off.');
const NOT_SAVED = 'Not saved. Try again.';
const NOT_SAVED_LOGIN = 'Not saved. Your login has ended.';
const NOT_REACHED =
  'This browser did not reach its push service. Try again, or use another browser.';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)';

let api: ReturnType<typeof createPushApiFake>;
let list: ReturnType<typeof remindersList>['value'] | undefined; // none until the first read
const say = vi.fn();
const takeBack = vi.fn();
const onLoginEnded = vi.fn();
const remindersApi = createRemindersApiFake();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  api = createPushApiFake();
  list = remindersList([electrician]).value;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  removePushBrowser();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function App({ place }: { place: RemindersPlace | undefined }) {
  const push = usePush(api, place, onLoginEnded);
  if (!place) return <button type="button">Elsewhere</button>;
  return (
    <RemindersPage
      isInSight={true}
      isSwitched={false}
      onOpenView={() => {}}
      place={place}
      list={list}
      listedAt={place}
      api={remindersApi}
      push={push}
      isReloading={false}
      onRetry={() => {}}
      readAgain={async () => {}}
      readAfterChange={async () => {}}
      say={say}
      takeBack={takeBack}
      noteForm={() => {}}
      noteSetting={() => {}}
      hasLoginEnded={false}
      formStep={{ add: () => {}, leave: () => {} }}
    />
  );
}

/** What has changed is drawn first, since the pause of the page runs from there. */
async function passPause() {
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(400));
}

/** At the page, once it takes presses. */
async function open({ isAtChat = false } = {}) {
  const app = (place: RemindersPlace | undefined) => (
    <StrictMode>
      <App place={place} />
    </StrictMode>
  );
  const view = render(app(isAtChat ? undefined : {}));
  await passPause();
  return async function goTo(place: RemindersPlace | undefined) {
    view.rerender(app(place));
    await passPause();
  };
}

/** In the part itself, since the line over the list has one of the same name. */
function button(name: string) {
  const [inLine, inPart] = screen.getAllByRole('button', { name });
  return (inPart ?? inLine) as HTMLElement;
}

/** In the line over the list. */
function lineButton(name: string) {
  const line = document.querySelector<HTMLElement>('.reminders-page-line');
  return within(line as HTMLElement).getByRole('button', { name });
}

async function press(control: HTMLElement) {
  control.focus();
  fireEvent.click(control);
  await passPause();
}

function checkbox() {
  return screen.getByRole<HTMLInputElement>('checkbox', {
    name: 'Hide the words in notifications',
  });
}

/** A device that was turned on at an earlier visit, and this many in all. */
function deviceIsOn(devicesOn = 1) {
  api = createPushApiFake(devicesOn);
  const browser = installPushBrowser({ permission: 'granted' });
  browser.subscribe(PUBLIC_KEY);
  return browser;
}

/** The server with what it says from now on. */
function serverSays(changes: { devicesOn?: number; hideWords?: boolean }) {
  const value = {
    publicKey: PUBLIC_KEY,
    hideWords: false,
    devicesOn: 1,
    quietHours: null,
    ...changes,
  };
  api.readPush.mockResolvedValue({ ok: true, value });
}

/** Until the test gives the answer. */
function hold(route: 'turnOffDevice' | 'turnOffOthers' | 'setHideWords') {
  const { promise, resolve } = Promise.withResolvers<typeof saved | typeof noConnection>();
  api[route].mockReturnValueOnce(promise);
  return async (answer: Awaited<typeof promise>) => {
    resolve(answer);
    await passPause();
  };
}

async function look() {
  act(() => void window.dispatchEvent(new Event('focus')));
  await passPause();
}

test.each<[string, () => void, string, string | undefined]>([
  ['on', () => deviceIsOn(), ON, 'Turn off'],
  ['off', () => installPushBrowser(), OFF, 'Turn on notifications'],
  ['blocked', () => installPushBrowser({ permission: 'denied' }), BLOCKED, undefined],
  ['not supported', () => {}, 'This browser cannot get notifications.', undefined],
  [
    'an iPhone outside the home screen',
    () => beDevice(IPHONE),
    'On an iPhone or iPad, notifications work only when Gengar is opened from the home screen.',
    undefined,
  ],
])('each of the five states: %s', async (_name, arrange, sentence, act) => {
  // None but this one.
  api = createPushApiFake(0);
  arrange();
  await open();
  const heading = screen.getByRole('heading', { level: 2, name: 'Notifications' });
  expect(screen.getByText(sentence)).toBeDefined();
  const part = document.querySelector<HTMLElement>('.reminder-notifications') as HTMLElement;
  const names = within(part).queryAllByRole('button');
  // The quiet hours are for all devices too.
  expect(names.map((one) => one.textContent)).toEqual([...(act ? [act] : []), 'Set quiet hours']);
  // At the foot, and the choice is for all devices, whatever this one can.
  const row = screen.getByText('Call the electrician');
  expect(row.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(checkbox().checked).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each<[string, () => void, string]>([
  ['off', () => installPushBrowser(), OFF],
  ['blocked', () => installPushBrowser({ permission: 'denied' }), BLOCKED],
  ['not supported', () => {}, 'This browser cannot get notifications.'],
  ['an iPhone outside the home screen', () => beDevice(IPHONE), 'On an iPhone or iPad, '],
])('a lost phone is turned off from a browser that is not on: %s', async (_name, arrange, own) => {
  arrange();
  await open();
  expect(screen.getByText('Notifications are on for 1 other device.')).toBeDefined();
  api.turnOffAll.mockResolvedValueOnce(noConnection);
  await press(button('Turn off on the others'));
  expect(screen.getByRole('alert').textContent).toBe(NOT_SAVED);

  api.turnOffAll.mockImplementationOnce(async () => {
    serverSays({ devicesOn: 0 });
    return saved;
  });
  await press(button('Turn off on the others'));
  expect(api.turnOffOthers).not.toHaveBeenCalled();
  expect(screen.getByText(NO_DEVICE)).toBeDefined();
  expect(screen.queryByText(/^Notifications are on for/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Turn off on the others' })).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText(own, { exact: false })).toBeDefined();
  expect(say.mock.calls).toEqual([['No device gets notifications.']]);
});

test.each([
  [3, 'Turn off', 'Notifications are on for 2 other devices.'],
  [2, 'Turn off on the others', undefined],
  // The server had lost this one.
  [0, 'Turn off', NO_DEVICE],
])('the count is right also where no read follows: %i on, and %s', async (on, name, sentence) => {
  deviceIsOn(on);
  await open();
  api.readPush.mockResolvedValue(noConnection);
  await press(button(name));
  const count = screen.queryByText(/^Notifications are on for|^No device gets/);
  expect(count?.textContent).toBe(sentence);
});

test('a lost phone is off also where no read follows', async () => {
  installPushBrowser();
  await open();
  api.readPush.mockResolvedValue(noConnection);
  await press(button('Turn off on the others'));
  expect(screen.getByText(NO_DEVICE)).toBeDefined();
});

test('a device that is turned off at a look does not count itself as another', async () => {
  deviceIsOn(2);
  await open();
  api.turnOnDevice.mockResolvedValue(refusedDevice('Not turned on: this device was turned off.'));
  const before = await api.readPush();
  const { promise, resolve } = Promise.withResolvers<typeof before>();
  api.readPush.mockResolvedValueOnce(before).mockReturnValueOnce(promise);
  await look();
  expect(screen.queryByText('Notifications are on for 2 other devices.')).toBeNull();
  serverSays({ devicesOn: 1 });
  resolve(await api.readPush());
  await passPause();
  expect(screen.getByText('Notifications are on for 1 other device.')).toBeDefined();
});

test('nothing is asked before the press, and then it is on', async () => {
  api = createPushApiFake(0);
  const browser = installPushBrowser();
  await open();
  await look();
  expect(browser.Notification.requestPermission).not.toHaveBeenCalled();
  expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
  expect(screen.getByText(NO_DEVICE)).toBeDefined();

  const turnOn = button('Turn on notifications');
  serverSays({ devicesOn: 1 });
  // Within the press, since some browsers ask only there.
  turnOn.focus();
  fireEvent.click(turnOn);
  expect(browser.Notification.requestPermission).toHaveBeenCalledOnce();
  await passPause();
  expect(api.turnOnDevice).toHaveBeenCalled();
  expect(screen.getByText(ON)).toBeDefined();
  expect(screen.queryByText(NO_DEVICE)).toBeNull();
  expect(say.mock.calls).toEqual([[ON]]);
  expect(document.activeElement).toBe(button('Turn off'));
});

test('closed without an answer the device stays off, and nothing failed', async () => {
  const browser = installPushBrowser({ answer: 'default' });
  await open();
  await press(button('Turn on notifications'));
  expect(screen.getByText(OFF)).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.turnOnDevice).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button('Turn on notifications'));
  await press(button('Turn on notifications'));
  expect(browser.Notification.requestPermission).toHaveBeenCalledTimes(2);
});

test('refused by the owner it says so, and what scrolls takes the focus of the button', async () => {
  api = createPushApiFake(0);
  installPushBrowser({ answer: 'denied' });
  await open();
  await press(button('Turn on notifications'));
  expect(screen.getByText(BLOCKED)).toBeDefined();
  expect(say.mock.calls).toEqual([[BLOCKED]]);
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Reminders' }));
});

test('a refusal stays said where a look was still reading', async () => {
  installPushBrowser({ answer: 'denied' });
  await open();
  const before = await api.readPush();
  const { promise, resolve } = Promise.withResolvers<typeof before>();
  api.readPush.mockReturnValueOnce(promise);
  await look();
  await press(button('Turn on notifications'));
  expect(screen.getByText(BLOCKED)).toBeDefined();
  resolve(before);
  await passPause();
  expect(screen.getByText(BLOCKED)).toBeDefined();
  expect(screen.queryByText(OFF)).toBeNull();
});

test('a press that failed leaves the device off and says so under its button', async () => {
  installPushBrowser();
  api.turnOnDevice.mockResolvedValue(noConnection);
  await open();
  await press(button('Turn on notifications'));
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(NOT_SAVED);
  expect(button('Turn on notifications').compareDocumentPosition(alert)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(alert.compareDocumentPosition(checkbox())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(say).not.toHaveBeenCalled();

  api.turnOnDevice.mockResolvedValue(saved);
  await press(button('Turn on notifications'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText(ON)).toBeDefined();
});

test('an eleventh device hears why from the server', async () => {
  const sentence = 'Not turned on: 10 devices get notifications already. Turn one off first.';
  installPushBrowser();
  api.turnOnDevice.mockResolvedValue(refusedDevice(sentence));
  await open();
  await press(button('Turn on notifications'));
  expect(screen.getByRole('alert').textContent).toBe(sentence);
});

test('Turn off waits for the server, takes one press, and tells it once', async () => {
  const browser = deviceIsOn();
  await open();
  const answer = hold('turnOffDevice');
  await press(button('Turn off'));
  const waiting = button('Saving');
  expect(waiting.getAttribute('aria-disabled')).toBe('true');
  await press(waiting);
  fireEvent.click(checkbox());
  expect(api.turnOffDevice).toHaveBeenCalledOnce();
  expect(api.setHideWords).not.toHaveBeenCalled();
  serverSays({ devicesOn: 0 });
  await answer(saved);
  expect(browser.subscription()).toBeNull();
  expect(screen.getByText(OFF)).toBeDefined();
  expect(screen.getByText(NO_DEVICE).closest('[role="alert"]')).toBeNull();
  expect(say.mock.calls).toEqual([[OFF]]);
});

test('steady taps do not turn the device on and off again', async () => {
  api = createPushApiFake(0);
  installPushBrowser();
  await open();
  for (let taps = 0; taps < 4; taps += 1) {
    const part = document.querySelector<HTMLElement>('.reminder-notifications') as HTMLElement;
    fireEvent.click(within(part).getByRole('button', { name: /^Turn |^Saving/ }));
    await act(() => vi.advanceTimersByTimeAsync(300));
  }
  expect(api.turnOffDevice).not.toHaveBeenCalled();
  await passPause();
  expect(screen.getByText(ON)).toBeDefined();
});

test('after a moment all that waits for a press looks so', async () => {
  deviceIsOn(2);
  await open();
  const label = () => checkbox().closest('label');
  for (const [route, name] of [
    ['turnOffOthers', 'Turn off on the others'],
    ['setHideWords', undefined],
  ] as const) {
    const answer = hold(route);
    const control = name === undefined ? checkbox() : button(name);
    fireEvent.click(control);
    await act(() => vi.advanceTimersByTimeAsync(199));
    expect(label()?.dataset.isStill).toBe('false');
    expect(document.querySelector('[data-busy]')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(label()?.dataset.isStill).toBe('true');
    expect(checkbox().getAttribute('aria-disabled')).toBe('true');
    const buttons = screen.getAllByRole('button', { name: /^Turn off|^Saving/ });
    expect(buttons.map(({ dataset }) => dataset.busy)).toEqual(['true', 'true']);
    // The word is for the one that was pressed.
    const words = ['Turn off', name ? 'Saving' : 'Turn off on the others'];
    expect(buttons.map(({ textContent }) => textContent)).toEqual(words);
    await answer(noConnection);
    expect(label()?.dataset.isStill).toBe('false');
  }
});

test.each([
  ['comes into view with its ring', true],
  ['stays where it is without one', false],
])('the button that the focus goes to %s', async (_name, showsRing) => {
  deviceIsOn(2);
  await open();
  const others = button('Turn off on the others');
  const matches = vi.spyOn(others, 'matches');
  const scrolled = vi.mocked(HTMLElement.prototype.scrollIntoView);
  matches.mockReturnValue(showsRing);
  scrolled.mockClear();
  serverSays({ devicesOn: 1 });
  await press(others);
  expect(document.activeElement).toBe(button('Turn off'));
  expect(scrolled.mock.contexts).toEqual(showsRing ? [button('Turn off')] : []);
});

test('the words are hidden with the press', async () => {
  deviceIsOn();
  await open();
  expect(checkbox().getAttribute('aria-describedby')).toBe(
    screen.getByText(/^A locked phone can show the words\. With this on, .* all your devices\.$/)
      .id,
  );
  const answer = hold('setHideWords');
  await press(checkbox());
  expect(checkbox().checked).toBe(true);
  await press(checkbox());
  expect(api.setHideWords).toHaveBeenCalledExactlyOnceWith(true);
  serverSays({ hideWords: true });
  await answer(saved);
  expect(checkbox().checked).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('the choice goes back when it was not saved, and is there when it was after all', async () => {
  deviceIsOn();
  await open();
  api.setHideWords.mockResolvedValue(noConnection);
  await press(checkbox());
  expect(checkbox().checked).toBe(false);
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(NOT_SAVED);
  expect(checkbox().compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  // The answer alone was lost.
  serverSays({ hideWords: true });
  await look();
  expect(checkbox().checked).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('the others off: offered while this device and another are on', async () => {
  deviceIsOn(3);
  await open();
  expect(screen.getByText('Notifications are on for 3 devices.')).toBeDefined();
  api.turnOffOthers.mockResolvedValueOnce(noConnection);
  await press(button('Turn off on the others'));
  expect(screen.getByRole('alert').textContent).toBe(NOT_SAVED);

  serverSays({ devicesOn: 1 });
  await press(button('Turn off on the others'));
  expect(screen.queryByText(/devices\.$/, { selector: 'p:not([id])' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Turn off on the others' })).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(say.mock.calls).toEqual([['Notifications are on for this device alone.']]);
  // The button is gone, and its focus goes to the one of this part that is left.
  expect(document.activeElement).toBe(button('Turn off'));
});

test('a device that another one turned off says so, and turns no other off', async () => {
  const browser = deviceIsOn(2);
  await open();
  api.turnOnDevice.mockImplementation(async () => {
    // The press alone has to tell it: the look after it gets no answer.
    browser.serviceWorker.getRegistration.mockReturnValue(new Promise(() => {}));
    return refusedDevice('Not turned on: this device was turned off.');
  });
  await press(button('Turn off on the others'));
  expect(api.turnOffOthers).not.toHaveBeenCalled();
  expect(screen.getByText(OFF)).toBeDefined();
  expect(screen.getByText('Notifications are on for 1 other device.')).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(say.mock.calls).toEqual([[OFF]]);
  expect(document.activeElement).toBe(button('Turn off on the others'));
});

test('a browser that does not reach its push service ends the press, and others count', async () => {
  const browser = installPushBrowser();
  await open();
  browser.pushManager.subscribe.mockReturnValue(new Promise(() => {}));
  await press(button('Turn on notifications'));
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  await passPause();
  expect(screen.getByRole('alert').textContent).toBe(NOT_REACHED);
  await press(checkbox());
  expect(api.setHideWords).toHaveBeenCalledExactlyOnceWith(true);
});

test('a device that was turned off from another one shows off at its next look', async () => {
  const browser = deviceIsOn();
  await open();
  api.turnOnDevice.mockResolvedValue(refusedDevice('Not turned on: this device was turned off.'));
  serverSays({ devicesOn: 0 });
  await look();
  expect(screen.getByText(OFF)).toBeDefined();
  expect(screen.getByText(NO_DEVICE)).toBeDefined();
  expect(browser.subscription()).toBeNull();
  expect(say).not.toHaveBeenCalled();
});

test('an owner who comes back from the settings sees the block gone', async () => {
  const browser = installPushBrowser({ permission: 'denied' });
  await open();
  browser.Notification.permission = 'default';
  await look();
  expect(button('Turn on notifications')).toBeDefined();
});

test.each([
  ['saved', saved],
  ['failed', noConnection],
])('left before the answer: nothing is said and the focus stays, %s', async (_name, given) => {
  deviceIsOn();
  const goTo = await open();
  const answer = hold('turnOffDevice');
  await press(button('Turn off'));
  await goTo(undefined);
  const elsewhere = button('Elsewhere');
  elsewhere.focus();
  await answer(given);
  expect(say).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(elsewhere);

  // On return the page shows how the device stands, and no failure of an earlier visit.
  await goTo({});
  expect(screen.getByText(given.ok ? OFF : ON)).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('on return before the answer the button still waits', async () => {
  deviceIsOn();
  const goTo = await open();
  const answer = hold('turnOffDevice');
  await press(button('Turn off'));
  await goTo(undefined);
  await goTo({});
  await press(button('Saving'));
  expect(api.turnOffDevice).toHaveBeenCalledOnce();
  await answer(saved);
  expect(screen.getByText(OFF)).toBeDefined();
});

test('what was said goes as the page is left', async () => {
  deviceIsOn();
  const goTo = await open();
  await press(button('Turn off'));
  takeBack.mockClear();
  await goTo(undefined);
  expect(takeBack).toHaveBeenCalledWith(OFF);
});

test('a press keeps what the look before it learned', async () => {
  installPushBrowser();
  const { promise, resolve } = Promise.withResolvers<Awaited<ReturnType<typeof api.readPush>>>();
  api.readPush.mockReturnValueOnce(promise).mockReturnValueOnce(promise);
  await open();
  await press(button('Turn on notifications'));
  const value = { publicKey: PUBLIC_KEY, hideWords: true, devicesOn: 1, quietHours: null };
  // Turning on needs the key, and the read after it fails.
  api.readPush.mockResolvedValueOnce({ ok: true, value }).mockResolvedValue(noConnection);
  resolve({ ok: true, value });
  await passPause();
  expect(screen.getByText(ON)).toBeDefined();
  expect(checkbox().checked).toBe(true);
  expect(screen.getByText('Notifications are on for 2 devices.')).toBeDefined();
});

test('without the settings of the server the device still says how it stands', async () => {
  deviceIsOn();
  api.readPush.mockResolvedValue(noConnection);
  await open();
  expect(screen.getByText(ON)).toBeDefined();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByText(NO_DEVICE)).toBeNull();
});

test('the device says how it stands before the server has answered', async () => {
  deviceIsOn();
  api.readPush.mockReturnValue(new Promise(() => {}));
  await open();
  expect(screen.getByText(ON)).toBeDefined();
});

test('a login that has ended is told to the page', async () => {
  installPushBrowser();
  api.readPush.mockResolvedValue(loginEnded);
  await open();
  expect(onLoginEnded).toHaveBeenCalled();
});

test('without a reminder the part stands under the way to the first one', async () => {
  list = remindersList([]).value;
  api = createPushApiFake(0);
  installPushBrowser();
  await open();
  const first = button('New reminder');
  expect(first.compareDocumentPosition(screen.getByText(OFF))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(screen.queryByText(NO_DEVICE)).toBeNull();
});

test('two presses while the browser still asks turn the device on once', async () => {
  const browser = installPushBrowser();
  await open();
  const { promise, resolve } = Promise.withResolvers<NotificationPermission>();
  browser.Notification.requestPermission.mockReturnValue(promise);
  await press(button('Turn on notifications'));
  await press(button('Turn on notifications'));
  browser.Notification.permission = 'granted';
  resolve('granted');
  await passPause();
  expect(screen.getByText(ON)).toBeDefined();
  expect(browser.serviceWorker.register).toHaveBeenCalledOnce();
  expect(say).toHaveBeenCalledOnce();
});

test('what a press did shows also where the settings cannot be read after it', async () => {
  api = createPushApiFake(0);
  installPushBrowser();
  await open();
  const settings = { publicKey: PUBLIC_KEY, hideWords: false, devicesOn: 0, quietHours: null };
  api.readPush.mockResolvedValue(noConnection);
  // Turning on needs the key.
  api.readPush.mockResolvedValueOnce({ ok: true, value: settings });
  await press(button('Turn on notifications'));
  expect(screen.getByText(ON)).toBeDefined();
  expect(screen.queryByText(NO_DEVICE)).toBeNull();
  await press(checkbox());
  expect(checkbox().checked).toBe(true);
  api.setHideWords.mockResolvedValue(noConnection);
  await press(checkbox());
  expect(checkbox().checked).toBe(true);
  expect(screen.getByRole('alert').textContent).toBe(NOT_SAVED);
});

test('the next press takes away what the one before said', async () => {
  deviceIsOn();
  await open();
  api.turnOffDevice.mockResolvedValueOnce(noConnection);
  await press(button('Turn off'));
  expect(screen.getByRole('alert')).toBeDefined();
  const answer = hold('turnOffDevice');
  await press(button('Turn off'));
  expect(screen.queryByRole('alert')).toBeNull();
  await answer(saved);
});

test('an owner who went on keeps the focus and the place of the page', async () => {
  deviceIsOn(2);
  await open();
  const answer = hold('turnOffOthers');
  await press(button('Turn off on the others'));
  checkbox().focus();
  serverSays({ devicesOn: 1 });
  await answer(saved);
  expect(document.activeElement).toBe(checkbox());

  const failLater = hold('turnOffDevice');
  await press(button('Turn off'));
  // Scrolled out of sight meanwhile.
  const far = { top: 2000, bottom: 2044 } as DOMRect;
  vi.spyOn(button('Saving'), 'getBoundingClientRect').mockReturnValue(far);
  fireEvent.scroll(screen.getByRole('group', { name: 'Reminders' }));
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
  await failLater(noConnection);
  expect(screen.getByRole('alert')).toBeDefined();
  expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
});

test('the settings are read as the reminders are opened from a chat', async () => {
  deviceIsOn();
  const goTo = await open({ isAtChat: true });
  await goTo({});
  expect(checkbox()).toBeDefined();
});

test('from a chat the line about no device stands as the page opens', async () => {
  api = createPushApiFake(0);
  installPushBrowser();
  const app = (place: RemindersPlace | undefined) => <App place={place} />;
  const view = render(app(undefined));
  await passPause();
  expect(api.readPush).toHaveBeenCalledOnce();
  // No later answer has come yet.
  view.rerender(app({}));
  expect(screen.getByText(NO_DEVICE)).toBeDefined();
  await passPause();
  expect(api.readPush).toHaveBeenCalledTimes(2);
});

test('a visit to a chat sends the device and reads no settings for the page', async () => {
  const browser = deviceIsOn();
  render(<App place={undefined} />);
  await passPause();
  expect(api.turnOnDevice).toHaveBeenCalledOnce();
  expect(api.readPush).toHaveBeenCalledOnce();
  browser.Notification.permission = 'default';
  await look();
  expect(api.readPush).toHaveBeenCalledOnce();
});

/** Turned on here by its button, while another device is on. */
async function turnOnHere() {
  api = createPushApiFake(1);
  const browser = installPushBrowser();
  const goTo = await open();
  serverSays({ devicesOn: 2 });
  await press(button('Turn on notifications'));
  expect(screen.getByText(ON)).toBeDefined();
  return { browser, goTo };
}

/** Another device turned this one off, which it learns at its next look. */
async function findItOff() {
  api.turnOnDevice.mockResolvedValue(STOPPED);
  serverSays({ devicesOn: 1 });
  await look();
  expect(screen.getByText(OFF)).toBeDefined();
}

test('a device that went off without a press here says so over the list', async () => {
  const { goTo } = await turnOnHere();
  expect(screen.queryByText(OFF_HERE)).toBeNull();
  await findItOff();
  const line = screen.getByText(OFF_HERE);
  expect(line.compareDocumentPosition(screen.getByText('Call the electrician'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(line.closest('[role="alert"]')).toBeNull();
  // It stays over a visit to another page, and until the device is on again.
  await goTo(undefined);
  await goTo({});
  expect(screen.getByText(OFF_HERE)).toBeDefined();
  await press(lineButton('Turn on notifications'));
  expect(screen.getByText(OFF_HERE)).toBeDefined();
  api.turnOnDevice.mockResolvedValue(saved);
  serverSays({ devicesOn: 2 });
  await press(button('Turn on notifications'));
  expect(screen.getByText(ON)).toBeDefined();
  expect(screen.queryByText(OFF_HERE)).toBeNull();
  // And it is told of the next time too.
  await findItOff();
  expect(screen.getByText(OFF_HERE)).toBeDefined();
});

test('a new load of the page still knows that the device was on', async () => {
  const { browser } = await turnOnHere();
  cleanup();
  browser.Notification.permission = 'denied';
  serverSays({ devicesOn: 1 });
  await open();
  expect(screen.getByText(BLOCKED)).toBeDefined();
  expect(screen.getByText(OFF_HERE)).toBeDefined();
});

test('Leave off puts the line away for good, and what scrolls takes the focus', async () => {
  await turnOnHere();
  await findItOff();
  await press(lineButton('Leave off'));
  expect(screen.queryByText(OFF_HERE)).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Reminders' }));
  expect(api.turnOffDevice).not.toHaveBeenCalled();
  cleanup();
  await open();
  expect(screen.getByText(OFF)).toBeDefined();
  expect(screen.queryByText(OFF_HERE)).toBeNull();
});

test('a device that was turned off here, or never on, says nothing', async () => {
  await turnOnHere();
  api.turnOffDevice.mockResolvedValueOnce(noConnection);
  await press(button('Turn off'));
  serverSays({ devicesOn: 1 });
  await press(button('Turn off'));
  await look();
  expect(screen.getByText(OFF)).toBeDefined();
  expect(screen.queryByText(OFF_HERE)).toBeNull();

  cleanup();
  const browser = installPushBrowser({ permission: 'granted' });
  browser.subscribe(PUBLIC_KEY);
  await open();
  await findItOff();
  expect(screen.queryByText(OFF_HERE)).toBeNull();
});

test('a Turn off that failed is no wish to be told nothing', async () => {
  await turnOnHere();
  api.turnOffDevice.mockResolvedValue(noConnection);
  await press(button('Turn off'));
  await findItOff();
  expect(screen.getByText(OFF_HERE)).toBeDefined();
});

test('a press in another page of this browser counts here', async () => {
  await turnOnHere();
  const kept = { ...localStorage };
  await findItOff();
  localStorage.clear();
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: null })));
  expect(screen.queryByText(OFF_HERE)).toBeNull();
  for (const [key, value] of Object.entries(kept)) localStorage.setItem(key, value);
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: null })));
  expect(screen.getByText(OFF_HERE)).toBeDefined();
  // No address and no key of the device.
  expect(JSON.stringify(kept)).not.toMatch(/push\.example|key-|auth-/);
});

test('a browser that keeps nothing only loses the line', async () => {
  for (const act of ['getItem', 'setItem', 'removeItem'] as const) {
    vi.spyOn(Storage.prototype, act).mockImplementation(() => {
      throw new DOMException('', 'SecurityError');
    });
  }
  await turnOnHere();
  await findItOff();
  expect(screen.queryByText(OFF_HERE)).toBeNull();
  api.turnOnDevice.mockResolvedValue(saved);
  await press(button('Turn on notifications'));
  expect(screen.getByText(ON)).toBeDefined();
  await press(button('Turn off'));
  expect(screen.getByText(OFF)).toBeDefined();
});

test('no device at all is the one line there is, and it has no Leave off', async () => {
  await turnOnHere();
  api.turnOnDevice.mockResolvedValue(STOPPED);
  serverSays({ devicesOn: 0 });
  await look();
  expect(screen.getByText(NO_DEVICE)).toBeDefined();
  expect(screen.queryByText(OFF_HERE)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Leave off' })).toBeNull();
});

test('without a reminder the line says it too, since no device else would', async () => {
  list = remindersList([]).value;
  await turnOnHere();
  api.turnOnDevice.mockResolvedValue(STOPPED);
  serverSays({ devicesOn: 0 });
  await look();
  expect(screen.queryByText(NO_DEVICE)).toBeNull();
  expect(screen.getByText(OFF_HERE)).toBeDefined();
});

test.each([
  ['its button', () => installPushBrowser(), () => button('Turn on notifications')],
  [
    'its sentence where it has no button, and not the checkbox',
    () => installPushBrowser({ permission: 'denied' }),
    () => screen.getByText(BLOCKED),
  ],
])('the line leads to the part and asks the browser nothing: %s', async (_name, arrange, first) => {
  api = createPushApiFake(0);
  const browser = arrange();
  await open();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  fireEvent.click(lineButton('Turn on notifications'));
  // Also after a tap, or the press would seem to do nothing where the whole page is in sight.
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true, focusVisible: true });
  expect(document.activeElement).toBe(first());
  const shown = vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts;
  expect(shown).toContain(screen.getByRole('heading', { name: 'Notifications' }));
  expect(shown.at(-1)).toBe(first());
  expect(browser.Notification.requestPermission).not.toHaveBeenCalled();
  expect(api.turnOnDevice).not.toHaveBeenCalled();
});

test('before the browser has answered, and before the list, there is no line', async () => {
  await turnOnHere();
  cleanup();
  render(<App place={{}} />);
  expect(screen.getByText('Call the electrician')).toBeDefined();
  expect(screen.queryByText(OFF_HERE)).toBeNull();
  await findItOff();
  expect(screen.getByText(OFF_HERE)).toBeDefined();
  cleanup();
  list = undefined;
  await open();
  expect(screen.queryByText(OFF_HERE)).toBeNull();
});

test('before the browser has said how it stands, the line gives the focus to what scrolls', async () => {
  api = createPushApiFake(0);
  installPushBrowser({ permission: 'granted' }).serviceWorker.getRegistration.mockReturnValue(
    new Promise(() => {}),
  );
  await open();
  const inLine = lineButton('Turn on notifications');
  inLine.focus();
  fireEvent.click(inLine);
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Reminders' }));
});

test('a press on the line, or after it has gone, can come too soon', async () => {
  await turnOnHere();
  api.turnOnDevice.mockResolvedValue(STOPPED);
  serverSays({ devicesOn: 1 });
  act(() => void window.dispatchEvent(new Event('focus')));
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.click(lineButton('Leave off'));
  expect(screen.getByText(OFF_HERE)).toBeDefined();
  await passPause();
  fireEvent.click(lineButton('Leave off'));
  expect(screen.queryByText(OFF_HERE)).toBeNull();
  fireEvent.click(checkbox());
  expect(api.setHideWords).not.toHaveBeenCalled();
  await passPause();
  fireEvent.click(checkbox());
  await passPause();
  expect(api.setHideWords).toHaveBeenCalledOnce();
});

test('a browser without push has no locks, and a press waits for the look before it all the same', async () => {
  await open();
  const before = await api.readPush();
  const { promise, resolve } = Promise.withResolvers<typeof before>();
  api.readPush.mockReturnValueOnce(promise);
  await look();
  await press(checkbox());
  expect(api.setHideWords).not.toHaveBeenCalled();
  serverSays({ hideWords: true });
  resolve(before);
  await passPause();
  expect(api.setHideWords).toHaveBeenCalledOnce();
  expect(checkbox().checked).toBe(true);
});

test.each([
  [1, 'Notifications are still set for 1 device, which can be this one from before.'],
  [3, 'Notifications are still set for 3 devices, which can include this one from before.'],
])(
  'a device that lost its permission does not count itself as another: %i on',
  async (on, words) => {
    const { browser } = await turnOnHere();
    browser.Notification.permission = 'denied';
    serverSays({ devicesOn: on });
    await look();
    expect(screen.getByText(BLOCKED)).toBeDefined();
    expect(screen.getByText(words)).toBeDefined();
    await press(lineButton('Leave off'));
    expect(screen.getByText(words)).toBeDefined();
    cleanup();
    await open();
    expect(screen.getByText(words)).toBeDefined();
    expect(screen.queryByText(OFF_HERE)).toBeNull();

    serverSays({ devicesOn: 0 });
    await press(button('Turn off on the others'));
    expect(api.turnOffAll).toHaveBeenCalledOnce();
    expect(screen.queryByText(/^Notifications are still set/)).toBeNull();
  },
);

test('a device that the server no longer has calls the others others', async () => {
  await turnOnHere();
  await findItOff();
  const words = 'Notifications are on for 1 other device.';
  expect(screen.getByText(words)).toBeDefined();
  cleanup();
  await open();
  expect(screen.getByText(OFF_HERE)).toBeDefined();
  expect(screen.getByText(words)).toBeDefined();
  // The answer to this press is lost, so the server can have it again.
  api.turnOnDevice.mockResolvedValue(noConnection);
  api.turnOffDevice.mockResolvedValue(noConnection);
  await press(button('Turn on notifications'));
  expect(screen.getByText(/^Notifications are still set for 1 device,/)).toBeDefined();
});

test('a press that did not reach the server leaves the others others', async () => {
  const { browser } = await turnOnHere();
  await findItOff();
  const words = 'Notifications are on for 1 other device.';
  browser.pushManager.subscribe.mockRejectedValueOnce(new DOMException('', 'AbortError'));
  await press(button('Turn on notifications'));
  expect(screen.getByText(/^This browser did not reach its push service/)).toBeDefined();
  expect(screen.getByText(words)).toBeDefined();
});

test('what another tab learns of the device holds in this one', async () => {
  const { browser } = await turnOnHere();
  browser.Notification.permission = 'denied';
  serverSays({ devicesOn: 1 });
  await look();
  expect(screen.getByText(/^Notifications are still set for 1 device,/)).toBeDefined();
  localStorage.setItem('gengar.notifications-dropped', 'yes');
  act(() => void window.dispatchEvent(new StorageEvent('storage')));
  expect(screen.getByText('Notifications are on for 1 other device.')).toBeDefined();
});

test('a device that turned off the others can still be counted itself', async () => {
  const { browser } = await turnOnHere();
  serverSays({ devicesOn: 2 });
  await look();
  serverSays({ devicesOn: 1 });
  await press(button('Turn off on the others'));
  expect(api.turnOffOthers).toHaveBeenCalledOnce();
  browser.Notification.permission = 'denied';
  await look();
  expect(screen.getByText(/^Notifications are still set for 1 device,/)).toBeDefined();
});

test('a device that learns by its press that it is off calls the others others', async () => {
  await turnOnHere();
  api.turnOnDevice.mockResolvedValue(STOPPED);
  serverSays({ devicesOn: 1 });
  await press(button('Turn off on the others'));
  expect(api.turnOffOthers).not.toHaveBeenCalled();
  expect(screen.getByText('Notifications are on for 1 other device.')).toBeDefined();
});

test('a device that was turned off here calls the others others', async () => {
  await turnOnHere();
  serverSays({ devicesOn: 1 });
  await press(button('Turn off'));
  expect(screen.getByText('Notifications are on for 1 other device.')).toBeDefined();
});

test('a device that was left off says it again once it was on again', async () => {
  await turnOnHere();
  await findItOff();
  await press(lineButton('Leave off'));
  api.turnOnDevice.mockResolvedValue(saved);
  serverSays({ devicesOn: 2 });
  await press(button('Turn on notifications'));
  expect(screen.getByText('Notifications are on for 2 devices.')).toBeDefined();
  await findItOff();
  expect(screen.getByText(OFF_HERE)).toBeDefined();
});

test('after a press the server says how many are on, and that the login has ended', async () => {
  deviceIsOn(3);
  await open();
  // Another one went on meanwhile, which the page cannot work out itself.
  serverSays({ devicesOn: 2 });
  await press(button('Turn off on the others'));
  expect(screen.getByText('Notifications are on for 2 devices.')).toBeDefined();

  api.readPush.mockResolvedValue(loginEnded);
  expect(onLoginEnded).not.toHaveBeenCalled();
  await press(button('Turn off on the others'));
  expect(onLoginEnded).toHaveBeenCalledOnce();
});

test('a press waits for the look before it, which would put the device back', async () => {
  const browser = deviceIsOn();
  await open();
  const { promise, resolve } = Promise.withResolvers<typeof saved>();
  const atServer = new Set([browser.subscription()?.endpoint]);
  api.turnOnDevice.mockImplementationOnce(async ({ endpoint }) => {
    await promise;
    atServer.add(endpoint);
    return saved;
  });
  api.turnOffDevice.mockImplementationOnce(async (endpoint) => {
    atServer.delete(endpoint);
    return saved;
  });
  await look();
  await press(button('Turn off'));
  resolve(saved);
  await passPause();
  expect(screen.getByText(OFF)).toBeDefined();
  expect(atServer.size).toBe(0);
});

test('while this device is on, no line says that none is, whatever the count was', async () => {
  deviceIsOn(0);
  await open();
  expect(screen.getByText(ON)).toBeDefined();
  expect(screen.queryByText(NO_DEVICE)).toBeNull();
});

test.each<[string, () => void, () => HTMLElement]>([
  ['Turn off', () => api.turnOffDevice.mockResolvedValue(loginEnded), () => button('Turn off')],
  [
    'Turn off on the others',
    () => api.turnOffOthers.mockResolvedValue(loginEnded),
    () => button('Turn off on the others'),
  ],
  ['Hide the words', () => api.setHideWords.mockResolvedValue(loginEnded), checkbox],
])('%s refused for an ended login does not ask to try again', async (_, refuse, control) => {
  deviceIsOn(2);
  await open();
  refuse();
  await press(control());
  expect(screen.getByRole('alert').textContent).toBe(NOT_SAVED_LOGIN);
});
