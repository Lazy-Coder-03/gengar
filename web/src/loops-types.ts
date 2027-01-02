import type { Answer, Model } from './types.ts';

/** When a loop runs. With `self` each run sets the time of the next. */
export type LoopWhen =
  | { kind: 'interval'; minutes: number }
  | {
      kind: 'times';
      timeOfDay: string; // such as `09:00`
      repeat: 'day' | 'week' | 'month';
      weekDays?: number[]; // from 1 for Monday to 7 for Sunday, and only for a week
      monthDay?: number; // from 1 to 31, and only for a month
    }
  | { kind: 'self' };

export type LoopState =
  'deleted' | 'ended' | 'waiting' | 'running' | 'paused' | 'at_limit' | 'due' | 'coming_up';

/** The part of the list that a loop stands in. */
export type LoopPart = 'for_you' | 'coming_up' | 'paused' | 'ended' | 'deleted';

export type RunState = 'running' | 'waiting' | 'ended';

export type RunResult =
  | 'said'
  | 'nothing'
  | 'no_result'
  | 'denied'
  | 'stopped'
  | 'limit'
  | 'failed'
  | 'server_stopped'
  | 'closed';

/** One row of the list. The server writes every line, and the page makes none. */
export type LoopRow = {
  id: string;
  name: string;
  part: LoopPart;
  state: LoopState;
  pauseReason: 'owner' | 'failures' | 'other_text' | null;
  stateLine: string;
  pausedLine: string | null; // under the state of a paused loop whose run waits or goes on
  lastLine: string | null; // the last result, or no run yet. Null while the first run is under way
  costLine: string;
  waitingRunId: string | null; // the run whose command waits
  runningRunId: string | null;
  unreadRunId: string | null; // the run with words that are not read yet
  // True only when `lastLine` is of the run that `unreadRunId` names. A later run, such as one with
  // nothing to say, can be the last one while earlier words are unread.
  isLastLineUnread: boolean;
};

/** In the order of the page. */
export type LoopsList = {
  loops: LoopRow[];
  all: { usedUsd: number; limitUsd: number; line: string };
  zoneLine: string;
};

/** What the owner asks for with the form. */
export type LoopWish = {
  name: string;
  task: string;
  when: LoopWhen;
  model: Model;
  monthLimitUsd: number; // in whole dollars
  lastDay: string; // such as `2027-01-31`
};

/** What the page of one loop shows, and what its form begins with. */
export type Loop = LoopRow &
  LoopWish & {
    monthUsedUsd: number;
    version: number; // goes up with each edit
    madeBesideOtherText: boolean; // set beside text that is not the owner's, and not confirmed
    whenLine: string;
    monthLine: string;
    totalLine: string;
    lastDayLine: string;
    saidLast: { runId: string; timeLine: string; words: string } | null;
  };

export type RunRow = {
  id: string;
  timeLine: string;
  state: RunState;
  result: RunResult | null; // null until it has ended
  resultLine: string;
  costLine: string | null;
};

/** Newest first. `hasMore` says that there are runs before the last of these. */
export type RunsList = { runs: RunRow[]; hasMore: boolean };

/** A run as it is read in the build of a chat. */
export type Run = {
  chatId: string;
  markerLine: string;
  state: RunState;
  result: RunResult | null;
  statusLine: string | null; // null while it goes on, and where the cost stands alone
  costLine: string | null;
};

export type QuietHours = { from: string; to: string } | { off: true };

export type LoopsApi = {
  readLoops(): Promise<Answer<LoopsList>>;
  readLoop(id: string): Promise<Answer<Loop>>;
  /** With a `createId` that is known it gives what was made with it. */
  createLoop(wish: LoopWish & { createId: string }): Promise<Answer<Loop>>;
  /** `version` is that of the loop as the page showed it. */
  changeLoop(id: string, wish: LoopWish & { version: number }): Promise<Answer<Loop>>;
  deleteLoop(id: string): Promise<Answer<Loop>>;
  pauseLoop(id: string): Promise<Answer<Loop>>;
  resumeLoop(id: string): Promise<Answer<Loop>>;
  /** Brings back a loop that has ended or was deleted. */
  setLoopAgain(id: string, wish: LoopWish): Promise<Answer<Loop>>;
  /** The newest 100, or the 100 before the run `before`. */
  readRuns(loopId: string, before?: string): Promise<Answer<RunsList>>;
  readRun(loopId: string, runId: string): Promise<Answer<Run>>;
  stopRun(loopId: string, runId: string): Promise<Answer<undefined>>;
  markRunRead(loopId: string, runId: string): Promise<Answer<undefined>>;
  setLimitForAll(usd: number): Promise<Answer<undefined>>;
  setQuietHours(hours: QuietHours): Promise<Answer<undefined>>;
};
