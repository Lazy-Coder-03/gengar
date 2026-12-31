import { isAbsolute } from 'node:path';
import type { CreditSettings } from './credit.ts';
import type { LoginSettings } from './login-settings.ts';
import type { PushMode } from './push-endpoint.ts';

const DEFAULT_PORT = 4310;
const DEFAULT_CREDIT_USD = '200';
const DEFAULT_CREDIT_CYCLE_DAY = '1';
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

export type CodeHelperSettings = { socketPath: string; copiesDirectory: string };

/** Where the agent reads code. Without `GENGAR_CODE_SOCKET` it reads none. */
export function codeFrom(
  environment: Record<string, string | undefined>,
): CodeHelperSettings | undefined {
  const socketPath = environment.GENGAR_CODE_SOCKET;
  if (socketPath === undefined) return undefined;
  if (!isAbsolute(socketPath)) {
    throw new Error('GENGAR_CODE_SOCKET must be an absolute path or not set');
  }
  const copiesDirectory = environment.GENGAR_CODE_COPIES_DIRECTORY;
  if (!copiesDirectory || !isAbsolute(copiesDirectory)) {
    throw new Error(
      'GENGAR_CODE_COPIES_DIRECTORY must be set to an absolute folder path beside GENGAR_CODE_SOCKET',
    );
  }
  return { socketPath, copiesDirectory };
}

/** Where the meaning model answers. Without it memories are found by their words alone. */
export function meaningSocketFrom(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!isAbsolute(value)) {
    throw new Error('GENGAR_MEANING_SOCKET must be an absolute path or not set');
  }
  return value;
}

/** Where the nightly backup writes the time of its last good one. Without it none is expected. */
export function lastBackupPathFrom(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!isAbsolute(value)) {
    throw new Error('GENGAR_LAST_BACKUP_FILE must be an absolute path or not set');
  }
  return value;
}

export function creditSettingsFrom(
  environment: Record<string, string | undefined>,
): CreditSettings {
  const size = environment.GENGAR_CREDIT_USD ?? DEFAULT_CREDIT_USD;
  if (!/^[0-9]{1,6}(\.[0-9]{1,2})?$/.test(size)) {
    throw new Error(`GENGAR_CREDIT_USD must be an amount in dollars, got "${size}"`);
  }
  // Every month has a day 28.
  const day = environment.GENGAR_CREDIT_CYCLE_DAY ?? DEFAULT_CREDIT_CYCLE_DAY;
  if (!/^[0-9]{1,2}$/.test(day) || Number(day) < 1 || Number(day) > 28) {
    throw new Error(`GENGAR_CREDIT_CYCLE_DAY must be a day from 1 to 28, got "${day}"`);
  }
  return { sizeUsd: Number(size), cycleDay: Number(day) };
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

/**
 * Which push services get the notifications. In development mode only a stand-in on this machine
 * does, so no test and no trial can reach a real device.
 */
export function pushModeFrom(
  value: string | undefined,
  loginMode: LoginSettings['mode'],
): PushMode {
  if (loginMode !== 'development') {
    if (value === undefined) return { name: 'access' };
    throw new Error('GENGAR_DEV_PUSH_SERVICE cannot be used outside development mode');
  }
  if (value !== undefined && !isPortOfThisMachine(value)) {
    throw new Error(
      `GENGAR_DEV_PUSH_SERVICE must be http://127.0.0.1:<port> or not set, got "${value}"`,
    );
  }
  return { name: 'development', pushService: value };
}

function isPortOfThisMachine(value: string): boolean {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]/.test(value) || !URL.canParse(value)) return false;
  // An origin has nothing behind its port, and leaves out port 80, which then no endpoint matches.
  return new URL(value).origin === value;
}
