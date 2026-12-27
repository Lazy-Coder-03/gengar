import { act, render } from '@testing-library/react';
import { memo, useLayoutEffect } from 'react';
import { expect, test, vi } from 'vitest';
import { useSteady } from './use-steady.ts';

type Told = { onPress(from: string): void };

const heard = vi.fn();
const drawn = vi.fn();

const Drawn = memo(function Drawn({ onPress }: Told) {
  drawn();
  return <button type="button" onClick={() => onPress('press')} />;
});

function TellsAtOnce({ onPress, turn }: Told & { turn: number }) {
  useLayoutEffect(() => onPress(`effect ${turn}`), [onPress, turn]);
  return null;
}

function Page({ turn }: { turn: number }) {
  const { onPress } = useSteady({ onPress: (from: string) => heard(turn, from) });
  return (
    <>
      <Drawn onPress={onPress} />
      <TellsAtOnce onPress={onPress} turn={turn} />
    </>
  );
}

test('a steady handler calls the newest one, also from a layout effect below', () => {
  const { container, rerender } = render(<Page turn={1} />);
  rerender(<Page turn={2} />);
  act(() => container.querySelector('button')?.click());
  expect(heard.mock.calls).toEqual([
    [1, 'effect 1'],
    [2, 'effect 2'],
    [2, 'press'],
  ]);
  expect(drawn).toHaveBeenCalledTimes(1);
});
