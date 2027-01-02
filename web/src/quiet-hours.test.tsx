import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RemindersPlace } from './chat-address.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import type { QuietHours } from './push-api.ts';
import { createPushApiFake, PUBLIC_KEY, saved } from './push-api-fake.ts';
import { installPushBrowser, removePushBrowser } from './push-device-fake.ts';
import { usePush } from './push-device-state.ts';
import { createRemindersApiFake, electrician, remindersList } from './reminders-api-fake.ts';
import { RemindersPage } from './reminders-page.tsx';

const ON =
  'Quiet from 22:00 to 07:00. Loops run, but tell you nothing until then. Reminders still come.';
const OFF = 'No quiet hours. Loops can notify you at any time.';
const SAME_TIMES = 'From and To are the same. Choose two different times.';
const NOT_KNOWN = 'Whether it was saved is not known. Press Turn off again.';

let api: ReturnType<typeof createPushApiFake>;
const say = vi.fn();
const takeBack = vi.fn();
const onLoginEnded = vi.fn();
const noteSetting = vi.fn();
const remindersApi = createRemindersApiFake();
const list = remindersList([electrician]).value;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  api = createPushApiFake();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
  installPushBrowser();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  removePushBrowser();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function noFormNote() {}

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
      noteForm={noFormNote}
      hasLoginEnded={false}
      noteSetting={noteSetting}
      formStep={{ add: () => {}, leave: () => {} }}
    />
  );
}

/** What has changed is drawn first, since the pause of the page runs from there. */
async function passPause() {
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(400));
}

async function open() {
  const app = (place: RemindersPlace | undefined) => (
    <StrictMode>
      <App place={place} />
    </StrictMode>
  );
  const view = render(app({}));
  await passPause();
  return async function goTo(place: RemindersPlace | undefined) {
    view.rerender(app(place));
    await passPause();
  };
}

/** The server with these quiet hours from now on. Each read brings new objects, as a real one does. */
function serverSays(quietHours: QuietHours | null, devicesOn = 1) {
  api.readPush.mockImplementation(async () => {
    const value = { publicKey: 'BAEC', hideWords: false, devicesOn, quietHours };
    return { ok: true, value: structuredClone(value) };
  });
}

/** An answer of something in front of the server, which does not tell what became of the press. */
const badGateway = {
  ok: false,
  failure: { kind: 'refused', status: 502, sentence: '', body: undefined },
} as const;

function look() {
  act(() => void window.dispatchEvent(new Event('focus')));
  return passPause();
}

function part() {
  return document.querySelector<HTMLElement>('.reminder-notifications') as HTMLElement;
}

function button(name: string | RegExp) {
  return within(part()).getByRole('button', { name });
}

async function press(control: HTMLElement) {
  control.focus();
  fireEvent.click(control);
  await passPause();
}

function field(name: 'From' | 'To') {
  return screen.getByLabelText<HTMLInputElement>(name);
}

/** How often the app was told of an open setting, less how often of a closed one. */
function openCount() {
  return noteSetting.mock.calls.reduce((count, [isOpen]) => count + (isOpen ? 1 : -1), 0);
}

