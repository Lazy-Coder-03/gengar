import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { errorKind } from './refusals.ts';
import type { Account, Login, ReadLogins } from './types.ts';

const ACCOUNTS: Account[] = ['personal', 'work'];
// Nothing in here can end a header, so a login is safe to send in one.
const TOKEN = /^[A-Za-z0-9_]{1,255}$/;

export const readLogins: ReadLogins = (credentialsDirectory) => {
  return ACCOUNTS.flatMap((account) => readLoginsOf(account, credentialsDirectory));
};

function readLoginsOf(account: Account, credentialsDirectory: string): Login[] {
  const fileName = `login-${account}`;
  const lines = readLoginFile(join(credentialsDirectory, fileName), account).split('\n');
  // What follows the last line break is a line only when it holds something.
  if (lines.at(-1) === '') lines.pop();

  const logins: Login[] = [];
  for (const [index, line] of lines.entries()) {
    if (!TOKEN.test(line)) {
      // Only where it is: the line can be a login with a typing error.
      console.warn(`Line ${index + 1} of ${fileName} is not a login and is skipped`);
      continue;
    }
    logins.push({ account, token: line });
  }
  return logins;
}

/** A missing file reads as an empty one: its account has no login. */
function readLoginFile(path: string, account: Account): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    const kind = errorKind(error);
    if (kind === 'ENOENT') {
      console.warn(`The account ${account} has no login file`);
      return '';
    }
    throw new Error(`The file login-${account} could not be read (${kind})`);
  }
}
