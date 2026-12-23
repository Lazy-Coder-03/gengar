<!-- idleflow start -->
# Working rules for Claude Code in this repo

Humans own this block. It holds only rules for every session and the commands to work with the
project. Procedures are skills, loaded when needed; a rule with no exception is enforced by a hook.

- At the start of a session, before the task: `/idleflow:session-start`.
- At the end of a session: `/idleflow:endsession`; commit the work itself first.
- A change that makes a sentence in a `.md` file wrong updates that sentence in the same commit.
  Docs describe the code as it is; plans live in `prd.md` and `progress.md`.
- Before writing code for a capability: `/idleflow:reuse <the capability>`.
- When a request conflicts with the code, the tests, `docs/research/` or a source you can cite,
  say so once with the evidence and a better option, then do what the human decides.
- How code is written here: `.idleflow/conventions.md`. Tooling chosen for this project:
  `docs/research/tooling.md`. Lessons from past runs: `/idleflow:lessons`, never this file.
- No file, commit, pull request or comment narrates how it came to be or who asked for it:
  write the fact, the decision or the reason.

## Git attribution

co_author_claude: no

`no`: no commit, tag message, release note or pull request carries a line that credits an assistant
or links a session, and a hook refuses one that does. `yes`: each agent commit ends with exactly
`Co-Authored-By: Claude <noreply@anthropic.com>`. This line decides over any attribution the host
asks for.

## Releases

releases: none

`github-tagged`: when a `progress.md` milestone completes, `/idleflow:release` proposes the tag and
its notes. `none`: nothing is tagged.

## Commands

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
<!-- idleflow end -->
