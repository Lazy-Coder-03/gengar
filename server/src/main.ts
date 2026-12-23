import { buildApp } from './app.ts';
import { portFrom } from './config.ts';
import { loginSettingsFrom } from './login-settings.ts';

const login = loginSettingsFrom(process.env);
if (login.mode === 'development') {
  console.warn('Development mode: there is no login. Only local requests are answered.');
}
const app = buildApp(login);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => app.close());
}

// The tunnel runs on this machine, so nothing else needs to reach the server.
const address = await app.listen({ host: '127.0.0.1', port: portFrom(process.env.GENGAR_PORT) });
console.log(`Listening on ${address}`);