test('on: the sentence with Change and Turn off, between the choice and the other devices', async () => {
  api = createPushApiFake(2);
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  const sentence = screen.getByText(ON);
  const choice = screen.getByRole('checkbox');
  const others = screen.getByRole('button', { name: 'Turn off on the others' });
  expect(choice.compareDocumentPosition(sentence)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(sentence.compareDocumentPosition(others)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(button('Change').getAttribute('aria-describedby')).toBe(sentence.id);
  expect(button('Turn off, quiet hours').textContent).toBe('Turn off');
});

test('off: its sentence with Set quiet hours alone', async () => {
  serverSays(null);
  await open();
  expect(screen.getByText(OFF)).toBeDefined();
  expect(button('Set quiet hours')).toBeDefined();
  expect(within(part()).queryByRole('button', { name: /^Turn off,/ })).toBeNull();
  expect(within(part()).queryByRole('button', { name: 'Change' })).toBeNull();
});

test('the sentence is left out where the settings were not read', async () => {
  api.readPush.mockResolvedValue(noConnection);
  await open();
  expect(screen.queryByText(/quiet hours|^Quiet from/i)).toBeNull();
  expect(within(part()).queryByRole('button', { name: /quiet|^Change$/i })).toBeNull();
});

test('Change opens From and To, and Save sends them and shows what was stored', async () => {
  serverSays({ from: '21:15', to: '06:45' });
  await open();
  await press(button('Change'));
  expect(screen.getByRole('form', { name: 'Quiet hours' })).toBeDefined();
  expect([field('From').value, field('To').value]).toEqual(['21:15', '06:45']);
  expect(field('From').type).toBe('time');
  expect(document.activeElement).toBe(field('From'));
  fireEvent.change(field('From'), { target: { value: '23:30' } });
  api.setQuietHours.mockImplementationOnce(async () => {
    serverSays({ from: '23:30', to: '06:45' });
    return saved;
  });
  await press(button('Save'));
  expect(api.setQuietHours).toHaveBeenCalledExactlyOnceWith({ from: '23:30', to: '06:45' });
  expect(screen.getByText(/^Quiet from 23:30 to 06:45\./)).toBeDefined();
  expect(screen.queryByRole('form')).toBeNull();
  expect(say).toHaveBeenLastCalledWith('Saved.');
  expect(document.activeElement).toBe(button('Change'));
});

test('a save shows what was stored also where no read follows', async () => {
  serverSays(null);
  await open();
  await press(button('Set quiet hours'));
  expect([field('From').value, field('To').value]).toEqual(['22:00', '07:00']);
  api.readPush.mockResolvedValue(noConnection);
  await press(button('Save'));
  expect(screen.getByText(ON)).toBeDefined();
});

test('the same time: the sentence of the server shows, and the input stays', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  await press(button('Change'));
  fireEvent.change(field('To'), { target: { value: '22:00' } });
  api.setQuietHours.mockResolvedValueOnce({
    ok: false,
    failure: { kind: 'refused', status: 400, sentence: SAME_TIMES, body: { error: SAME_TIMES } },
  });
  await press(button('Save'));
  expect(screen.getByRole('alert').textContent).toBe(SAME_TIMES);
  expect(field('To').value).toBe('22:00');
  expect(screen.getByText(ON)).toBeDefined();
});

test('a save with an ended login is told to the app', async () => {
  serverSays(null);
  await open();
  await press(button('Set quiet hours'));
  api.setQuietHours.mockResolvedValueOnce(loginEnded);
  await press(button('Save'));
  expect(onLoginEnded).toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toMatch(/drops what you typed here/);
});

test('Turn off sends off, and Set quiet hours has the focus', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  api.setQuietHours.mockImplementationOnce(async () => {
    serverSays(null);
    return saved;
  });
  await press(button('Turn off, quiet hours'));
  expect(api.setQuietHours).toHaveBeenCalledExactlyOnceWith(null);
  expect(screen.getByText(OFF)).toBeDefined();
  expect(document.activeElement).toBe(button('Set quiet hours'));
  expect(say).toHaveBeenLastCalledWith(OFF);
});

test.each<[string, typeof noConnection | typeof loginEnded, string]>([
  ['got no answer', noConnection, NOT_KNOWN],
  ['was refused for an ended login', loginEnded, 'Not saved. Your login has ended.'],
])('a Turn off that %s says so and leaves the hours', async (_, answer, sentence) => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  api.readPush.mockClear();
  api.setQuietHours.mockResolvedValueOnce(answer);
  await press(button('Turn off, quiet hours'));
  expect(screen.getByRole('alert').textContent).toBe(sentence);
  expect(screen.getByText(ON)).toBeDefined();
  // Read again, since it can have been saved.
  expect(api.readPush).toHaveBeenCalled();
});

test('a lost answer that was saved after all is told by the sentence alone', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  api.setQuietHours.mockImplementationOnce(async () => {
    serverSays(null);
    return noConnection;
  });
  await press(button('Turn off, quiet hours'));
  expect(screen.getByText(OFF)).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('while Turn off waits Change does nothing, and its late end tells nothing of a page left', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  const goTo = await open();
  const { promise, resolve } = Promise.withResolvers<typeof saved>();
  api.setQuietHours.mockReturnValueOnce(promise);
  await press(button('Turn off, quiet hours'));
  await press(button('Change'));
  expect(screen.queryByRole('form')).toBeNull();
  await goTo(undefined);
  say.mockClear();
  await act(async () => resolve(saved));
  await passPause();
  expect(say).not.toHaveBeenCalled();
});

