import type { Pool } from 'pg';
import type { Memory } from './memory.ts';

/** Adds a row as it is given, without the checks of a save. Returns its id. */
export async function insertTestMemory(
  pool: Pool,
  members: Partial<Omit<Memory, 'id'>> & { textVector?: number[]; wordsVector?: number[] } = {},
): Promise<string> {
  const { rows } = await pool.query(
    `insert into memories
       (text, kind, subjects, search_words, ends_on, is_pinned, pin_suggested_at, use_count,
        last_used_at, created_at, replaced_at, replaced_by, text_vector, words_vector)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     returning id`,
    [
      members.text ?? 'Prefers tea to coffee',
      members.kind ?? 'preference',
      members.subjects ?? [],
      members.searchWords ?? '',
      members.endsOn,
      members.isPinned ?? false,
      members.pinSuggestedAt,
      members.useCount ?? 0,
      members.lastUsedAt,
      members.createdAt ?? new Date('2027-01-15T09:00:00Z'),
      members.replacedAt,
      members.replacedBy,
      members.textVector && JSON.stringify(members.textVector),
      members.wordsVector && JSON.stringify(members.wordsVector),
    ],
  );
  return rows[0].id;
}
