import { isAbsolute } from 'node:path';
import type { LoginSettings } from './login-settings.ts';

const DEFAULT_PORT = 4310;
const LONGEST_REPLY_PAUSE_MILLISECONDS = 10_000;

export function portFrom(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`GENGAR_PORT must be a port number, got "${value}"`);
  }
  return port;
}

// The message leaves the value out, because a database URL can hold a password.
export function databaseUrlFrom(value: string | undefined): string {
  if (!value || !/^postgres(ql)?:\/\//.test(value)) {
    throw new Error('GENGAR_DATABASE_URL must be set to a Postgres connection URL');
  }
  return value;
}

export function configDirectoryFrom(value: string | undefined): string {
  if (!value || !isAbsolute(value)) {
    throw new Error('GENGAR_CONFIG_DIRECTORY must be set to an absolute folder path');
  }
  return value;
}

/** How long the scripted model waits before each piece. Only development mode has that model. */
export function replyPauseMillisecondsFrom(
  value: string | undefined,
  loginMode: LoginSettings['mode'],
): number {
  if (value === undefined) return 0;
  if (loginMode !== 'development') {
    throw new Error('GENGAR_DEV_REPLY_PAUSE_MILLISECONDS cannot be used outside development mode');
  }
  if (!/^[0-9]+$/.test(value) || Number(value) > LONGEST_REPLY_PAUSE_MILLISECONDS) {
    throw new Error(
      `GENGAR_DEV_REPLY_PAUSE_MILLISECONDS must be a whole number from 0 to ${LONGEST_REPLY_PAUSE_MILLISECONDS}, got "${value}"`,
    );
  }
  return Number(value);
}

/** Whether the scripted reply has tool calls in it. Only development mode has that model. */
export function replyStepsFrom(
  value: string | undefined,
  loginMode: LoginSettings['mode'],
): boolean {
  if (value === undefined) return false;
  if (loginMode !== 'development') {
    throw new Error('GENGAR_DEV_REPLY_STEPS cannot be used outside development mode');
  }
  if (value !== '1') {
    throw new Error(`GENGAR_DEV_REPLY_STEPS must be 1 or not set, got "${value}"`);
  }
  return true;
}
