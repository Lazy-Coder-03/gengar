-- An index into the reply's text as a JavaScript string: `text.slice(0, text_position)` came before
-- the call, so the page can show the call in its place.
alter table tool_calls
  add column text_position integer not null default 0;
