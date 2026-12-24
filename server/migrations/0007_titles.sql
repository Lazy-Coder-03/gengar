alter table chats add column title text;

-- Paid calls beside the replies, so that the credit counts them too.
create table side_calls (
  id bigint generated always as identity primary key,
  chat_id bigint not null references chats,
  kind text not null check (kind in ('title')),
  model text not null,
  cost_usd numeric,
  finished_at timestamptz not null default now()
);
