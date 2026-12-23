# Gengar — product requirements

Humans own this file: edit it freely. The planner reads it at the start of every run and
treats it as the source of truth for scope. It describes the product only; milestones and what
is done live in `progress.md`. The full design is `docs/design.md`; where the two differ, the
design wins.

## Why this exists
One private agent that knows all past chats, holds all the tools, and runs coding sessions. It is used from a web app, mostly on a phone, and stays outside the claude.ai account, so sharing that account never exposes it.

## End users
- Sayantan, the only one — from a phone, asks about anything discussed before, has the agent act through tools, and has it run a coding job from start to finish.

## Must do (v1)
- Chat — done when: a message sent from a phone gets a streamed reply, and a reply keeps running while the page is closed and is complete when it is reopened.
- Saved messages — done when: every message, tool call and coding-session exchange is in Postgres as it happens, with model, effort and cost, and survives `/clear` and compacting.
- Login — done when: a request without a valid Cloudflare Access token is refused.
- Commands, model and effort — done when: `/` lists commands and skills, and a model or effort change applies from the next message.
- Visible work and cost — done when: each step shows as an accordion, and the page shows context used, chat cost, credit used and the share of input read from cache.
- Command approval — done when: safe commands run, risky ones wait for a tap on Allow or Deny, every command is explained in plain words, and all of it is saved.
- Root helper — done when: Gengar's only way to use sudo rights is a helper that runs a fixed read-only list, and anything else needs a tap for that exact command.
- Coding sessions — done when: the agent opens, types into, reads and closes Claude Code sessions through the helper, at most two at once.
- Key separation — done when: coding sessions run as their own Linux user, tests prove they have no route to root or to the Anthropic key, and a session that is not on the subscription login is closed before any work.
- Sessions panel — done when: each session shows its state and chat view, and typed text reaches it word for word with no model call.
- History — done when: imported chats, with secrets stripped, are found by keyword and by meaning.
- Backup — done when: a nightly backup is written and a restore from it has been tested.

## Nice to have (later)
- Terminal view, connectors page, skills page — build step 6, after the first release.

## Will not do
- Soul file, dreams, self-editing code, Telegram, more than one user — outside the design.

## Constraints
- Stack: `.idleflow/conventions.md` "Stack decisions".
- Style: balanced.
- Runs on praho, 8 GB of memory shared with other services.
- The agent is billed to a Console API key with a $200 monthly credit; coding sessions use the Claude subscription.
- Private use only; renamed before anything goes public.

## Open questions
None.
