import { vi } from 'vitest';
import type { Loop, LoopRow, LoopsApi, LoopsList, Run, RunRow } from './loops-types.ts';
import { noConnection } from './memories-api-fake.ts';

/** One that is coming up, unless the test says otherwise. */
export function loopRow(id: string, changes: Partial<LoopRow> = {}): LoopRow {
  return {
    id,
    name: `Free disk space ${id}`,
    part: 'coming_up',
    state: 'coming_up',
    pauseReason: null,
    stateLine: 'Next run Fri 1 Jan 2027, 12:00',
    pausedLine: null,
    lastLine: 'No run yet',
    costLine: '$0.00 of $5.00 this month',
    waitingRunId: null,
    runningRunId: null,
    unreadRunId: null,
    isLastLineUnread: false,
    ...changes,
  };
}

export function loop(id: string, changes: Partial<Loop> = {}): Loop {
  return {
    ...loopRow(id),
    task: 'Say how full the disk is when it is over 80 %.',
    when: { kind: 'interval', minutes: 180 },
    model: 'haiku',
    monthLimitUsd: 5,
    monthUsedUsd: 0,
    lastDay: '2027-01-31',
    version: 1,
    madeBesideOtherText: false,
    whenLine: 'Every 3 hours',
    monthLine: '$0.00 of $5.00',
    totalLine: '$0.00',
    lastDayLine: 'Sun 31 Jan 2027',
    saidLast: null,
    ...changes,
  };
}

export function runRow(id: string, changes: Partial<RunRow> = {}): RunRow {
  return {
    id,
    timeLine: 'Fri 1 Jan 2027, 09:00',
    state: 'ended',
    result: 'nothing',
    resultLine: 'Nothing to say',
    costLine: '$0.01',
    ...changes,
  };
}

export function run(changes: Partial<Run> = {}): Run {
  return {
    chatId: '40',
    markerLine: 'Run of Fri 1 Jan 2027, 09:00',
    state: 'ended',
    result: 'nothing',
    statusLine: 'Nothing to say.',
    costLine: '$0.01',
    ...changes,
  };
}

export function loopsList(loops: LoopRow[]): { ok: true; value: LoopsList } {
  const all = {
    usedUsd: 0,
    limitUsd: 50,
    line: '$0.00 of $50.00 used this month. The next month starts on Mon 1 Feb 2027.',
  };
  return { ok: true, value: { loops, all, zoneLine: 'Times are Kolkata time.' } };
}

/** The server without a loop and out of reach of a press, until the test says what it answers. */
export function createLoopsApiFake() {
  return {
    readLoops: vi.fn<LoopsApi['readLoops']>(async () => loopsList([])),
    readLoop: vi.fn<LoopsApi['readLoop']>(async () => noConnection),
    createLoop: vi.fn<LoopsApi['createLoop']>(async () => noConnection),
    changeLoop: vi.fn<LoopsApi['changeLoop']>(async () => noConnection),
    deleteLoop: vi.fn<LoopsApi['deleteLoop']>(async () => noConnection),
    pauseLoop: vi.fn<LoopsApi['pauseLoop']>(async () => noConnection),
    resumeLoop: vi.fn<LoopsApi['resumeLoop']>(async () => noConnection),
    setLoopAgain: vi.fn<LoopsApi['setLoopAgain']>(async () => noConnection),
    readRuns: vi.fn<LoopsApi['readRuns']>(async () => noConnection),
    readRun: vi.fn<LoopsApi['readRun']>(async () => noConnection),
    stopRun: vi.fn<LoopsApi['stopRun']>(async () => noConnection),
    markRunRead: vi.fn<LoopsApi['markRunRead']>(async () => noConnection),
    setLimitForAll: vi.fn<LoopsApi['setLimitForAll']>(async () => noConnection),
    setQuietHours: vi.fn<LoopsApi['setQuietHours']>(async () => noConnection),
  };
}
