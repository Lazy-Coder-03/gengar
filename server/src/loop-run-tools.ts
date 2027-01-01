import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
} from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { errorResult, optional, strictTool, type ToolResult, textResult } from './memory-tools.ts';
import type { LoopRun } from './model.ts';
import { errorKind } from './replies.ts';
import { storedWords, whyWrongWords } from './stored-words.ts';

/** The full names of the tools that only a run of a loop has. */
export const LOOP_RUN_TOOL_NAMES = ['mcp__run__finish'];

const SOONEST_MINUTES = 15;
const LATEST_MINUTES = 10_080;

const KEPT = 'Kept. The run is over: write nothing more.';
const NOT_KEPT =
  'Not saved: the end of the run could not be kept just now. Call the tool once more.';

const FINISH_DESCRIPTION =
  'Ends this run. Call it once, as the last thing you do. With `say` the owner gets these words as a notification; without it the run has nothing to say and the owner is not disturbed. When you call it again, the last call counts.';

const finishInput = z.strictObject({
  say: optional(z.string()).describe(
    'What the owner has to know, in one line of plain text of at most 200 characters. Leave it out when there is nothing',
  ),
  next_in_minutes: optional(z.number()).describe(
    `Only for a loop that paces itself: in how many minutes its next run starts, from ${SOONEST_MINUTES} to ${LATEST_MINUTES}, which is 7 days. Left out, it starts in a day`,
  ),
});

/** The tools of one reply of a run. */
export function createLoopRunTools(onFinish: LoopRun['onFinish']): McpSdkServerConfigWithInstance {
  async function finish(input: z.output<typeof finishInput>): Promise<ToolResult> {
    // A model sometimes fills a member that it does not need with an empty text.
    const say = storedWords(input.say ?? '') || undefined;
    const whyWrong = say && whyWrongWords(say);
    if (whyWrong) return errorResult(whyWrong);
    try {
      await onFinish({ say, nextInMinutes: minutesWithin(input.next_in_minutes) });
    } catch (error) {
      // The SDK would give the model the message, which can hold what the database was told.
      console.error(`The end of a run was not kept (${errorKind(error)})`);
      return errorResult(NOT_KEPT);
    }
    return textResult(KEPT);
  }

  return createSdkMcpServer({
    name: 'run',
    alwaysLoad: true,
    tools: [strictTool('finish', FINISH_DESCRIPTION, finishInput, finish)],
  });
}

function minutesWithin(asked: number | undefined): number | undefined {
  if (asked === undefined) return undefined;
  return Math.min(Math.max(Math.round(asked), SOONEST_MINUTES), LATEST_MINUTES);
}