test('an open setting is noted until it closes or the page goes', async () => {
  serverSays(null);
  const goTo = await open();
  expect(openCount()).toBe(0);
  await press(button('Set quiet hours'));
  expect(openCount()).toBe(1);
  await press(button('Cancel'));
  expect(openCount()).toBe(0);
  await press(button('Set quiet hours'));
  await goTo(undefined);
  expect(openCount()).toBe(0);
});

test('a press on what moved as the setting closed does nothing', async () => {
  api = createPushApiFake(2);
  serverSays(null);
  await open();
  await press(button('Set quiet hours'));
  fireEvent.click(button('Cancel'));
  fireEvent.click(button('Turn off on the others'));
  expect(api.turnOffAll).not.toHaveBeenCalled();
  await passPause();
  await press(button('Turn off on the others'));
  expect(api.turnOffAll).toHaveBeenCalledOnce();
});

test('a press on what moved as the hours went off does nothing', async () => {
  api = createPushApiFake(2);
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  api.setQuietHours.mockImplementationOnce(async () => {
    serverSays(null);
    return saved;
  });
  fireEvent.click(button('Turn off, quiet hours'));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText(OFF)).toBeDefined();
  fireEvent.click(button('Turn off on the others'));
  expect(api.turnOffAll).not.toHaveBeenCalled();
  await passPause();
  await press(button('Turn off on the others'));
  expect(api.turnOffAll).toHaveBeenCalledOnce();
});

test('while another press waits, Cancel of the open setting still closes it', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  await press(button('Change'));
  api.setHideWords.mockReturnValueOnce(new Promise(() => {}));
  await press(screen.getByRole('checkbox'));
  await press(button('Cancel'));
  expect(screen.queryByRole('form')).toBeNull();
});

test.each([
  ['Save', 'Set quiet hours'],
  ['Turn off', 'Turn off, quiet hours'],
])('what %s brought is not told over a form that was opened meanwhile', async (act_, name) => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  const { promise, resolve } = Promise.withResolvers<typeof saved>();
  api.setQuietHours.mockReturnValueOnce(promise);
  if (act_ === 'Save') {
    await press(button('Change'));
    await press(button('Save'));
  } else await press(button(name));
  await press(screen.getByRole('button', { name: 'New reminder' }));
  say.mockClear();
  await act(async () => resolve(saved));
  await passPause();
  expect(say).not.toHaveBeenCalled();
});

test('a save waits for the look that is under way', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  await press(button('Change'));
  const { promise, resolve } = Promise.withResolvers<typeof noConnection>();
  api.readPush.mockReturnValueOnce(promise);
  await look();
  await press(button('Save'));
  expect(api.setQuietHours).not.toHaveBeenCalled();
  await act(async () => resolve(noConnection));
  await passPause();
  expect(api.setQuietHours).toHaveBeenCalledOnce();
});

test('the read after a save is taken', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  await press(button('Change'));
  // Another device changes them right after.
  api.setQuietHours.mockImplementationOnce(async () => {
    serverSays({ from: '20:00', to: '05:00' });
    return saved;
  });
  await press(button('Save'));
  expect(screen.getByText(/^Quiet from 20:00 to 05:00\./)).toBeDefined();
});

test('off is kept where the read after Turn off fails', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  api.readPush.mockResolvedValue(noConnection);
  await press(button('Turn off, quiet hours'));
  expect(screen.getByText(OFF)).toBeDefined();
});

