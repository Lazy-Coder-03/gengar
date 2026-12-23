# Progress

Where the project is. "Milestones" is the delivery plan; "Log" is newest first, one entry per
working session or idleflow run.

## Milestones

### M1: Plain chat behind a login — a streamed, saved chat works from a phone
- [x] Chat — done when: a message gets a streamed reply that survives closing the page (run 20261223-230211-chat-page)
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
## 2026-12-24 — Plain chat page (issue #5) (run 20261223-230211-chat-page, Lazy-Coder-03)

- Landed on `step-1/chat-page` in nine tasks: the page served behind the login with browser tests and their CI job (`server/src/page.ts`, `browser-tests/`, `.github/workflows/ci.yml`); requests, the expired login and the reply stream (`web/src/api.ts`, `web/src/reply-stream.ts`, `web/src/login-ended.ts`); replies as Markdown that runs and loads nothing (`web/src/reply-markdown.tsx`); the message field with Send, Stop and the lamp (`web/src/ledge.tsx`); the frame, chat list and drawer (`web/src/frame.tsx`, `web/src/chat-list.tsx`); messages and the list that scrolls them (`web/src/messages.tsx`, `web/src/message-list.tsx`); the chat state, addresses and kept drafts (`web/src/use-chat.ts`, `web/src/chat-address.ts`, `web/src/drafts.ts`); the whole page (`web/src/app.tsx`).
- Ticked: Chat. The check "a reply runs on while the page is closed" passed in both browser projects on CI run 51443365676 (head 1781494, branch `step-1/page-whole`); the job `browser` passed there with `check` and `praho-setup`.
- Nothing is merged to `main`. Pull requests #44 to #48 and #50 to #53 are open and none is reviewed yet. #52 needs #51, #53 needs #52, and #50 needs all of them.
- Five UI checks were never seen rendered, so the UI is not reviewed by eye for them. Their list is in the session note.
- Next: issue #39 (chat stuck busy when a model forgets a first message), then the reviews of the pull requests above.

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
