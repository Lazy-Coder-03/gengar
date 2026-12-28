-- The long-term memory all chats share. Extensions belong to the whole database, while the lock in
-- `migrate.ts` is for one schema, so schemas that migrate side by side wait for each other here.
select pg_advisory_xact_lock(4311);
create extension if not exists vector with schema public;
create extension if not exists pg_trgm with schema public;

-- A `text` never changes after its insert. A change is a new row, and the old one gets `replaced_at`.
-- A memory is current while `replaced_at` is null.
create table memories (
  id bigint generated always as identity primary key,
  -- One line, so a memory cannot look like a second one in a list of them.
  text text not null check (
    char_length(text) between 1 and 300 and text !~ '[\n\v\f\r\u0085\u2028\u2029]'
  ),
  kind text not null check (kind in ('person', 'project', 'preference', 'plan', 'decision')),
  subjects text[] not null check (cardinality(subjects) <= 5),
  search_words text not null,
  ends_on date,
  is_pinned boolean not null default false,
  pin_suggested_at timestamptz,
  use_count integer not null default 0,
  last_used_at timestamptz,
  created_at timestamptz not null,
  replaced_at timestamptz,
  replaced_by bigint references memories on delete set null,
  -- Null until the meaning model has answered for the row.
  text_vector public.vector(384),
  words_vector public.vector(384),
  -- The subjects are named one by one because `array_to_string` is not allowed in a generated column.
  searchable_words tsvector not null generated always as (
    to_tsvector(
      'simple',
      text || ' ' || search_words
        || ' ' || coalesce(subjects[1], '') || ' ' || coalesce(subjects[2], '')
        || ' ' || coalesce(subjects[3], '') || ' ' || coalesce(subjects[4], '')
        || ' ' || coalesce(subjects[5], '')
    )
  ) stored
);

create index on memories using hnsw (text_vector public.vector_cosine_ops)
  where replaced_at is null;
create index on memories using hnsw (words_vector public.vector_cosine_ops)
  where replaced_at is null;
create index on memories using gin (searchable_words);
create index on memories using gin (subjects);
create index on memories using gin (text public.gin_trgm_ops, search_words public.gin_trgm_ops);
-- The delete of a memory looks for the ones it replaced.
create index on memories (replaced_by);

-- The messages of the owner that a memory comes from. The chat and the message have no cascade: the
-- delete of a chat decides which memories go with it, so it removes these rows itself.
create table memory_sources (
  memory_id bigint not null references memories on delete cascade,
  chat_id bigint not null references chats,
  session_id text not null,
  message_id bigint not null references messages,
  added_at timestamptz not null,
  unique (memory_id, message_id)
);

-- The delete of a chat looks for its rows by these.
create index on memory_sources (chat_id);
create index on memory_sources (message_id);

-- What happened to each memory, oldest first by `id`.
create table memory_events (
  id bigint generated always as identity primary key,
  memory_id bigint not null references memories on delete cascade,
  action text not null check (action in (
    'created', 'repeated', 'replaced', 'linked', 'pinned', 'unpinned', 'pin_suggested', 'kept',
    'from_fact'
  )),
  other_memory_ids bigint[] not null default '{}',
  at timestamptz not null
);

create index on memory_events (memory_id);

-- The lower id comes first, so a pair has one row whichever of the two was linked to the other.
create table memory_links (
  memory_id bigint not null references memories on delete cascade,
  linked_memory_id bigint not null references memories on delete cascade,
  primary key (memory_id, linked_memory_id),
  check (memory_id < linked_memory_id)
);

create index on memory_links (linked_memory_id);

-- What a session was given. `memory_id` has no foreign key: the row outlives a deleted memory until
-- the session is told that it is gone.
create table session_memories (
  session_id text not null,
  memory_id bigint not null,
  reply_id bigint not null references messages on delete cascade,
  unique (session_id, memory_id)
);

create index on session_memories (reply_id);
