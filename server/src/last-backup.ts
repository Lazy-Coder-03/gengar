import { readFile } from 'node:fs/promises';

/** Two missed nights. After one, the machine may just have been off. */
const LATE_MILLISECONDS = 48 * 60 * 60 * 1000;

export type LastBackup = { isLate: boolean; lastGoodAt: Date | null };

/**
 * Tells whether the nightly backup still works, from the file in which it writes the time of its last
 * good one. Without a path nobody makes backups here, as in development mode, and none is late.
 */
export async function readLastBackup(path: string | undefined, now: Date): Promise<LastBackup> {
  if (path === undefined) return { isLate: false, lastGoodAt: null };
  const lastGoodAt = await timeIn(path);
  if (lastGoodAt === null) return { isLate: true, lastGoodAt };
  const age = now.getTime() - lastGoodAt.getTime();
  // A time from later than now is left by a clock that was ahead, and stops the later backups.
  return { isLate: age > LATE_MILLISECONDS || age < 0, lastGoodAt };
}

async function timeIn(path: string): Promise<Date | null> {
  try {
    const time = new Date((await readFile(path, 'utf8')).trim());
    return Number.isNaN(time.getTime()) ? null : time;
  } catch {
    return null;
  }
}
