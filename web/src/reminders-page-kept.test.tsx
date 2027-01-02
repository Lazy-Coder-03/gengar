import { render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { notDrawnWhileUnseen } from './reminders-page-kept.ts';

const drawn = vi.fn();
const Page = notDrawnWhileUnseen(({ isInSight, words }: { isInSight: boolean; words: string }) => {
  drawn(isInSight, words);
  return <p hidden={!isInSight}>{words}</p>;
});

test('a page out of sight is drawn as it goes and as it comes back, and not in between', () => {
  const { rerender } = render(<Page isInSight={true} words="one" />);
  rerender(<Page isInSight={true} words="two" />);
  rerender(<Page isInSight={false} words="three" />);
  rerender(<Page isInSight={false} words="four" />);
  rerender(<Page isInSight={false} words="five" />);
  rerender(<Page isInSight={true} words="six" />);
  expect(drawn.mock.calls).toEqual([
    [true, 'one'],
    [true, 'two'],
    [false, 'three'],
    [true, 'six'],
  ]);
});
