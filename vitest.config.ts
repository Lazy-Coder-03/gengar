import { configDefaults, defineConfig } from 'vitest/config';

// These check how long something takes, which files running beside them would lengthen.
const TIMED_SERVER_TESTS = [
  'src/memory-export-timed.test.ts',
  'src/memory-search.test.ts',
  'src/memory-year/loaded-year.test.ts',
];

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
          // One at a time, since they would lengthen each other as well.
          fileParallelism: false,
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
