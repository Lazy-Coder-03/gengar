import type { Pool } from 'pg';
import { z } from 'zod';

/** One save of a chat as it stands now. */
export type MemorySave = {
  id: string;
  replyId: string;
  /** Null when no step of the reply is known to have made the save. */
  toolCallId: string | null;
  memoryId: string;
  /** Null when neither the memory, the answer of the step nor the point of a list holds it. */
  text: string | null;
  isRepeat: boolean;
  leftOut: string[];
  /** The pinned ones first. The text is null when the memory is gone. */
  replaced: { id: string; text: string | null; wasPinned: boolean; isCurrent: boolean }[];
  /** The new memory was pinned because one that it replaced was. */
  tookOverPin: boolean;
  state: 'current' | 'undone' | 'replaced' | 'gone';
  /** Null when nothing replaced the memory, and when what replaced it is gone. */
  replacedByText: string | null;
  /** Whether an undo of this save would succeed. */
  canUndo: boolean;
  isPinned: boolean;
  /** A suggested pin waits for the owner. */
  isPinSuggested: boolean;
};

type SaveRow = Omit<MemorySave, 'canUndo'> & {
  /** The first line of what the step answered, only when the memory is gone. */
  answerLine: string | null;
  /** The text of the point that a meeting saved, only when the memory is gone. */
  pointText: string | null;
  isLatestStep: boolean;
  canBringBackReplaced: boolean;
};

/**
 * The saves of the chat, the oldest first, in one statement, so that they fit together. An undo can
 * be offered on the same conditions that `memory-undo.ts` checks, so a change there changes this too.
 */
export async function readMemorySaves(pool: Pool, chatId: string): Promise<MemorySave[]> {
  const { rows } = await pool.query<SaveRow>(
    `select saves.id, saves.reply_id as "replyId", step.id as "toolCallId",
       saves.memory_id as "memoryId", memories.text,
       case when memories.id is null then split_part(step.result, e'\\n', 1) end as "answerLine",
       case when memories.id is null then (
         select point->>'text'
         from meeting_lists as lists, jsonb_array_elements(lists.points) as point
         where lists.reply_id = saves.reply_id and lists.call_id is not distinct from saves.call_id
           and point->>'id' = saves.point_id
         limit 1
       ) end as "pointText",
       saves.is_repeat as "isRepeat", saves.left_out as "leftOut",
       (select coalesce(json_agg(json_build_object(
            'id', replaced_id::text,
            'text', old.text,
            'wasPinned', replaced_id = any(saves.pinned_replaced_ids),
            'isCurrent', old.id is not null and old.replaced_at is null
          ) order by replaced_id = any(saves.pinned_replaced_ids) desc, replaced_id), '[]')
        from unnest(saves.replaced_ids) as replaced_id
        left join memories as old on old.id = replaced_id) as replaced,
       not saves.is_repeat and cardinality(saves.pinned_replaced_ids) > 0 as "tookOverPin",
       case
         when saves.undone_at is not null then 'undone'
         when memories.id is null then 'gone'
         when memories.replaced_at is not null then 'replaced'
         else 'current'
       end as state,
       replacement.text as "replacedByText",
       coalesce(memories.is_pinned, false) as "isPinned",
       memories.pin_suggested_at is not null and memories.replaced_at is null as "isPinSuggested",
       coalesce(saves.event_id = (
         select max(id) from memory_events
         where memory_id = memories.id and action not in ('pinned', 'unpinned')
       ), false) as "isLatestStep",
       not exists (
         select from unnest(saves.replaced_ids) as replaced_id
         left join memories as old on old.id = replaced_id
         where old.replaced_by is distinct from saves.memory_id
           or old.text in (select text from memories where replaced_at is null)
       ) as "canBringBackReplaced"
     from memory_saves as saves
     left join memories on memories.id = saves.memory_id
     left join memories as replacement on replacement.id = memories.replaced_by
     left join lateral (
       select id, result from tool_calls
       where reply_id = saves.reply_id and call_id = saves.call_id
       order by id limit 1
     ) as step on true
     where saves.chat_id = $1
     order by saves.id`,
    [chatId],
  );
  return rows.map(({ answerLine, pointText, isLatestStep, canBringBackReplaced, ...save }) => ({
    ...save,
    text: save.text ?? pointText ?? textInAnswer(answerLine),
    canUndo: save.state === 'current' && isLatestStep && canBringBackReplaced,
  }));
}

const rememberAnswer = z.object({ memory: z.object({ text: z.string() }) });

/** The text of the memory in the JSON that the tool `remember` answers with. */
function textInAnswer(line: string | null): string | null {
  if (line === null) return null;
  let answer: unknown;
  try {
    answer = JSON.parse(line);
  } catch {
    // A step that failed though the memory was saved has a sentence there.
    return null;
  }
  return rememberAnswer.safeParse(answer).data?.memory.text ?? null;
}
