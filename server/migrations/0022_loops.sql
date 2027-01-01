-- A task that Gengar repeats by itself. Its state, such as waiting or at its limit, stands in no
-- column: it follows from these, from its runs and from what they cost.
create table loops (
  id bigint generated always as identity primary key,
  name text not null check (char_length(name) between 1 and 80),
  task text not null check (char_length(task) between 1 and 2000),
  -- `interval` has its minutes, `times` the time of day with its repeat, and `self` neither, since
  -- each run sets the time of the next.
  when_kind text not null check (when_kind in ('interval', 'times', 'self')),
  interval_minutes integer check (interval_minutes in (15, 30, 60, 120, 180, 360, 720)),
  time_of_day time check (
    extract(second from time_of_day) = 0 and time_of_day < '24:00'
  ),
  repeat text check (repeat in ('day', 'week', 'month')),
  -- 1 is Monday and 7 is Sunday.
  week_days smallint[] check (
    cardinality(week_days) between 1 and 7 and week_days <@ '{1,2,3,4,5,6,7}'::smallint[]
  ),
  -- A shorter month has it on its last day.
  month_day smallint check (month_day between 1 and 31),
  time_zone text not null default 'Asia/Kolkata',
  model text not null default 'haiku' check (model in ('haiku', 'sonnet', 'opus', 'fable')),
  month_limit_usd integer not null default 5 check (month_limit_usd >= 1),
  -- It ends after this day, as a calendar in its zone shows it.
  last_day date not null,
  next_run_at timestamptz not null,
  paused_at timestamptz,
  pause_reason text check (pause_reason in ('owner', 'failures', 'other_text')),
  ended_at timestamptz,
  -- The row and its runs stay for 7 days more.
  deleted_at timestamptz,
  failed_in_a_row integer not null default 0 check (failed_in_a_row >= 0),
  -- Goes up with each edit, so one that began before another edit is refused.
  version integer not null default 1,
  -- Made by the page for each new loop, so one that is sent twice is made once.
  create_id uuid unique,
  made_at timestamptz not null,
  -- The chat it was made in also held text that is not the owner's.
  made_beside_other_text boolean not null default false,
  -- What the owner is still to be told of it, and when a notification began to tell it.
  tell_kind text check (tell_kind in ('said', 'waits', 'limit', 'ended', 'paused')),
  -- No reference, so a run can be deleted while this still names it.
  tell_run_id bigint,
  told_at timestamptz,
  -- The first day of the month in which a limit was told, so it is told once in each.
  limit_told_for date,
  check ((when_kind = 'interval') = (interval_minutes is not null)),
  check ((when_kind = 'times') = (time_of_day is not null)),
  check ((when_kind = 'times') = (repeat is not null)),
  check ((repeat is not distinct from 'week') = (week_days is not null)),
  check ((repeat is not distinct from 'month') = (month_day is not null)),
  check ((paused_at is null) = (pause_reason is null))
);

-- One go at the task of a loop. What it did and said stands in a chat of its own.
create table loop_runs (
  id bigint generated always as identity primary key,
  loop_id bigint not null references loops,
  -- No cascade: the delete of a chat removes this row itself.
  chat_id bigint not null unique references chats,
  started_at timestamptz not null,
  ended_at timestamptz,
  -- `waiting` is for the owner's answer to a command. No reply runs meanwhile.
  state text not null check (state in ('running', 'waiting', 'ended')),
  result text check (
    result in (
      'said', 'nothing', 'no_result', 'denied', 'stopped', 'limit', 'failed', 'server_stopped',
      'closed'
    )
  ),
  words text check (char_length(words) between 1 and 200),
  read_at timestamptz,
  -- What its reply may still spend. Held back from every other run until its cost is stored.
  reserved_usd numeric check (reserved_usd > 0),
  stop_asked_at timestamptz,
  -- Up to 7 days, for a loop that paces itself.
  next_in_minutes integer check (next_in_minutes between 15 and 10080),
  check ((state = 'ended') = (result is not null)),
  check ((state = 'ended') = (ended_at is not null))
);

-- Two starts at once, or a start while a command waits, can never give a loop a second run.
create unique index one_open_run on loop_runs (loop_id) where state <> 'ended';
create index on loop_runs (loop_id, id);

create table loop_settings (
  is_only_row boolean primary key default true check (is_only_row),
  all_limit_usd integer not null default 50 check (all_limit_usd >= 1)
);

insert into loop_settings default values;

-- Set for the chat of a run, and for no other.
alter table chats add column loop_id bigint references loops;

create index on chats (loop_id);

alter table messages
  -- Counted while the reply runs, for one that ends without the cost the agent gives at its end.
  add column cost_so_far_usd numeric,
  add column cost_is_estimate boolean not null default false;

-- While it is quiet no loop sends a notification. Both are null when there are no quiet hours.
alter table push_settings
  add column quiet_from time default '22:00',
  add column quiet_to time default '07:00',
  add check ((quiet_from is null) = (quiet_to is null)),
  add check (quiet_from <> quiet_to);

-- `loop_run` is what the deleted chat of a run had cost. It still counts for all loops.
alter table side_calls
  drop constraint side_calls_kind_check,
  add constraint side_calls_kind_check check (
    kind in ('title', 'explanation', 'reply', 'loop_run')
  );
