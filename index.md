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
- `.github/` — (describe)
- `.gitignore` — (describe)
- `.idleflow/` — (describe)
- `CLAUDE.md` — (describe)
- `README.md` — what the project is, in one paragraph
- `biome.json` — (describe)
- `docs/` — design, decisions, research and session notes
- `index.md` — (describe)
- `package-lock.json` — (describe)
- `package.json` — (describe)
- `prd.md` — (describe)
- `progress.md` — (describe)
- `scripts/` — (describe)
- `server/` — (describe)
- `tsconfig.base.json` — (describe)
- `vitest.config.ts` — (describe)
- `vocabulary.md` — (describe)
- `web/` — (describe)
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
- `npm run types` — runs `npm run types --workspaces`
<!-- idleflow:end -->

## Milestones
<!-- idleflow:generated milestones -->
- M1: Plain chat behind a login: 0/3
- M2: Full chat: 0/3
- M3: Coding sessions: 0/3
- M4: Sessions panel: 0/1
- M5: Memory: 0/2
- M6: After the first release: 0/1
<!-- idleflow:end -->

## Dependencies
<!-- idleflow:generated dependencies -->
- `@biomejs/biome` ^2.6.12 — package.json (dev)
- `@types/node` ^24.19.5 — package.json (dev)
- `jsdom` ^31.3.0 — package.json (dev)
- `typescript` ^7.1.2 — package.json (dev)
- `vitest` ^5.1.2 — package.json (dev)
<!-- idleflow:end -->

## Recent runs
<!-- idleflow:generated runs -->
- 2026-12-23 Lazy-Coder-03: run `20261223-211412-save-messages`, 1 task(s) merged
<!-- idleflow:end -->
