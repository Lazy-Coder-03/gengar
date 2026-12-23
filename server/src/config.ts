import { isAbsolute } from 'node:path';

const DEFAULT_PORT = 4310;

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
