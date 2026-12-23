import { defineConfig } from '@playwright/test';

const port = process.env.IDLEFLOW_PORT ?? '4310';
const address = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'browser-tests',
  // Every test uses the one server and its database.
  workers: 1,
  reporter: 'list',
  use: { baseURL: address, browserName: 'chromium' },
  projects: [
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: 'npm start',
    url: `${address}/healthz`,
    env: {
      GENGAR_DEV_NO_LOGIN: '1',
      GENGAR_PORT: port,
      GENGAR_DEV_REPLY_PAUSE_MILLISECONDS: '600',
    },
  },
});
