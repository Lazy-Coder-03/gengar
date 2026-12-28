import type { Pool } from 'pg';
import type { Embedder } from './memory.ts';

// 32 texts of 300 characters can take longer than the wait for the meaning model.
const TEXTS_AT_A_TIME = 4;

type MissingVector = {
  id: string;
  vectorColumn: 'text_vector' | 'words_vector';
  sourceColumn: 'text' | 'search_words';
  source: string;
};

/**
 * Gives each current memory the vectors it lacks, oldest first, until none is missing or the meaning
 * model gives no answer. No database connection is held while the model works.
 */
export async function embedMissing(pool: Pool, embedder: Embedder): Promise<void> {
  let missing = await nextMissing(pool);
  while (missing.length > 0) {
    const vectors = await embedder.embed(
      missing.map(({ source }) => source),
      'passage',
    );
    // With too few, the same rows would be asked for again without end.
    if (vectors === undefined || vectors.length !== missing.length) return;
    for (const [index, { id, vectorColumn, sourceColumn, source }] of missing.entries()) {
      // A row that was filled, changed, replaced or deleted meanwhile is left as it is.
      await pool.query(
        `update memories set ${vectorColumn} = $2
         where id = $1 and replaced_at is null and ${vectorColumn} is null and ${sourceColumn} = $3`,
        [id, JSON.stringify(vectors[index]), source],
      );
    }
    missing = await nextMissing(pool);
  }
}

async function nextMissing(pool: Pool): Promise<MissingVector[]> {
  const { rows } = await pool.query<MissingVector>(
    `select id, vector_column as "vectorColumn", source_column as "sourceColumn", source
     from (
       select id, created_at, 'text_vector' as vector_column, 'text' as source_column,
         text as source
       from memories where replaced_at is null and text_vector is null
       union all
       select id, created_at, 'words_vector', 'search_words', search_words
       from memories where replaced_at is null and words_vector is null and search_words <> ''
     ) as missing
     order by created_at, id, vector_column
     limit ${TEXTS_AT_A_TIME}`,
  );
  return rows;
}
