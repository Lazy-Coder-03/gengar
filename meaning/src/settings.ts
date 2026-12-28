import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/** The start cannot go on. Its message is the one sentence that the process prints. */
export class StartError extends Error {}

/** The files of `deploy/praho/meaning-model-files.txt`. */
export const MODEL_FILES = [
  'onnx/model_quantized.onnx',
  'tokenizer.json',
  'config.json',
  'tokenizer_config.json',
  'special_tokens_map.json',
];
const DEFAULT_IDLE_SECONDS = 600;
const IDLE_SECONDS_LIMIT = 86_400;
// A socket's path has room for 107 bytes on Linux.
const SOCKET_PATH_BYTES_LIMIT = 100;
// systemd hands its first socket over under this number.
const FIRST_HANDED_SOCKET = 3;

export function modelDirectoryFrom(value: string | undefined): string {
  if (!value || !isAbsolute(value)) {
    throw new StartError('GENGAR_MEANING_MODEL_DIRECTORY must be set to an absolute folder path');
  }
  for (const file of MODEL_FILES) {
    if (!isFile(join(value, file))) {
      throw new StartError(`GENGAR_MEANING_MODEL_DIRECTORY lacks the file ${file}`);
    }
  }
  return value;
}

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch (error) {
    throw new StartError(`GENGAR_MEANING_MODEL_DIRECTORY could not be read (${errorKind(error)})`);
  }
}

export function idleSecondsFrom(value: string | undefined): number {
  if (value === undefined) return DEFAULT_IDLE_SECONDS;
  const seconds = Number(value);
  if (!/^[1-9]\d*$/.test(value) || seconds > IDLE_SECONDS_LIMIT) {
    throw new StartError(
      `GENGAR_MEANING_IDLE_SECONDS must be a whole number from 1 to ${IDLE_SECONDS_LIMIT}`,
    );
  }
  return seconds;
}

/** What `listen` takes: the socket that systemd hands to this process, or else a path. */
export function listenTargetFrom(
  environment: NodeJS.ProcessEnv,
  processId: number,
): { fd: number } | { path: string } {
  // The variables pass on to child processes, so systemd names the one process they are meant for.
  if (environment.LISTEN_FDS && environment.LISTEN_PID === String(processId)) {
    if (environment.LISTEN_FDS !== '1') {
      throw new StartError('LISTEN_FDS must be 1, because the process listens on one socket');
    }
    return { fd: FIRST_HANDED_SOCKET };
  }
  const path = environment.GENGAR_MEANING_SOCKET;
  if (!path || !isAbsolute(path) || Buffer.byteLength(path) > SOCKET_PATH_BYTES_LIMIT) {
    throw new StartError(
      `GENGAR_MEANING_SOCKET must be set to an absolute path of at most ${SOCKET_PATH_BYTES_LIMIT} bytes, unless systemd hands over a socket`,
    );
  }
  return { path };
}

/** What a log line may say of an error, whose message can hold a text of the owner. */
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  return 'code' in error && typeof error.code === 'string' ? error.code : error.name;
}
