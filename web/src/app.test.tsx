import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { App } from './app.tsx';

test('the page shows its name', () => {
  render(<App />);
  expect(screen.getByRole('heading', { name: 'Gengar' })).toBeDefined();
});
