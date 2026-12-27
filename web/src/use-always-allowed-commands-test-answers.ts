// What the server can answer, for the tests of the always allowed commands.
export const done = { ok: true, value: undefined } as const;
export const noConnection = { ok: false, failure: { kind: 'no-connection' } } as const;
export const loginEnded = { ok: false, failure: { kind: 'login-ended' } } as const;
export const alreadyRemoved = refused(404, 'This always allowed command does not exist');

export function refused(status: number, sentence: string) {
  return { ok: false, failure: { kind: 'refused', status, sentence } } as const;
}
