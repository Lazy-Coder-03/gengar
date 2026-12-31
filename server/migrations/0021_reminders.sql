-- What the owner wants to be told, once or repeating. No column names a chat, so a reminder outlives
-- the chat it was set in. All that is known of its newest due time stands in the row itself.
create table reminders (
  id bigint generated always as identity primary key,
  words text not null check (char_length(words) between 1 and 200),
  -- `day` and `time_of_day` are the first time as a clock in this zone shows it. A repeat is worked
  -- out from them again and again, so 09:00 stays 09:00 when the zone changes its clocks.
  time_zone text not null default 'Asia/Kolkata',
  day date not null,
  time_of_day time not null check (
    extract(second from time_of_day) = 0 and time_of_day < '24:00'
  ),
  repeat text not null check (repeat in ('none', 'day', 'week', 'month', 'year')),
  -- 1 is Monday and 7 is Sunday.
  week_days smallint[] check (
    cardinality(week_days) between 1 and 7 and week_days <@ '{1,2,3,4,5,6,7}'::smallint[]
  ),
  -- Null once one that does not repeat has come due.
  next_due_at timestamptz,
  -- The newest time that came due. Never cleared, so no time comes due twice.
  due_at timestamptz,
  is_due boolean not null default false,
  is_late boolean not null default false,
  done_at timestamptz,
  -- When its notification is to be sent: at the due time, or at the end of a snooze.
  notify_at timestamptz,
  -- Noted before the request to the push service, so a send that a crash cut off is not repeated.
  send_started_at timestamptz,
  send_result text check (send_result in ('sent', 'no_device', 'not_delivered')),
  paused_at timestamptz,
  -- Done for good or deleted. The row stays for 7 days more.
  ended_at timestamptz,
  -- Made by the page for each new reminder, so one that is sent twice is set once.
  create_id uuid unique,
  made_at timestamptz not null,
  -- The chat it was set in also held text that is not the owner's.
  made_beside_other_text boolean not null default false,
  check ((repeat = 'week') = (week_days is not null)),
  check (repeat <> 'none' or paused_at is null)
);

-- One row, made by the server when it first needs the key pair. The browsers tie each device to the
-- public key, so another pair would make every row of `push_devices` useless.
create table push_settings (
  is_only_row boolean primary key default true check (is_only_row),
  private_key text not null,
  public_key text not null,
  hide_words boolean not null default false
);

-- The browsers that get the notifications, each with what its push service and the sealing need.
create table push_devices (
  id bigint generated always as identity primary key,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  made_at timestamptz not null,
  -- Turned off from another device. The row stays, so the device does not turn itself on again.
  stopped_at timestamptz
);
