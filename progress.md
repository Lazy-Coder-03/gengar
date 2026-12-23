# Progress

Where the project is. "Milestones" is the delivery plan; "Log" is newest first, one entry per
working session or idleflow run.

## Milestones

### M1: Plain chat behind a login — a streamed, saved chat works from a phone
- [ ] Chat — done when: a message gets a streamed reply that survives closing the page
- [ ] Saved messages — done when: every message is in Postgres as it happens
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
## 2026-12-23 — project set up

- Readability balanced; docs and lessons in git; no co-author lines; no releases.
- Stack decisions S1 to S8 recorded in `.idleflow/conventions.md`.
- Next: milestone 1.
