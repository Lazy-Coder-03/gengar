-- Set before the agent reads code in a chat, and cleared with the chat. While it is set, no command
-- of the chat runs without a decision, because text in the code can have asked for it.
alter table chats add column has_read_code boolean not null default false;

alter table commands
  drop constraint commands_waits_because_check,
  add constraint commands_waits_because_check check (waits_because in (
    'sudo', 'protected_service', 'code_was_read', 'delete', 'send', 'asked_by_agent'
  ));
