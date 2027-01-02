// Shows the notifications of the reminders and the loops, and takes the presses on them, also while no
// page is open.
// The browser gets this file as it stands here. It keeps nothing and answers no request of the page.
// It can stay on a phone for weeks, so it ignores what it does not know of a push. It logs nothing,
// since a notification has the words of the owner.

const ICON = '/icon-192.png';
const REMINDERS = '/reminders';
// The list of reminders or one of them, and the list of loops, one of them or one run of it.
const OPENED = /^\/(reminders(\/[0-9]{1,18})?|loops(\/[0-9]{1,18}){0,2})$/;
const LONGEST_WAIT_MILLISECONDS = 20_000; // as for a request of the page

// By the last part of the address that takes each press.
const ACTS = {
  done: {
    button: 'Done',
    wish: {},
    failed: 'Not marked as done',
    again: 'Tap to open Gengar, then press Done again.',
  },
  snooze: {
    button: 'Snooze 30 min',
    wish: { length: '30-minutes' },
    failed: 'Not snoozed',
    again: 'Tap to open Gengar, then press Snooze again.',
  },
};

const NOT_POSSIBLE = 'This can no longer be done. Tap to see the reminder.';

// The ids of the reminders for which a press waits for its answer.
const waiting = new Set();

// Else a new version would wait until every page is closed, which an installed one may never be.
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));

self.addEventListener('push', (event) => event.waitUntil(showPush(event.data)));

self.addEventListener('notificationclick', (event) => {
  const { notification, action } = event;
  // A tap beside the buttons has the action ''.
  event.waitUntil(action in ACTS ? sendPress(notification, action) : openFrom(notification));
});

/** A browser can take the permission away when a push shows nothing. */
function showPush(data) {
  const { title, body, tag, navigate, data: details } = notificationIn(data);
  if (!isText(title) || typeof body !== 'string') {
    return show('Reminder', { body: 'Open Gengar to read it.' });
  }
  const options = { body, tag, data: { navigate } };
  if (namesReminder(details)) {
    options.data = { navigate, reminderId: details.reminderId, dueAt: details.dueAt };
    if (Notification.maxActions >= 2) {
      options.actions = Object.entries(ACTS).map(([action, act]) => ({
        action,
        title: act.button,
      }));
    }
  }
  return show(title, options);
}

/** Without members where the push has none or cannot be read. */
function notificationIn(data) {
  try {
    return data.json().notification ?? {};
  } catch {
    // It is empty, or its text is no JSON or `null`.
    return {};
  }
}

/** The id goes into the address of a request. */
function namesReminder(details) {
  return (
    isText(details?.reminderId) && /^[0-9]{1,18}$/.test(details.reminderId) && isText(details.dueAt)
  );
}

function isText(value) {
  return typeof value === 'string' && value !== '';
}

/** One with the same tag takes the place of the one before, and rings again. */
function show(title, { tag, ...options }) {
  // The browser refuses `renotify` without a tag.
  const place = isText(tag) ? { tag, renotify: true } : {};
  return self.registration.showNotification(title, { ...options, ...place, icon: ICON });
}

async function sendPress(notification, action) {
  const { reminderId, dueAt, navigate } = notification.data;
  if (waiting.has(reminderId)) return;
  waiting.add(reminderId);
  const outcome = await outcomeOfPress(reminderId, action, dueAt);
  waiting.delete(reminderId);
  if (outcome === 'stored') {
    notification.close();
    return;
  }
  const { failed, again } = ACTS[action];
  const body = `${notification.body}\n${outcome === 'not-possible' ? NOT_POSSIBLE : again}`;
  await show(failed, { body, tag: notification.tag, data: { navigate } });
}

/**
 * Asks once. Gives `stored` only for a clear yes of the server, and `not-possible` where it
 * says that the reminder is gone or no longer takes this press. An ended login has neither code.
 */
async function outcomeOfPress(reminderId, action, dueAt) {
  try {
    const response = await fetch(`/api/reminders/${reminderId}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ dueAt, ...ACTS[action].wish }),
      credentials: 'same-origin',
      // An ended login can lead to another site.
      redirect: 'manual',
      signal: AbortSignal.timeout(LONGEST_WAIT_MILLISECONDS),
    });
    const { reminder, error } = await response.json();
    if (response.ok && reminder.id === reminderId) return 'stored';
    const isRefused = response.status === 404 || response.status === 409;
    return isRefused && isText(error) ? 'not-possible' : 'not-known';
  } catch {
    // No answer came, or one that is not from the server.
    return 'not-known';
  }
}

/** A page that is open shows the place itself, since loading anew would drop what is typed there. */
async function openFrom(notification) {
  notification.close();
  const address = ownAddress(notification.data?.navigate);
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const [lastUsed] = pages;
  if (!lastUsed) {
    await self.clients.openWindow(address);
    return;
  }
  lastUsed.postMessage({ type: 'open-reminders', address });
  await lastUsed.focus();
}

/** The path alone. Any address that it does not know leads to the reminders. */
function ownAddress(navigate) {
  try {
    const { origin, pathname } = new URL(navigate);
    return origin === self.location.origin && OPENED.test(pathname) ? pathname : REMINDERS;
  } catch {
    // `new URL` throws for what is no address.
    return REMINDERS;
  }
}
