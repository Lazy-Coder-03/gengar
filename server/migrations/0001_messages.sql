create table chats (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now()
);

-- A reply is a message with role 'assistant'. Only replies have a status.
create table messages (
  id bigint generated always as identity primary key,
  chat_id bigint not null references chats,
  role text not null check (role in ('user', 'assistant')),
  text text not null default '',
  status text check (status in ('running', 'done', 'stopped', 'failed', 'interrupted')),
  model text,
  effort text,
  input_tokens integer,
  output_tokens integer,
  cache_read_tokens integer,
  cache_write_tokens integer,
  cost_usd numeric,
  event_count integer not null default 0,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((role = 'assistant') = (status is not null))
);

create table tool_calls (
  id bigint generated always as identity primary key,
  reply_id bigint not null references messages,
  parent_tool_call_id bigint,
  name text not null,
  input jsonb not null,
  result text,
  status text not null check (status in ('running', 'done', 'failed', 'interrupted')),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (reply_id, id),
  -- A nested call belongs to the same reply as its parent.
  foreign key (reply_id, parent_tool_call_id) references tool_calls (reply_id, id)
);

create table reply_events (
  reply_id bigint not null references messages,
  number integer not null check (number >= 1),
  kind text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (reply_id, number)
);
