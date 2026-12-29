-- One row for each save that stored a memory or found it there already. It says what the step did, and
-- holds no text of a memory. A save from before this table has no row.
create table memory_saves (
  id bigint generated always as identity primary key,
  -- No cascade: the delete of a chat removes these rows itself.
  chat_id bigint not null references chats,
  reply_id bigint not null references messages,
  -- The model's own id of the call, as `tool_calls.call_id` holds it. No foreign key, because the save
  -- can commit before the row of its step. Null when the agent's program gave none.
  call_id text,
  -- No foreign key: the row outlives the memory.
  memory_id bigint not null,
  -- The last of the `memory_events` that the step wrote for a new memory, or its `replaced` for a
  -- repeat. Null for a repeat that replaced nothing. No foreign key: events go with their memory.
  event_id bigint,
  is_repeat boolean not null,
  replaced_ids bigint[] not null,
  -- Those of `replaced_ids` that were pinned when they were replaced.
  pinned_replaced_ids bigint[] not null,
  -- When the pin of the known memory had been suggested before a repeat.
  pin_suggested_before timestamptz,
  -- The names of the members of the input that were not stored as given.
  left_out text[] not null,
  created_at timestamptz not null,
  undone_at timestamptz
);

create index on memory_saves (chat_id);
create index on memory_saves (memory_id);
-- The delete of a chat looks for its rows by this, and so does the check on each deleted message.
create index on memory_saves (reply_id);
