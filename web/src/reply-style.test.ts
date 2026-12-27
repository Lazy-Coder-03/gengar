import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheets themselves.
function readStylesheet(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
}

const stylesheet = readStylesheet('reply.css');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

// The frame stands as far out as its padding and its line reach in, so the contents keep the column.
test('a card is a closed frame in the side padding, 24 px from its neighbours', () => {
  const card = declared('.reply-card');
  expect(card).toContain('border: 1px solid var(--color-edge);');
  expect(card).toContain('border-radius: var(--radius-8);');
  expect(card).toContain('margin: var(--space-24) calc(-1 * var(--space-12)) 0;');
  expect(card).toContain('padding: var(--space-16) calc(var(--space-12) - 1px);');
  expect(card).not.toMatch(/background|width:/);
  const next =
    '.reply-card + :is(.reply-markdown, .reply-steps, .working-line, .messages-status, .messages-failure)';
  expect(declared(next)).toContain('margin-top: var(--space-24);');
});

// The rule for the first thing in a text would leave it as close to the line as to its own words.
test('a heading that follows a step line stands 12 px below it', () => {
  const heading = '.reply-steps + .reply-markdown > :is(h3, h4, h5, h6):first-child';
  expect(declared(heading)).toBe(' margin-top: var(--space-12); ');
});

test('two cards in a row share no line', () => {
  expect(stylesheet).not.toContain('.reply-card + .reply-card');
});

test('marks stacked on a letter end 20 px before a card, and the numbers of a list stay whole', () => {
  expect(declared('.reply-markdown')).toContain(
    'clip-path: inset(-4px calc(-1 * var(--space-16)));',
  );
});

// A reply can hold a heading, a code block and `---`, but nothing in the colour of a card's frame.
test('no text of a reply can draw the frame of a card', () => {
  expect(readStylesheet('reply-markdown.css')).not.toContain('--color-edge');
  const tokens = readStylesheet('tokens.css');
  const tokenValue = (name: string) => new RegExp(`${name}: ([^;]*);`).exec(tokens)?.[1];
  expect(tokenValue('--color-edge')).not.toBe(tokenValue('--color-line'));
});

test('a card and a notice under a reply never slide', () => {
  expect(stylesheet).toContain('@keyframes reply-notice-fade { from { opacity: 0; } }');
  expect(stylesheet.match(/@keyframes/g)).toHaveLength(1);
  expect(stylesheet).not.toMatch(/transform|transition/);
});

test('Safari makes no links of the numbers in a command', () => {
  const html = readFileSync(join(import.meta.dirname, '..', 'index.html'), 'utf8');
  const page = new DOMParser().parseFromString(html, 'text/html');
  expect(page.querySelector('meta[name="format-detection"]')?.getAttribute('content')).toBe(
    'telephone=no, date=no, address=no, email=no',
  );
});
