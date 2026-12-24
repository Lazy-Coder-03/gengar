-- What a command does, in plain words. One row for each exact text, so a card, a step and the same
-- command in another chat share it.
create table explanations (
  id bigint generated always as identity primary key,
  command text not null,
  explanation text not null,
  created_at timestamptz not null default now(),
  -- Makes `command` unique. The index of a `unique` constraint refuses a text over 2,704 bytes.
  exclude using hash (command with =)
);

-- It was the place for an explanation, and nothing ever wrote one there.
alter table commands drop column explanation;

alter table side_calls
  drop constraint side_calls_kind_check,
  add constraint side_calls_kind_check check (kind in ('title', 'explanation'));
