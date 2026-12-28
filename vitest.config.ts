import { configDefaults, defineConfig } from 'vitest/config';

// These check how long something takes, which the files running beside them would lengthen.
const TIMED_SERVER_TESTS = ['src/memory-search.test.ts'];

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'code-helper',
          root: 'code-helper',
          include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'meaning',
          root: 'meaning',
          include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'server',
          root: 'server',
          include: ['src/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ...TIMED_SERVER_TESTS],
        },
      },
      {
        test: {
          name: 'server-timed',
          root: 'server',
          include: TIMED_SERVER_TESTS,
          // Runs once all other projects have ended.
          sequence: { groupOrder: 1 },
        },
      },
      {
        test: {
          name: 'web',
          root: 'web',
          include: ['src/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          setupFiles: ['src/test-setup.ts'],
        },
      },
    ],
  },
});
