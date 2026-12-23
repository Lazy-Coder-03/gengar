import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const pagePort = process.env.IDLEFLOW_PORT;
const serverPort = process.env.GENGAR_PORT ?? '4310';

export default defineConfig({
  plugins: [react()],
  server: {
    port: pagePort === undefined ? undefined : Number(pagePort),
    strictPort: pagePort !== undefined,
    // The object form keeps the browser's `Host`, which the server's login check reads.
    proxy: { '/api': { target: `http://127.0.0.1:${serverPort}` } },
  },
});
