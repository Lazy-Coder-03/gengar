import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheets themselves.
function stylesheet(name: string) {
  return readFileSync(join(import.meta.dirname, name), 'utf8').replace(/\s+/g, ' ');
}

test('a sentence stands over its button, and alone it leaves no room under it', () => {
  const css = stylesheet('reminder-notifications.css');
  expect(css).toMatch(/\.reminder-notifications-words \{ margin: 0 0 var\(--space-8\);/);
  expect(css).toMatch(/\.reminder-notifications-words:last-child \{ margin-bottom: 0;/);
});

test('a button keeps the room of its word at rest, also in height', () => {
  const css = stylesheet('reminder-notifications.css');
  expect(css).toMatch(/\.reminder-notifications \.reminder-row-act \{[^}]*display: inline-grid;/);
  expect(css).toMatch(/\.reminder-notifications \.reminder-row-act::after \{ height: auto;/);
});

test('the ring of a button has room in the view', () => {
  expect(stylesheet('reminder-notifications.css')).toMatch(
    /\.reminder-notifications \.reminder-row-act \{[^}]*scroll-margin-block: var\(--space-8\);/,
  );
});

test('the line about no device has room under it', () => {
  expect(stylesheet('reminders-page.css')).toMatch(
    /\.all-memories > \.reminders-page-no-device \{ margin: 0 0 var\(--space-12\);/,
  );
});
