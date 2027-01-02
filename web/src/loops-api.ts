import {
  ask,
  expectNoBody,
  isBoolean,
  isListOf,
  isString,
  isStringOrNull,
  type Unchecked,
} from './api.ts';
import type {
  Loop,
  LoopPart,
  LoopRow,
  LoopState,
  LoopsApi,
  LoopsList,
  LoopWhen,
  Run,
  RunResult,
  RunRow,
  RunState,
  RunsList,
} from './loops-types.ts';
import { MODELS } from './model-choice.ts';

const PARTS: unknown[] = [
  'for_you',
  'coming_up',
  'paused',
  'ended',
  'deleted',
] satisfies LoopPart[];
const STATES: unknown[] = [
  'deleted',
  'ended',
  'waiting',
  'running',
  'paused',
  'at_limit',
  'due',
  'coming_up',
] satisfies LoopState[];
const PAUSE_REASONS: unknown[] = [
  'owner',
  'failures',
  'other_text',
  null,
] satisfies LoopRow['pauseReason'][];
const RUN_STATES: unknown[] = ['running', 'waiting', 'ended'] satisfies RunState[];
const RUN_RESULTS: unknown[] = [
  'said',
  'nothing',
  'no_result',
  'denied',
  'stopped',
  'limit',
  'failed',
  'server_stopped',
  'closed',
  null,
] satisfies (RunResult | null)[];
const REPEATS: unknown[] = ['day', 'week', 'month'];
const INTERVALS_IN_MINUTES: unknown[] = [15, 30, 60, 120, 180, 360, 720];
type SaidLast = NonNullable<Loop['saidLast']>;

export function createLoopsApi(): LoopsApi {
  return {
    readLoops: () => ask('GET', '/api/loops', loopsList),
    readLoop: (id) => ask('GET', `/api/loops/${id}`, oneLoop),
    createLoop: (wish) => ask('POST', '/api/loops', oneLoop, wish),
    changeLoop: (id, wish) => ask('PUT', `/api/loops/${id}`, oneLoop, wish),
    deleteLoop: (id) => ask('DELETE', `/api/loops/${id}`, oneLoop),
    pauseLoop: (id) => ask('POST', `/api/loops/${id}/pause`, oneLoop),
    resumeLoop: (id) => ask('POST', `/api/loops/${id}/resume`, oneLoop),
    setLoopAgain: (id, wish) => ask('POST', `/api/loops/${id}/set-again`, oneLoop, wish),
    readRuns: (loopId, before) => {
      const from = before === undefined ? '' : `?before=${before}`;
      return ask('GET', `/api/loops/${loopId}/runs${from}`, runsList);
    },
    readRun: (loopId, runId) => ask('GET', `/api/loops/${loopId}/runs/${runId}`, oneRun),
    stopRun: (loopId, runId) =>
      ask('POST', `/api/loops/${loopId}/runs/${runId}/stop`, expectNoBody),
    markRunRead: (loopId, runId) =>
      ask('POST', `/api/loops/${loopId}/runs/${runId}/read`, expectNoBody),
    setLimitForAll: (usd) => ask('PUT', '/api/loops/limit', expectNoBody, { usd }),
    setQuietHours: (hours) => ask('PUT', '/api/push/quiet-hours', expectNoBody, hours),
  };
}

/** One loop that is not as it should be fails the whole answer: a part of a list would mislead. */
function loopsList(text: string): LoopsList {
  const answer = JSON.parse(text);
  const { loops, all, zoneLine } = answer;
  if (!isListOf(loops, isLoopRow) || !isLimitForAll(all) || !isString(zoneLine)) {
    throw new Error('The answer has no loops');
  }
  return answer;
}

function oneLoop(text: string): Loop {
  const { loop } = JSON.parse(text);
  if (!isLoop(loop)) throw new Error('The answer has no loop');
  return loop;
}

function runsList(text: string): RunsList {
  const answer = JSON.parse(text);
  if (!isListOf(answer.runs, isRunRow) || !isBoolean(answer.hasMore)) {
    throw new Error('The answer has no runs');
  }
  return answer;
}

