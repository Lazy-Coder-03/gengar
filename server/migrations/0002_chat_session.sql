-- The totals are running totals of the model's session. A reply's own usage is the difference.
alter table chats
  add column session_id text,
  add column input_tokens bigint not null default 0,
  add column output_tokens bigint not null default 0,
  add column cache_read_tokens bigint not null default 0,
  add column cache_write_tokens bigint not null default 0,
  add column cost_usd numeric not null default 0;

-- The page makes a `send_id` for each message it sends, so a repeated send is recognised.
alter table messages
  add column error text,
  add column send_id text,
  add unique (chat_id, send_id);
