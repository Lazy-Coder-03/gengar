import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { WorkingLine } from './working-line.tsx';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'working-line.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

const REDUCED = '@media (prefers-reduced-motion: reduce)';
const MOVING = '@media (prefers-reduced-motion: no-preference)';

/** What stands in the braces that follow these words. */
function inBraces(words: string, rules = stylesheet): string {
  const start = rules.indexOf(`${words} {`);
  if (start === -1) return '';
  const open = start + words.length + 1;
  let depth = 0;
  for (let at = open; at < rules.length; at += 1) {
    if (rules[at] === '{') depth += 1;
    if (rules[at] === '}') depth -= 1;
    if (depth === 0) return rules.slice(open + 1, at);
  }
  return '';
}

function parts(container: HTMLElement) {
  return {
    strokes: container.querySelectorAll('.working-line-stroke').length,
    points: container.querySelectorAll('.working-line-point').length,
  };
}

test('the working line is three strokes and a point, and "Working" for a screen reader', () => {
  const { container } = render(<WorkingLine isStill={false} />);
  expect(parts(container)).toEqual({ strokes: 3, points: 1 });
  expect(container.querySelector('.working-line-drawing')?.getAttribute('aria-hidden')).toBe(
    'true',
  );
  expect(container.textContent).toBe('Working');
  expect(container.querySelector('.working-line-word')?.className).toContain('visually-hidden');
  expect(container.querySelector('[data-still]')).toBeNull();
});

test('a still working line has no point and does not say "Working"', () => {
  const { container } = render(<WorkingLine isStill />);
  expect(parts(container)).toEqual({ strokes: 3, points: 0 });
  expect(container.textContent).toBe('');
  expect(container.querySelector('.working-line')?.getAttribute('data-still')).toBe('true');
});

test('a still working line is muted, with its strokes whole', () => {
  expect(inBraces('.working-line[data-still] .working-line-stroke')).toBe(
    ' background: var(--color-text-muted); ',
  );
  expect(inBraces('.working-line-stroke')).not.toMatch(/transform:|opacity|animation/);
});

test('it is 70 px wide and one line of text high, with its parts at their places', () => {
  expect(inBraces('.working-line')).toContain('height: 1.5rem;');
  expect(inBraces('.working-line-drawing')).toContain('width: 70px;');
  expect(inBraces('.working-line-stroke')).toContain('background: var(--color-link);');
  expect(inBraces('.working-line-stroke:nth-child(1)')).toContain('left: 0; width: 16px;');
  expect(inBraces('.working-line-stroke:nth-child(2)')).toContain('left: 24px; width: 10px;');
  expect(inBraces('.working-line-stroke:nth-child(3)')).toContain('left: 42px; width: 20px;');
  expect(inBraces('.working-line-point')).toContain('background: var(--color-point);');
  expect(inBraces('.working-line-point')).toContain('transform: translateX(64px);');
});

test('it moves over the work motion, only while it is not still', () => {
  const moving = inBraces(MOVING);
  const animations = moving.match(/animation: [^;]*;/g) ?? [];
  expect(animations).toEqual([
    'animation: working-line-first var(--motion-work) 80ms infinite backwards;',
    'animation: working-line-second var(--motion-work) 80ms infinite backwards;',
    'animation: working-line-third var(--motion-work) 80ms infinite backwards;',
    'animation: working-line-point var(--motion-work) 80ms infinite backwards;',
  ]);
  expect(moving.match(/\.working-line:not\(\[data-still\]\) /g)).toHaveLength(4);
  expect(stylesheet.replace(moving, '')).not.toContain('animation:');
});

test('with reduced motion "Working" is written beside the line, 12 px away', () => {
  expect(inBraces('.working-line')).toContain('gap: var(--space-12);');
  const word = inBraces('.working-line .working-line-word', inBraces(REDUCED));
  expect(word).toContain('position: static;');
  expect(word).toContain('width: auto;');
  expect(word).toContain('height: auto;');
  expect(word).toContain('clip-path: none;');
  expect(inBraces('.working-line-word')).toContain('color: var(--color-text-muted);');
});

test.each([
  ['working-line-first', ['0%', '18%, 78%']],
  ['working-line-second', ['0%, 24%', '36%, 78%']],
  ['working-line-third', ['0%, 42%', '62%, 78%']],
])('%s grows from its left end, rests and fades out', (name, [unwritten = '', whole = '']) => {
  const keyframes = inBraces(`@keyframes ${name}`);
  expect(inBraces(unwritten, keyframes)).toContain('transform: scaleX(0);');
  expect(inBraces(whole, keyframes)).toContain('opacity: 1; transform: scaleX(1);');
  expect(inBraces('90%, 100%', keyframes)).toContain('opacity: 0; transform: scaleX(1);');
  expect(inBraces('.working-line-stroke')).toContain('transform-origin: left;');
});

test('the point runs ahead of each stroke and comes back unseen', () => {
  const keyframes = inBraces('@keyframes working-line-point');
  const places = [...keyframes.matchAll(/([\d.%, ]+) \{[^}]*translateX\((\d+)px\)/g)].map(
    ([, when, place]) => [when?.trim(), Number(place)],
  );
  expect(places).toEqual([
    ['0%', 2],
    ['18%', 18],
    ['24%', 26],
    ['36%', 36],
    ['42%', 44],
    ['62%, 78%', 64],
    ['90%', 64],
    ['90.01%', 2],
    ['100%', 2],
  ]);
  expect(inBraces('90%', keyframes)).toContain('opacity: 0;');
  expect(inBraces('90.01%', keyframes)).toContain('opacity: 0;');
  expect(inBraces('100%', keyframes)).toContain('opacity: 1;');
});

test('with forced colours the strokes and the point are in the colour of text', () => {
  const forced = inBraces('@media (forced-colors: active)');
  expect(forced).toContain(
    '.working-line .working-line-stroke, .working-line[data-still] .working-line-stroke, .working-line-point {',
  );
  expect(forced).toContain('background: CanvasText;');
});
