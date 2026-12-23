# Failures: storing tool input and output in Postgres

Read on 2026-12-24. Only failures a test can catch.

## Refused characters

- A NUL in tool output makes a `jsonb` write fail, and a run that had completed is marked as an error: https://github.com/aegra/aegra/issues/370
- A PDF fetched as raw bytes put NUL escapes in one stored tool event. Later casts to `jsonb` failed and every new message of that session was blocked: https://github.com/openclaw/openclaw/issues/204052
- NUL and lone surrogates are refused in different ways by `jsonb` and `text`. One such event rolled back the whole run, while the in-memory store used in tests accepted it. Reading a binary file is enough to cause it: https://github.com/jt-mchorse/agent-orchestration-platform/issues/196
- `jsonb` refuses `\u0000` and any surrogate that is not part of a correct pair (vendor-sourced): https://www.postgresql.org/docs/17/datatype-json.html
- `JSON.stringify` writes a lone surrogate as an escape, so it reaches Postgres and is not replaced on the way: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify

## Cutting text

- JavaScript string lengths count UTF-16 code units, so a cut by index can leave half a character: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/length
- Postgres `left` and `length` count characters (vendor-sourced): https://www.postgresql.org/docs/17/functions-string.html
- So a character outside the basic plane counts two in one and one in the other, and a limit or a position taken from one is wrong in the other. This follows from the two sources above.

## Values that change on the way

- `jsonb` keeps neither key order nor duplicate keys; the last value of a duplicate key stays (vendor-sourced): https://www.postgresql.org/docs/17/datatype-json.html
- `JSON.parse` makes `__proto__` an ordinary key: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/parse . Copying such an object key by key with plain assignment loses that key (run on Node, 2026-12-24).

## Reading while writing

- Two selects one after the other can see different data under Read Committed, even in one transaction (vendor-sourced): https://www.postgresql.org/docs/17/transaction-iso.html
- The order of rows in `json_agg` and `jsonb_agg` is unspecified without an `order by` (vendor-sourced): https://www.postgresql.org/docs/17/functions-aggregate.html

unreachable: none