function oneRun(text: string): Run {
  const run = JSON.parse(text);
  if (!isRun(run)) throw new Error('The answer has no run');
  return run;
}

function isLimitForAll(all: Unchecked<LoopsList['all']> | null | undefined): boolean {
  return Number.isFinite(all?.usedUsd) && Number.isFinite(all?.limitUsd) && isString(all?.line);
}

function isLoopRow(row: Unchecked<LoopRow>): boolean {
  // A row of these states offers to open the run.
  if (row?.state === 'waiting' && !isString(row.waitingRunId)) return false;
  if (row?.state === 'running' && !isString(row.runningRunId)) return false;
  return (
    isString(row?.id) &&
    isString(row.name) &&
    PARTS.includes(row.part) &&
    STATES.includes(row.state) &&
    PAUSE_REASONS.includes(row.pauseReason) &&
    isString(row.stateLine) &&
    isStringOrNull(row.pausedLine) &&
    isStringOrNull(row.lastLine) &&
    isString(row.costLine) &&
    isStringOrNull(row.waitingRunId) &&
    isStringOrNull(row.runningRunId) &&
    isStringOrNull(row.unreadRunId) &&
    isBoolean(row.isLastLineUnread)
  );
}

function isLoop(loop: Unchecked<Loop>): boolean {
  return (
    isLoopRow(loop) &&
    isString(loop.task) &&
    isWhen(loop.when as Unchecked<Extract<LoopWhen, { kind: 'times' }>>) &&
    (MODELS as unknown[]).includes(loop.model) &&
    Number.isInteger(loop.monthLimitUsd) &&
    Number.isFinite(loop.monthUsedUsd) &&
    isString(loop.lastDay) &&
    Number.isInteger(loop.version) &&
    isBoolean(loop.madeBesideOtherText) &&
    isString(loop.whenLine) &&
    isString(loop.monthLine) &&
    isString(loop.totalLine) &&
    isString(loop.lastDayLine) &&
    (loop.saidLast === null || isSaidLast(loop.saidLast as Unchecked<SaidLast>))
  );
}

function isWhen(when: { [field: string]: unknown } | null | undefined): boolean {
  if (when?.kind === 'self') return true;
  if (when?.kind === 'interval') return INTERVALS_IN_MINUTES.includes(when.minutes);
  // The form of a week or a month would open with no day chosen.
  if (when?.repeat === 'week' && !(Array.isArray(when.weekDays) && when.weekDays.length > 0)) {
    return false;
  }
  if (when?.repeat === 'month' && when.monthDay === undefined) return false;
  return (
    when?.kind === 'times' &&
    isString(when.timeOfDay) &&
    REPEATS.includes(when.repeat) &&
    (when.weekDays === undefined || isListOf(when.weekDays, Number.isInteger)) &&
    (when.monthDay === undefined || Number.isInteger(when.monthDay))
  );
}

function isSaidLast(said: Unchecked<SaidLast> | undefined): boolean {
  return isString(said?.runId) && isString(said?.timeLine) && isString(said?.words);
}

function isRunRow(row: Unchecked<RunRow>): boolean {
  return (
    isString(row?.id) &&
    isString(row.timeLine) &&
    RUN_STATES.includes(row.state) &&
    RUN_RESULTS.includes(row.result) &&
    hasResultOnceEnded(row) &&
    isString(row.resultLine) &&
    isStringOrNull(row.costLine)
  );
}

function hasResultOnceEnded({ state, result }: Unchecked<Run>): boolean {
  return (state === 'ended') === (result !== null);
}

function isRun(run: Unchecked<Run>): boolean {
  return (
    isString(run?.chatId) &&
    isString(run.markerLine) &&
    RUN_STATES.includes(run.state) &&
    RUN_RESULTS.includes(run.result) &&
    hasResultOnceEnded(run) &&
    isStringOrNull(run.statusLine) &&
    isStringOrNull(run.costLine)
  );
}
