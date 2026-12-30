-- The messages of the owner that give no further memory, because the owner deleted or corrected one
-- that came from them. A row holds no text and does not say which memory it was.
create table forgotten_memory_messages (
  -- No foreign key: it would lock the message after the memories, while the delete of a chat locks it
  -- before them. That delete removes these rows itself.
  message_id bigint primary key,
  forgotten_at timestamptz not null
);

alter table memory_events drop constraint memory_events_action_check;
alter table memory_events add constraint memory_events_action_check check (action in (
  'created', 'repeated', 'replaced', 'linked', 'pinned', 'unpinned', 'pin_suggested', 'kept',
  'from_fact', 'corrected'
));
