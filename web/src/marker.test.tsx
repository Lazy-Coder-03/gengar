import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { Marker } from './marker.tsx';

test('a marker is one sentence, and neither a heading nor a message', () => {
  const { container } = render(<Marker sentence="Compacting the chat" />);
  expect(container.innerHTML).toBe('<p class="marker">Compacting the chat</p>');
});
