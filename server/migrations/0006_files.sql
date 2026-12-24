-- A file is stored before the message it goes with is sent. Until then it has no message and no name.
create table files (
  id bigint generated always as identity primary key,
  message_id bigint references messages,
  name text,
  media_type text not null check (media_type in (
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'text/plain'
  )),
  bytes bytea not null,
  created_at timestamptz not null,
  check ((message_id is null) = (name is null))
);

create index on files (message_id);
