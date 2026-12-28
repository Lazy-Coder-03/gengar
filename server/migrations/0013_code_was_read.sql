-- Set before the agent reads code in a chat, and cleared with the chat. While it is set, no command
-- of the chat runs without a decision, because text in the code can have asked for it.
alter table chats add column has_read_code boolean not null default false;

-- `chat_had_read_code` says whether the chat was marked when the command was asked for. Its text can
-- come from the code, and a command can still be allowed after its chat was cleared.
alter table commands
  add column chat_had_read_code boolean not null default false,
  drop constraint commands_waits_because_check,
  add constraint commands_waits_because_check check (waits_because in (
    'sudo', 'protected_service', 'code_was_read', 'delete', 'send', 'asked_by_agent'
  ));
