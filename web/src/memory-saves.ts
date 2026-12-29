import { REMEMBER, type ReadMemories } from './reply-parts.ts';
import type { Api, MemorySave, ToolCall } from './types.ts';

const READ_AGAIN_MILLISECONDS = 3_000;

export const NO_MEMORIES: ReadMemories = { saves: [], unreadStepIds: new Set() };

/**
 * What one stay at a chat has read of the memories it saved. Only the answer to the newest read sent
 * is shown, or a slow one could bring back what was true before an undo.
 */
export function createMemorySaves(
  readMemorySaves: Api['readMemorySaves'],
  showMemories: (memories: ReadMemories) => void,
) {
  let memories = NO_MEMORIES;
  let newestRead = 0;
  let readAgainTimer: ReturnType<typeof setTimeout> | undefined;

  function show(changed: ReadMemories) {
    memories = changed;
    showMemories(changed);
  }

  /**
   * For steps that have ended. Until the newest read has answered or failed, they are not known to
   * have saved nothing. Whoever saw a step end sends that read right after this.
   */
  function awaitSteps(stepIds: string[]) {
    if (stepIds.length === 0) return;
    show({ ...memories, unreadStepIds: new Set([...memories.unreadStepIds, ...stepIds]) });
  }

  /** For an opened chat. In these replies nothing is being saved any more. */
  function noteEndedAtOpening(replyIds: string[]) {
    show({ ...memories, endedAtOpening: new Set(replyIds) });
  }

  /** Tells whether the saves are known now. A read that failed goes out once more by itself. */
  async function read(chatId: string, isSecondTry = false): Promise<boolean> {
    clearTimeout(readAgainTimer);
    newestRead += 1;
    const thisRead = newestRead;
    const answer = await readMemorySaves(chatId);
    if (thisRead !== newestRead) return false;
    // After a failed read the lines stay.
    const saves = answer.ok ? withKnownObjects(answer.value, memories.saves) : memories.saves;
    show({ ...memories, saves, unreadStepIds: NO_MEMORIES.unreadStepIds });
    if (!answer.ok && !isSecondTry) {
      readAgainTimer = setTimeout(read, READ_AGAIN_MILLISECONDS, chatId, true);
    }
    return answer.ok;
  }

  /** The answers still to come are for a chat that is not open any more. */
  function leave() {
    clearTimeout(readAgainTimer);
    newestRead += 1;
  }

  return { awaitSteps, noteEndedAtOpening, read, leave };
}

/** A save that did not change stays the same object, so that its line is not drawn again. */
function withKnownObjects(saves: MemorySave[], known: MemorySave[]): MemorySave[] {
  return saves.map((save) => {
    const before = known.find(({ id }) => id === save.id);
    return before && JSON.stringify(before) === JSON.stringify(save) ? before : save;
  });
}

/** By their ids. One that failed or was cut off may have stored its memory all the same. */
export function endedRememberSteps(toolCalls: ToolCall[]): string[] {
  const ended = toolCalls.filter(({ name, status }) => name === REMEMBER && status !== 'running');
  return ended.map(({ id }) => id);
}
