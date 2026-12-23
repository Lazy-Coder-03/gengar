# Progress

Where the project is. "Milestones" is the delivery plan; "Log" is newest first, one entry per
working session or idleflow run.

## Milestones

### M1: Plain chat behind a login — a streamed, saved chat works from a phone
- [ ] Chat — done when: a message gets a streamed reply that survives closing the page
- [x] Saved messages — done when: every message is in Postgres as it happens (run 20261223-213807-agent-server)
- [ ] Login — done when: a request without a valid Cloudflare Access token is refused

### M2: Full chat — commands, visible work, cost control
- [ ] Commands, model and effort — done when: `/` lists commands and a change applies from the next message
- [ ] Command approval — done when: risky commands wait for a tap, and every command is explained and saved
- [ ] Visible work and cost — done when: steps are accordions, and context, cost, credit and cache share show

### M3: Coding sessions — the agent runs Claude Code through the helper
- [ ] Coding sessions — done when: the agent opens, types into, reads and closes sessions, at most two at once
- [ ] Root helper — done when: sudo rights need a tap for that exact command, except a fixed read-only list
- [ ] Key separation — done when: tests prove a session has no route to root or to the key

### M4: Sessions panel — sessions are followed and typed into from the page
- [ ] Sessions panel — done when: state and chat view show, and typed text arrives word for word

### M5: Memory — past chats are searchable and backed up
- [ ] History — done when: imported chats are found by keyword and by meaning
- [ ] Backup — done when: a nightly backup is written and a restore has been tested

### M6: After the first release — terminal view, connectors page, skills page
- [ ] Terminal view, connectors page and skills page — done when: each works as `docs/design.md` describes

## Log

<!-- progress start -->
## 2026-12-23 — Agent server: streamed replies that outlive the page (run 20261223-213807-agent-server, Lazy-Coder-03)

- Landed on `step-1/agent`: the Model interface, the Agent SDK wrapper, the scripted model and API key reading (`server/src/model.ts`, `server/src/api-key.ts`); the chat store and migration `0002` (`server/src/store.ts`, `server/migrations/0002_chat_session.sql`); the reply runner (`server/src/replies.ts`); the chat and reply routes with the numbered event stream and the start script (`server/src/routes.ts`, `server/src/main.ts`).
- Ticked: Saved messages. Chat stays open: no reply from the real agent has been produced yet (issue #8), and the chat page is issue #5.
- Nothing is merged to `main`. Pull request #35 (model and key) is open, followed by the chat store, reply runner and routes in a chain; pull requests #30 to #33 are open too.
- The real agent has not been started. Issue #8 holds its checks: the first real reply with an API key confirms which credential the SDK binary picks, what its debug log holds, and what follows a stop.
- Next: issue #5, the plain chat page, which uses these routes.

## 2026-12-23 — project set up

- Readability balanced; docs and lessons in git; no co-author lines; no releases.
- Stack decisions S1 to S8 recorded in `.idleflow/conventions.md`.
- Next: milestone 1.
