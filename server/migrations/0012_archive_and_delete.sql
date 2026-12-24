alter table chats add column archived_at timestamptz;

-- Every session the agent had for a chat, written before the session starts. So a delete knows each
-- file the agent wrote, also after a clear or a reply that failed. A row without a chat is a session
-- whose files are still to be removed.
create table chat_sessions (
  session_id text primary key,
  chat_id bigint references chats
);

create index on chat_sessions (chat_id);

insert into chat_sessions (session_id, chat_id)
select session_id, id from chats where session_id is not null
on conflict do nothing;

-- A paid call without a chat belonged to one that was deleted. Its cost still counts.
alter table side_calls
  alter column chat_id drop not null,
  drop constraint side_calls_kind_check,
  add constraint side_calls_kind_check check (kind in ('title', 'explanation', 'reply'));

create index on side_calls (chat_id);
