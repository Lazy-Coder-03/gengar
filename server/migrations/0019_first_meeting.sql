-- A meeting is a chat in which Gengar gets to know the owner. It is finished once its list of points
-- is saved, and at most one is not finished yet.
alter table chats
  add column is_first_meeting boolean not null default false,
  add column meeting_finished_at timestamptz;

create unique index one_unfinished_meeting on chats (is_first_meeting)
  where is_first_meeting and meeting_finished_at is null;

-- One row, which outlives every chat. The first meeting opens by itself while `opened_at` is null, so
-- the delete of its chat does not open it again.
create table first_meeting (
  is_only_row boolean primary key default true check (is_only_row),
  opened_at timestamptz
);

insert into first_meeting default values;

-- What Gengar understood in a meeting, for the owner to confirm. The current list of a chat is its
-- newest row, while that one is not saved.
create table meeting_lists (
  id bigint generated always as identity primary key,
  -- No cascade: the delete of a chat removes these rows itself.
  chat_id bigint not null references chats,
  reply_id bigint not null references messages,
  -- The model's own id of the call. Null when the agent's program gave none.
  call_id text,
  session_id text not null,
  -- Never changed after the insert, so what the owner saw is what is saved. Each point is { id, text,
  -- kind, subjects, searchWords, replaces, suggestPin, sourceMessageId }.
  points jsonb not null,
  created_at timestamptz not null,
  saved_at timestamptz,
  saved_count integer
);

create index on meeting_lists (chat_id);
-- The delete of a chat looks for its rows by this, and so does the check on each deleted message.
create index on meeting_lists (reply_id);
