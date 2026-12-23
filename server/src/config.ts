const DEFAULT_PORT = 4310;

export function portFrom(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`GENGAR_PORT must be a port number, got "${value}"`);
  }
  return port;
}
