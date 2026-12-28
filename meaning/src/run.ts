import { once } from 'node:events';
import type { Embed } from './model.ts';
import { createMeaningServer } from './server.ts';
import {
  errorKind,
  idleSecondsFrom,
  listenTargetFrom,
  modelDirectoryFrom,
  StartError,
} from './settings.ts';

type LoadModel = (directory: string) => Promise<Embed>;

/** The whole life of the process, from its settings to its end. */
export async function run(loadModel: LoadModel): Promise<void> {
  try {
    await start(loadModel);
  } catch (error) {
    if (!(error instanceof StartError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}

async function start(loadModel: LoadModel): Promise<void> {
  const directory = modelDirectoryFrom(process.env.GENGAR_MEANING_MODEL_DIRECTORY);
  const idleSeconds = idleSecondsFrom(process.env.GENGAR_MEANING_IDLE_SECONDS);
  const target = listenTargetFrom(process.env, process.pid);

  const embed = await loadModel(directory).catch((error) => {
    throw new StartError(`The meaning model could not be loaded (${errorKind(error)})`);
  });

  async function end(reason: string): Promise<void> {
    console.log(`meaning model ended: ${reason}`);
    await stop();
    // A request that still runs has lost its connection, so nobody waits for the rest of its texts.
    process.exit(0);
  }
  const { server, stop } = createMeaningServer({
    embed,
    idleSeconds,
    onIdle: () => end(`no request for ${idleSeconds} seconds`),
  });

  // Nobody but the owner may connect to a socket made here. systemd sets the rights of its own.
  process.umask(0o077);
  server.listen(target);
  try {
    await once(server, 'listening');
  } catch (error) {
    throw new StartError(`The process could not listen on its socket (${errorKind(error)})`);
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => end(signal));
  console.log('meaning model listening');
}
