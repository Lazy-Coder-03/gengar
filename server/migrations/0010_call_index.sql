-- A read chat looks up the calls of each of its commands. The index is a hash because the call id
-- comes from the model's API, and a B-tree refuses a text over 2,704 bytes.
create index on tool_calls using hash (call_id);
