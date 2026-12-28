-- Set before text that the owner did not type can reach the agent in a chat: files and what a command
-- prints. While it is set, a memory is a whole message of the owner, as typed.
alter table chats add column has_other_text boolean not null default false;

-- Nothing recorded so far tells what a chat that already exists holds.
update chats set has_other_text = true;
