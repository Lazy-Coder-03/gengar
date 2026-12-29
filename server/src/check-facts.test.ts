import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const SCRIPT = join(import.meta.dirname, '../../scripts/check-facts.ts');

function check(lines: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], {
    input: lines.map((line) => `${line}\n`).join(''),
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
}

const fact = (id: number, text: string) => JSON.stringify({ id, text });

test('facts that can become memories pass', () => {
  const answer = check([fact(1, 'Waters the ferns on Sunday'), fact(2, '🌱'.repeat(300))]);
  expect(answer).toEqual({ status: 0, stdout: '2 facts were checked.\n', stderr: '' });
});

test('each fact that cannot is named by its id and its fault, never by its text', () => {
  const { status, stdout, stderr } = check([
    fact(3, ''),
    fact(4, 'fern '.repeat(60).concat('x')),
    fact(5, 'ferns\u2028and moss'),
    fact(6, 'The password of the greenhouse is marigold-77'),
  ]);
  expect({ status, stderr }).toEqual({ status: 1, stderr: '' });
  expect(stdout.split('\n')).toEqual([
    'Fact 3 is empty.',
    'Fact 4 has 301 characters, 300 are allowed.',
    'Fact 5 has a line break.',
    'Fact 6 may hold a secret (password).',
    '4 facts were checked.',
    '',
  ]);
});

test('no facts at all is not a good answer', () => {
  const { status, stdout } = check([]);
  expect(status).toBe(1);
  expect(stdout).toContain('0 facts were checked.');
});

test('a line that is no fact stops the check and is not shown', () => {
  const { status, stdout, stderr } = check([fact(1, 'Likes moss'), 'ERROR: marigold-77']);
  expect({ status, stdout }).toEqual({ status: 2, stdout: '' });
  expect(stderr).toContain('is not a fact');
  expect(stderr).not.toContain('marigold');
});
