-- A row with role 'clear' marks where the chat was cleared: the model is told nothing from before it.
alter table messages
  drop constraint messages_role_check,
  add constraint messages_role_check check (role in ('user', 'assistant', 'clear'));