test('the sentence of a lost Turn off stays over new reads, and goes at Change', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  api.setQuietHours.mockResolvedValueOnce(noConnection);
  await press(button('Turn off, quiet hours'));
  await look();
  expect(screen.getByRole('alert').textContent).toBe(NOT_KNOWN);
  await press(button('Change'));
  await press(button('Cancel'));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('with no device on the sentences say no more than holds', async () => {
  serverSays({ from: '22:00', to: '07:00' }, 0);
  await open();
  expect(
    screen.getByText('Quiet from 22:00 to 07:00, once a device gets notifications.'),
  ).toBeDefined();
  api.setQuietHours.mockImplementationOnce(async () => {
    serverSays(null, 0);
    return saved;
  });
  await press(button('Turn off, quiet hours'));
  expect(screen.getByText('No quiet hours.')).toBeDefined();
  expect(say).toHaveBeenLastCalledWith('No quiet hours.');
});

test('a save whose answer is lost closes with Saved. once the read brings what was sent', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  await press(button('Change'));
  fireEvent.change(field('From'), { target: { value: '23:30' } });
  api.setQuietHours.mockImplementationOnce(async () => {
    serverSays({ from: '23:30', to: '07:00' });
    return badGateway;
  });
  await press(button('Save'));
  expect(screen.queryByRole('form')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(say).toHaveBeenLastCalledWith('Saved.');
  expect(document.activeElement).toBe(button('Change'));
});

test.each([
  ['From', '23:30'],
  ['To', '06:15'],
] as const)(
  'a lost save of another %s stays open where the read brings the old hours',
  async (name, time) => {
    serverSays({ from: '22:00', to: '07:00' });
    await open();
    await press(button('Change'));
    fireEvent.change(field(name), { target: { value: time } });
    api.setQuietHours.mockResolvedValueOnce(badGateway);
    await press(button('Save'));
    expect(screen.getByRole('alert').textContent).toBe(
      'Whether it was saved is not known. Press Save again.',
    );
    expect(field(name).value).toBe(time);
  },
);

test('the open setting says in whose time the hours hold', async () => {
  serverSays(null);
  await open();
  await press(button('Set quiet hours'));
  const form = screen.getByRole('form', { name: 'Quiet hours' });
  const zone = within(form).getByText('Times are Kolkata time.');
  expect(field('To').getAttribute('aria-describedby')).toBe(zone.id);
});

const NOT_KNOWN_SAVE = 'Whether it was saved is not known. Press Save again.';

test('after two lost saves the setting does not say Saved. for what was read before', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  await press(button('Change'));
  // The connection is gone: the server stores the first, and never gets the second.
  api.readPush.mockResolvedValue(noConnection);
  api.setQuietHours.mockResolvedValue(noConnection);
  fireEvent.change(field('From'), { target: { value: '23:30' } });
  await press(button('Save'));
  fireEvent.change(field('From'), { target: { value: '22:00' } });
  await press(button('Save'));
  expect(screen.getByRole('alert').textContent).toBe(NOT_KNOWN_SAVE);
  expect(screen.getByRole('form', { name: 'Quiet hours' })).toBeDefined();
  expect(say).not.toHaveBeenCalled();
});

test('a lost save of the hours on show waits for a read that brings them', async () => {
  serverSays({ from: '22:00', to: '07:00' });
  await open();
  await press(button('Change'));
  api.readPush.mockResolvedValue(noConnection);
  api.setQuietHours.mockResolvedValueOnce(noConnection);
  await press(button('Save'));
  // The page is drawn again, with nothing read.
  await press(screen.getByRole('checkbox'));
  expect(screen.getByRole('form', { name: 'Quiet hours' })).toBeDefined();
  serverSays({ from: '22:00', to: '07:00' });
  await look();
  expect(screen.queryByRole('form')).toBeNull();
  expect(say).toHaveBeenLastCalledWith('Saved.');
});

test('while this device is on, no line says that none is, whatever the count was', async () => {
  const browser = installPushBrowser({ permission: 'granted' });
  browser.subscribe(PUBLIC_KEY);
  // The count from before this device was sent again, and no read after it.
  serverSays({ from: '22:00', to: '07:00' }, 0);
  const first = api.readPush.getMockImplementation() as typeof api.readPush;
  api.readPush.mockResolvedValue(noConnection);
  api.readPush.mockImplementationOnce(first);
  await open();
  expect(screen.getByText('This device gets notifications.')).toBeDefined();
  expect(screen.getByText(ON)).toBeDefined();
  await press(button('Turn off, quiet hours'));
  expect(screen.getByText(OFF)).toBeDefined();
  expect(say).toHaveBeenLastCalledWith(OFF);
});
