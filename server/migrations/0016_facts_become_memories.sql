-- The facts that every new session was told become memories. They came from no message, so they have
-- no source, and the event `from_fact` keeps them when a chat is deleted.

-- The lock comes first: a fact stored between the copy and the drop would be lost.
lock table facts in access exclusive mode;

-- No two current memories have the same text, so of equal facts only the oldest is copied.
with copied as (
  insert into memories (text, kind, subjects, search_words, created_at)
  select text, 'preference', '{}', '', created_at from facts
  where not exists (
    select from facts as older
    where older.text = facts.text
      and (older.created_at, older.id) < (facts.created_at, facts.id)
  )
  order by id
  returning id
)
insert into memory_events (memory_id, action, at)
select id, 'from_fact', now() from copied order by id;

drop table facts;

-- A chat made after 0015 and before the server set the mark can hold other text without it.
update chats set has_other_text = true;
