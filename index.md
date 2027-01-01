# Index

A map of this repository for a reader who has never opened it. The blocks between
`idleflow:generated` and `idleflow:end` markers are written by `run.sh docs` from the repo itself
and checked by `/idleflow:doctor`; edit only the one-line descriptions after the dashes, and
everything outside the markers.

## Start here
- `docs/design.md` — the approved design, the spec for everything here
- `docs/decisions.md` — choices the design leaves open, with reasons
- `prd.md` — what this project is and is not
- `progress.md` — milestones and what has landed
- `.idleflow/conventions.md` — how code is written here

## Layout
<!-- idleflow:generated files -->
- `.github/` — the CI workflow that runs the repo gate on pull requests and on pushes to main
- `.gitignore` — paths git leaves out: dependencies, build output, logs and local env files
- `.idleflow/` — conventions, lessons and the time log for idleflow runs
- `.npmrc` — tells npm to run no install script of a package
- `CHANGELOG.md` — what the owner can do and what no longer goes wrong, by release
- `CLAUDE.md` — working rules and commands for agent sessions
- `README.md` — what the project is, in one paragraph
- `biome.json` — lint and format settings
- `browser-tests/` — the Playwright tests of the page; they run on GitHub Actions
- `code-helper/` — the service that reads the GitHub repos of both accounts, read only
- `deploy/` — the setup script for praho and the files it installs
- `docs/` — design, decisions, research and session notes
- `index.md` — this map
- `meaning/` — the process that turns texts into numbers, so that memories are found by meaning
- `package-lock.json` — exact versions of every installed package
- `package.json` — workspace root: scripts and the shared dev tools
- `playwright.config.ts` — how the browser tests start the server and which screen sizes they use
- `prd.md` — what the project is and is not
- `progress.md` — milestones and the log of sessions and runs
- `scripts/` — the scripts that start and stop the development database, download the meaning model, and compare the token estimate of the memory with the API's own count
- `server/` — the Fastify server: chat store, replies, routes, login and the Agent SDK model
- `tsconfig.base.json` — TypeScript options shared by the workspaces
- `vitest.config.ts` — the Vitest projects that run the tests
- `vocabulary.md` — one term per concept for the docs
- `web/` — the chat page: its parts, their styles and tests
<!-- idleflow:end -->

## Run it
<!-- idleflow:generated commands -->
- `npm ci` — install (package-lock.json)
- `npm run build` — runs `npm run build -w web`
- `npm run check` — runs `npm run lint && npm run types && npm test && npm run build`
- `npm run db:start` — runs `scripts/dev-database.sh start`
- `npm run db:stop` — runs `scripts/dev-database.sh stop`
- `npm run format` — runs `biome check --write .`
- `npm run lint` — runs `biome ci .`
- `npm run start` — runs `exec npm start -w server`
- `npm run test` — runs `vitest run`
- `npm run test:browser` — runs `playwright test`
- `npm run types` — runs `npm run types --workspaces && tsc -p browser-tests`
<!-- idleflow:end -->

## Milestones
<!-- idleflow:generated milestones -->
- M1: Plain chat behind a login: 2/3
- M2: Full chat: 1/3
- M3: Coding sessions: 0/3
- M4: Sessions panel: 0/1
- M5: Memory: 0/2
- M6: After the first release: 0/1
<!-- idleflow:end -->

## Dependencies
<!-- idleflow:generated dependencies -->
- `@biomejs/biome` ^2.6.12 — package.json (dev)
- `@playwright/test` ^1.66.1 — package.json (dev)
- `@types/node` ^24.19.5 — package.json (dev)
- `jsdom` ^31.3.0 — package.json (dev)
- `typescript` ^7.1.2 — package.json (dev)
- `vitest` ^5.1.2 — package.json (dev)
<!-- idleflow:end -->

## Recent runs
<!-- idleflow:generated runs -->
- 2027-01-01 Lazy-Coder-03: run `20261231-233333-reminders`, 12 task(s) merged
- 2026-12-31 Lazy-Coder-03: run `20261231-142855-first-meeting`, 7 task(s) merged
- 2026-12-31 Lazy-Coder-03: run `20261230-043447-memory-map`, 23 task(s) merged
- 2026-12-30 Lazy-Coder-03: run `20261229-123435-memory-page`, 11 task(s) merged
- 2026-12-29 Lazy-Coder-03: run `20261228-111429-memory-server`, 30 task(s) merged
- 2026-12-28 Lazy-Coder-03: run `20261227-234633-code-reading`, 14 task(s) merged
- 2026-12-27 Lazy-Coder-03: run `20261227-153100-code-helper`, 10 task(s) merged
- 2026-12-27 Lazy-Coder-03: run `20261226-212147-files-page`, 14 task(s) merged
- 2026-12-26 Lazy-Coder-03: run `20261226-082422-chat-controls`, 14 task(s) merged
- 2026-12-26 Lazy-Coder-03: run `20261225-210015-always-allow`, 5 task(s) merged
- 2026-12-25 Lazy-Coder-03: run `20261225-102548-step-lines`, 6 task(s) merged
- 2026-12-25 Lazy-Coder-03: run `20261225-071813-reply-time-limit`, 1 task(s) merged
- 2026-12-25 Lazy-Coder-03: run `20261224-102843-steps-and-cards-page`, 8 task(s) merged
- 2026-12-25 Lazy-Coder-03: run `20261224-211121-delete-page`, 7 task(s) merged
- 2026-12-24 Lazy-Coder-03: run `20261224-150958-archive-page`, 8 task(s) merged
- 2026-12-24 Lazy-Coder-03: run `20261224-123005-new-look`, 4 task(s) merged
<!-- idleflow:end -->
