-- Which point of a meeting's list became the memory. One step saves many of them, so without it the
-- text of an undone one could not be found in the list. Null for a save of the agent.
alter table memory_saves add column point_id text;
