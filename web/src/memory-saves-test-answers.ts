import type { MemorySave } from './types.ts';

/** A save of the step 4 in the reply 2, unless the test says otherwise. */
export function memorySave(id: string, changes: Partial<MemorySave> = {}): MemorySave {
  return {
    id,
    replyId: '2',
    toolCallId: '4',
    memoryId: `1${id}`,
    text: 'Speaks Welsh',
    isRepeat: false,
    leftOut: [],
    replaced: [],
    tookOverPin: false,
    state: 'current',
    replacedByText: null,
    canUndo: true,
    isPinned: false,
    isPinSuggested: false,
    ...changes,
  };
}
