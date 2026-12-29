import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'messages.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('a sent message keeps its line breaks, to the right and at most 85 % wide', () => {
  const sent = declared('.messages-message[data-role="user"]');
  expect(sent).toContain('white-space: pre-wrap;');
  expect(sent).toContain('margin-left: auto;');
  expect(sent).toContain('max-width: 85%;');
  expect(sent).toContain('overflow-wrap: anywhere;');
});

test('the words of a sent message stand 8 px under its files, and at its top without', () => {
  expect(declared('.messages-words')).toBe(' margin: 0; ');
  expect(declared('.sent-files + .messages-words')).toBe(' margin-top: var(--space-8); ');
});

// A pasted text can hold them, and a card can stand right above or below the message.
test('marks stacked on a letter of a sent message stay in its box', () => {
  const sent = declared('.messages-message[data-role="user"]');
  expect(sent).toContain('clip-path: inset(0 round var(--radius-14));');
});

test('skeletons never move', () => {
  const skeletonRules = stylesheet.match(/[^{}]*messages-skeleton[^{}]*\{[^}]*\}/g) ?? [];
  expect(skeletonRules).toHaveLength(3);
  expect(skeletonRules.join()).not.toMatch(/animation|transition/);
});

test('a message that was just sent fades in and rises from 24 px below', () => {
  expect(declared('.messages-message[data-arrived]')).toContain(
    'animation: messages-arrive var(--motion-arrive);',
  );
  expect(stylesheet).toContain(
    '@keyframes messages-arrive { from { opacity: 0; transform: translateY(var(--space-24)); } }',
  );
});

test('its reply rises 12 px, 80 ms later, and at once with reduced motion', () => {
  const reply = '.messages-message[data-role="assistant"][data-arrived]';
  expect(declared(reply)).toContain(
    'animation: messages-reply-arrive var(--motion-arrive) 80ms backwards;',
  );
  expect(stylesheet).toContain(
    '@keyframes messages-reply-arrive { from { opacity: 0; transform: translateY(var(--space-12)); } }',
  );
  expect(stylesheet).toContain(
    `@media (prefers-reduced-motion: reduce) { ${reply} { animation: none; } }`,
  );
});

test('a message taken back fades out, and is gone soon after that is over', () => {
  expect(declared('.messages-message[data-leaving]')).toContain(
    'animation: messages-leave var(--motion-exit) forwards;',
  );
  expect(stylesheet).toContain('@keyframes messages-leave { to { opacity: 0; } }');
  const component = readFileSync(join(import.meta.dirname, 'use-chat.ts'), 'utf8');
  const tokens = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8');
  const milliseconds = Number(/TAKEN_BACK_MILLISECONDS = (\d+);/.exec(component)?.[1]);
  // The fade starts with the first frame after the timer, which a slow phone draws late.
  expect(tokens).toContain(`--motion-exit: ${milliseconds - 100}ms cubic-bezier`);
});

test('a message taken back gives its room back while it fades', () => {
  const room = '.messages-room:has(> .messages-message[data-leaving])';
  // Its margin and padding would keep their height in a row that cannot get smaller than they are.
  expect(declared(room)).toContain('grid-template-rows: minmax(0, 0fr);');
  expect(declared(room)).toContain('align-items: start;');
  expect(declared(room)).toContain('overflow: hidden;');
  expect(declared(room)).toContain('animation: messages-give-room-back var(--motion-exit);');
  expect(stylesheet).toContain(
    '@keyframes messages-give-room-back { from { grid-template-rows: minmax(0, 1fr); } }',
  );
  // At once where the movement is not wanted, and where it would carry a decision button.
  expect(stylesheet).toContain(
    `@media (prefers-reduced-motion: reduce) { ${room} { animation: none; } }`,
  );
  expect(declared(`.message-list-contents:has(.decision-buttons) ${room}`)).toBe(
    ' animation: none; ',
  );
});

test('a status line fades in without sliding', () => {
  expect(declared('.messages-status, .messages-failure')).toContain(
    'animation: messages-status-fade var(--motion-feedback);',
  );
  expect(stylesheet).toContain('@keyframes messages-status-fade { from { opacity: 0; } }');
});

test('the working line has room above it only below words that are shown', () => {
  expect(declared('.reply-markdown:not(:empty) + .working-line')).toContain(
    'margin-top: var(--space-12);',
  );
  expect(declared('.working-line + .messages-status')).toContain('margin-top: var(--space-8);');
});

test('the live row keeps one height', () => {
  const row = declared('.messages-live-row');
  const workingLine = readFileSync(join(import.meta.dirname, 'working-line.css'), 'utf8');
  expect(row).toContain('height: 1.5rem;');
  expect(workingLine).toContain('height: 1.5rem;');
  expect(row).toContain('margin: 0;');
  for (const rule of ['overflow: hidden;', 'white-space: nowrap;', 'text-overflow: ellipsis;']) {
    expect(row).toContain(rule);
  }
  expect(row).toContain('color: var(--color-text-muted);');
  expect(declared('.messages-live-subject')).toContain('font: var(--font-code);');
});

// The 4 px under the lines hold for the row, the working line and the first word alike.
test('what stands under a step line has no room of its own above it', () => {
  expect(stylesheet).not.toContain('.reply-steps');
});

test("the line about a text that is gone stands close under the chat's sentence, in the muted colour", () => {
  expect(declared('.messages-text-gone')).toBe(
    ' margin: var(--space-4) 0 0; color: var(--color-text-muted); ',
  );
});

test('a failure is in the danger colour, and its sentence wraps beside the mark', () => {
  expect(declared('.messages-failure')).toContain('color: var(--color-danger);');
  const sentence = declared('.messages-failure-sentence');
  expect(sentence).toContain('flex: 1;');
  expect(sentence).toContain('min-width: 0;');
});

test('a failure with nothing above it starts where the other states do', () => {
  expect(declared('.messages-failure:first-child')).toContain('margin-top: 0;');
});

test('a button stands 8 px under its sentence, and is no wider than its words', () => {
  expect(declared('.messages-button')).toBe(
    ' align-self: flex-start; margin-top: var(--space-8); ',
  );
});
