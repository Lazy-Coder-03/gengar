-- One row per command the server itself decided on. `input` is the call's input without its
-- `description`, which the agent can word differently each time.
create table commands (
  id bigint generated always as identity primary key,
  chat_id bigint not null references chats,
  reply_id bigint not null references messages,
  call_id text not null,
  input jsonb not null,
  command text not null,
  is_sudo boolean not null,
  protected_service text,
  waits_because text check (waits_because in (
    'sudo', 'protected_service', 'delete', 'send', 'asked_by_agent'
  )),
  explanation text,
  status text not null check (status in (
    'waiting', 'allowed', 'denied', 'used', 'always_allowed'
  )),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  used_at timestamptz,
  used_by_reply_id bigint references messages,
  used_by_call_id text,
  -- Nothing here can run a sudo command yet, so none can be allowed.
  check (not is_sudo or status in ('waiting', 'denied')),
  -- An always allowed command never waited, so nobody decided on it by itself.
  check ((waits_because is null) = (status = 'always_allowed')),
  check ((decided_at is null) = (status in ('waiting', 'always_allowed'))),
  check ((used_at is null) = (status in ('waiting', 'allowed', 'denied'))),
  check ((used_at is null) = (used_by_reply_id is null)),
  check ((used_at is null) = (used_by_call_id is null))
);

create index on commands (chat_id);

create table allowed_commands (
  id bigint generated always as identity primary key,
  command text not null,
  created_at timestamptz not null default now(),
  -- Makes `command` unique. The index of a `unique` constraint refuses a text over 2,704 bytes.
  exclude using hash (command with =)
);

-- `call_id` is the model's own id of the call. Calls stored before this column have none.
-- A call is `taken_back` when the model withdrew the message it was in.
alter table tool_calls
  add column call_id text,
  drop constraint tool_calls_status_check,
  add constraint tool_calls_status_check check (
    status in ('running', 'done', 'failed', 'interrupted', 'taken_back')
  );
