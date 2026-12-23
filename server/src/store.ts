import type { Pool, PoolClient } from 'pg';

type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
};

export type Store = {
  createChat(): Promise<string>;
  startReply(input: {
    chatId: string;
    text: string;
    model: string;
    effort: string;
  }): Promise<{ userMessageId: string; replyId: string }>;
  appendReplyText(replyId: string, text: string): Promise<number>;
  startToolCall(input: {
    replyId: string;
    parentToolCallId?: string;
    name: string;
    input: unknown;
  }): Promise<{ toolCallId: string; eventNumber: number }>;
  finishToolCall(input: {
    toolCallId: string;
    status: 'done' | 'failed';
    result: string;
  }): Promise<number>;
  finishReply(input: {
    replyId: string;
    status: 'done' | 'stopped' | 'failed';
    usage?: Usage;
  }): Promise<number>;
  markRunningRepliesInterrupted(): Promise<number>;
};

export function createStore(pool: Pool): Store {
  return {
    async createChat() {
      const { rows } = await pool.query('insert into chats default values returning id');
      return rows[0].id;
    },

    startReply({ chatId, text, model, effort }) {
      return inTransaction(pool, async (client) => {
        const userMessage = await client.query(
          "insert into messages (chat_id, role, text) values ($1, 'user', $2) returning id",
          [chatId, text],
        );
        const reply = await client.query(
          `insert into messages (chat_id, role, status, model, effort)
           values ($1, 'assistant', 'running', $2, $3) returning id`,
          [chatId, model, effort],
        );
        return { userMessageId: userMessage.rows[0].id, replyId: reply.rows[0].id };
      });
    },

    appendReplyText(replyId, text) {
      return inTransaction(pool, async (client) => {
        const eventNumber = await takeEventNumber(client, replyId);
        await client.query('update messages set text = text || $2 where id = $1', [replyId, text]);
        await insertEvent(client, replyId, eventNumber, 'text', { text });
        return eventNumber;
      });
    },

    startToolCall({ replyId, parentToolCallId = null, name, input }) {
      return inTransaction(pool, async (client) => {
        const eventNumber = await takeEventNumber(client, replyId);
        const toolCall = await client.query(
          `insert into tool_calls (reply_id, parent_tool_call_id, name, input, status)
           values ($1, $2, $3, $4, 'running') returning id`,
          [replyId, parentToolCallId, name, JSON.stringify(input)],
        );
        const toolCallId = toolCall.rows[0].id;
        await insertEvent(client, replyId, eventNumber, 'tool_call_started', {
          tool_call_id: toolCallId,
          parent_tool_call_id: parentToolCallId,
          name,
          input,
        });
        return { toolCallId, eventNumber };
      });
    },

    finishToolCall({ toolCallId, status, result }) {
      return inTransaction(pool, async (client) => {
        // The reply is locked before its tool call, as when a reply ends, so the two cannot deadlock.
        await client.query(
          `select id from messages
           where id = (select reply_id from tool_calls where id = $1) for update`,
          [toolCallId],
        );
        const finished = await client.query(
          `update tool_calls set status = $2, result = $3, finished_at = now()
           where id = $1 and status = 'running' returning reply_id`,
          [toolCallId, status, result],
        );
        if (!finished.rows[0]) {
          const found = await client.query('select status from tool_calls where id = $1', [
            toolCallId,
          ]);
          throw notRunningError(`Tool call ${toolCallId}`, found.rows[0]?.status);
        }
        const replyId = finished.rows[0].reply_id;
        const eventNumber = await takeEventNumber(client, replyId);
        await insertEvent(client, replyId, eventNumber, 'tool_call_finished', {
          tool_call_id: toolCallId,
          status,
        });
        return eventNumber;
      });
    },

    finishReply({ replyId, status, usage }) {
      return inTransaction(pool, async (client) => {
        const eventNumber = await endReply(client, replyId, status);
        if (usage) await saveUsage(client, replyId, usage);
        return eventNumber;
      });
    },

    markRunningRepliesInterrupted() {
      return inTransaction(pool, async (client) => {
        const running = await client.query(
          "select id from messages where status = 'running' order by id",
        );
        for (const { id } of running.rows) await endReply(client, id, 'interrupted');
        return running.rows.length;
      });
    },
  };
}

async function inTransaction<Result>(
  pool: Pool,
  work: (client: PoolClient) => Promise<Result>,
): Promise<Result> {
  const client = await pool.connect();
  // Without a listener a lost connection ends the process. The next query on it fails and is thrown.
  const onConnectionLost = () => {};
  client.on('error', onConnectionLost);
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    client.removeListener('error', onConnectionLost);
    client.release();
    return result;
  } catch (error) {
    // Closing the connection rolls back, even when the connection itself is what failed.
    client.release(true);
    throw error;
  }
}

// Also locks the reply, so its events are written one at a time and it cannot end in between.
async function takeEventNumber(client: PoolClient, replyId: string): Promise<number> {
  const counted = await client.query(
    `update messages set event_count = event_count + 1
     where id = $1 and status = 'running' returning event_count`,
    [replyId],
  );
  if (counted.rows[0]) return counted.rows[0].event_count;
  const found = await client.query(
    "select status from messages where id = $1 and role = 'assistant'",
    [replyId],
  );
  throw notRunningError(`Reply ${replyId}`, found.rows[0]?.status);
}

function notRunningError(subject: string, status: string | undefined): Error {
  if (status === undefined) return new Error(`${subject} does not exist`);
  return new Error(`${subject} is ${status}, only a running one can change`);
}

async function insertEvent(
  client: PoolClient,
  replyId: string,
  number: number,
  kind: 'text' | 'tool_call_started' | 'tool_call_finished' | 'finished',
  payload: object,
): Promise<void> {
  await client.query(
    'insert into reply_events (reply_id, number, kind, payload) values ($1, $2, $3, $4)',
    [replyId, number, kind, JSON.stringify(payload)],
  );
}

async function endReply(
  client: PoolClient,
  replyId: string,
  status: 'done' | 'stopped' | 'failed' | 'interrupted',
): Promise<number> {
  const eventNumber = await takeEventNumber(client, replyId);
  await client.query('update messages set status = $2, finished_at = now() where id = $1', [
    replyId,
    status,
  ]);
  await client.query(
    `update tool_calls set status = 'interrupted', finished_at = now()
     where reply_id = $1 and status = 'running'`,
    [replyId],
  );
  await insertEvent(client, replyId, eventNumber, 'finished', { status });
  return eventNumber;
}

async function saveUsage(client: PoolClient, replyId: string, usage: Usage): Promise<void> {
  await client.query(
    `update messages set input_tokens = $2, output_tokens = $3, cache_read_tokens = $4,
       cache_write_tokens = $5, cost_usd = $6
     where id = $1`,
    [
      replyId,
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadTokens,
      usage.cacheWriteTokens,
      usage.costUsd,
    ],
  );
}
