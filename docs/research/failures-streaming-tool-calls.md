# Failures: streaming an agent's tool calls to a page

Read on 2026-12-24. Only failures a test can catch.

## A call that never ends

- After a reconnect in the middle of a tool call, the completion event was never sent. Readers that pair start and end by id kept an orphan; the maker confirmed the bug (the confirmation is vendor-sourced): https://forum.cursor.com/t/tool-call-completed-event-lost-after-connection-reconnect-in-stream-json-mode/157593
- After an abort in the middle of a call, the history held a call with no result, and the next request was refused: https://github.com/pydantic/pydantic-ai/issues/3461
- State that was streamed but not yet stored was lost when a run was cancelled, so the page and the store disagreed after a reload: https://github.com/langchain-ai/langgraph/issues/5672

## Wrong pairing

- Two calls with one id in a single response both got the first call's result: https://github.com/vercel/ai/issues/22377

## Nested calls

- A subagent's calls showed live and disappeared once the subagent ended: https://github.com/CopilotKit/CopilotKit/issues/3462

## Size of the stream

- Sending the whole accumulated state with every event grew the stream quadratically and ended the process for lack of memory: https://github.com/vercel/ai/issues/25838
- A size limit on a tool's text result did not cover the structured copy of the same result in the same message: https://github.com/anthropics/claude-agent-sdk-typescript/issues/389

## Event numbers

- An `EventSource` keeps the last event id for later events that carry none: https://html.spec.whatwg.org/multipage/server-sent-events.html

unreachable: none
