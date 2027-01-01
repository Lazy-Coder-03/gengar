# Progress

Where the project is. "Milestones" is the delivery plan; "Log" is newest first, one entry per
working session or idleflow run.

## Milestones

### M1: Plain chat behind a login — a streamed, saved chat works from a phone
- [x] Chat — done when: a message gets a streamed reply that survives closing the page (run 20261223-230211-chat-page)
- [x] Saved messages — done when: every message is in Postgres as it happens (run 20261223-213807-agent-server)
- [ ] Login — done when: a request without a valid Cloudflare Access token is refused

### M2: Full chat — commands, visible work, cost control
- [x] Commands, model and effort — done when: `/` lists commands and a change applies from the next message (run 20261226-082422-chat-controls)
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

## 2027-01-01 — Reminders, with notifications to the phone (run 20261231-233333-reminders, Lazy-Coder-03)

- Landed on main in 28 pull requests, #516 to #565: a reminder is set, changed and deleted in a chat and on the page at `/reminders` (`web/src/reminders-page.tsx`, `web/src/reminder-form.tsx`, `server/src/reminders.ts`, `server/src/reminder-routes.ts`); each due time is claimed once and sent by Web Push to every device with notifications on (`server/src/reminder-schedule.ts`, `server/src/push-sender.ts`, `web/public/service-worker.js`); a reminder that reached no device is told in every chat (`web/src/failed-reminders.ts`); the agent sets, changes and deletes them with five tools (`server/src/reminder-tools.ts`), and the chat shows what it did (`web/src/reminder-line.tsx`). The table is `server/migrations/0021_reminders.sql`.
- It unblocks loops (#115), the next run. Releases 0.7.0, 0.8.0 and 0.9.0 in `CHANGELOG.md` hold the owner's lines. Open: #566 (the caret of the message box, closes #562).
- Checked: `npm run check` exits 0 on `6ad3bac8` (main with #565) in 1,297 s; the 13 browser specs of the plan give 242 passed and 36 skipped by project. No milestone box is ticked, as none describes reminders.
- Not checked: a real push service, a real phone (Safari and its keyboard included), a screen reader, the real model with the tools, the migrations on the live database. Nothing of this is live (#436).
- Next: #566; the issues #558 to #561 and #567, the small points of the reviews; loops (#115). #430, #436 and #293 wait for the owner. The session note: `docs/sessions/s_20270101-1645-lazy-coder-03.md`.

## 2026-12-31 — First meeting, Gengar gets to know its owner (run 20261231-142855-first-meeting, Lazy-Coder-03)

- Landed on main in pull requests #499, #500, #503, #505, #506, #507, #508 and #510: a meeting is a chat marked on the server and opened once (`server/src/meetings.ts`, `server/src/meeting-routes.ts`, `server/migrations/0019_first_meeting.sql`); its point lists (`server/src/meeting-lists.ts`); its agent with `propose_points` and its own instructions (`server/src/meeting-tools.ts`, `server/src/meeting-instructions.ts`); Save as one transaction (`server/src/meeting-saving.ts`); on the page the point list with Kept and Keep, and Save under it (`web/src/point-list.tsx`, `web/src/message-list.tsx`, `web/src/use-meeting.ts`).
- In pull request #511, approved: the row of the first meeting at the foot of the chat list, and Skip (`web/src/skip-question.tsx`, `web/src/use-first-meeting.ts`, `web/src/chat-list.css`). The opening by itself is pull request #512. Issue #113 closes when both are merged; #509 holds the small open points.
- Nothing of this is live on the server (issue #436).
- Not checked: the answers of a real model in a meeting, and the opening against a server that says it is due.
- Next: #511, #512, reminders (#114) and loops (#115). The session note: `docs/sessions/s_20261231-2328-lazy-coder-03.md`.

## 2026-12-31 — The memory map: memories on their own page, as a map and a list, and Export as md (run 20261230-043447-memory-map, Lazy-Coder-03)

- Landed on main, in small pull requests, all 23 tasks: each memory has a page of its own with its history, Correct, Pin and Delete (`web/src/one-memory.tsx`, `web/src/memory-correction.tsx`, `web/src/memory-delete-question.tsx`); the list of all memories and the search over them (`web/src/memory-list.tsx`, `web/src/memory-search.tsx`); the map with its places, its movement and its strip (`web/src/memory-map.tsx`, `web/src/map-movement.ts`, `web/src/map-strip.tsx`).
- Server: reads of all memories and of one with its history (`server/src/memory-reads.ts`), the owner's corrections (`server/src/memory-owner.ts`), a deletion that forgets the source message (`server/src/memory-forgetting.ts`), and the export as Markdown files in one zip (`server/src/memory-export.ts`, `server/src/zip.ts`) with its sheet (`web/src/export-sheet.tsx`).
- The last pull request was #492 (the glide of the dots, T21).
- Checked: `npm run check` passes with 9,868 tests, 1 skipped. Six UI checks were never seen rendered, so the UI is not reviewed by eye for them (`run.sh unseen` lists them; they need a phone).
- Done since: the small points of the map (#486) are on `main` (ae994efb, pull request #496). Next: #350, #113, #114 and #115. #430 and #436 wait for the owner. The session note: `docs/sessions/s_20261231-1306-lazy-coder-03.md`.

## 2026-12-30 — Memory on the page: the remembered line with Undo, and the list before a delete (run 20261229-123435-memory-page, Lazy-Coder-03)

- Landed on main, one pull request per task (#371 to #377, #381, #383, #390): each save shows as a remembered line in the chat, and its Undo takes back exactly that save (`web/src/memory-saves.ts`, `web/src/remembered-line.tsx`, `server/src/memory-undo.ts`). The delete question lists the chat's memories with Keep and reads the list again on confirming (`web/src/chat-memories.tsx`, `web/src/use-chat-deletion.ts`, `server/src/memory-delete.ts`).
- The suggested pin on the line and the saves told to a screen reader (T12) are on `main` (005f5817, pull request #399).
- Beside the run: the cost of side calls (#393) and better lookup (#395) are merged; the nightly backup (#396) and its notice in the chat list (#398) are merged (9d2531c5, 4228deb0).
- Memory is not live yet: the go-live issue for memory and backup is next.
- Done since: the memory map (#112) is on `main` (c132719c, pull request #492). Next: the go-live issue; the first meeting (#113); reminders (#114); loops (#115).
- Checked: `npm run check` passes, 794 s; the browser tests of the line and the delete question pass. Not tried: a real screen reader, a locked phone, Safari on a phone.

## 2026-12-29 — Memory Gengar builds itself, starting empty, server half (run 20261228-111429-memory-server, Lazy-Coder-03)

- Merged to main in pieces, as pull requests from #302 to #369. The memory tables and checks (`server/migrations/0014_memories.sql` to `0016_facts_become_memories.sql`), the save, repeat, replace, join, pin and undo rules (`server/src/memory-save.ts`, `server/src/memory-changes.ts`, `server/src/memory-undo.ts`), search by meaning and by words (`server/src/memory-search.ts`), the meaning model as its own process with its setup on praho (`meaning/`, `deploy/praho/`), the agent's two memory tools and the notes of a reply (`server/src/memory-tools.ts`, `server/src/memory-notes.ts`), the delete that takes a chat's memories (`server/src/memory-delete.ts`), and the test year with its measurement (`server/src/memory-year/`, `docs/research/memory-lookup.md`).
- It unblocks the page half of #111, the next run: the list in the delete question, the "remembered" line and Undo. Done since: that half is on `main` (005f5817, pull request #399).
- Checked: `npm run check` passes, 8,107 tests in 610 s; `deploy/praho/test-here.sh`, sandbox-check and shellcheck pass; the CI job `praho-setup` passes with the real meaning model (first answer 1.0 to 1.5 s, peak 528 MiB of 1024).
- Not reached: 21 of 50 held-out short questions find their memory (target 45), also with a meaning model for Indian languages and new rules, where the model before found 15; the slowest lookup took 353 ms beside other work (target 200). Issue #350 stays open for the rest. No milestone box is ticked: M5 "History" speaks of imported chats, which the design dropped, and M5 "Backup" waits for its first night on praho.
- Next: the go-live. Session note: `docs/sessions/s_20261229-1228-lazy-coder-03.md`.

## 2026-12-28 — Read the code of both GitHub accounts, second half (run 20261227-234633-code-reading, Lazy-Coder-03)

- Landed on `step-3/code-reading`, fourteen tasks merged there: the agent's thirteen code tools and the copies they read (`server/src/code-tools.ts`, `server/src/code-files.ts`, `server/src/code-texts.ts`); a command that waits in a chat that has read code (`server/src/command-gate.ts`, `web/src/use-chat.ts`); the code helper's unit and setup on praho (`deploy/praho/code-helper.sh`, `deploy/praho/gengar-code.service`); and the setup's checks on CI (`.github/workflows/ci.yml`). Merged on GitHub through pull requests #269 to #292.
- It unblocks the second half of #116: the agent lists and reads the repos of both accounts through its own tools. Not tried: the real GitHub API with a login, which waits for issue #293.
- Checked: `npm run check` with the database exits 0 (472 s); the helper's 849 tests pass on the praho Node; `deploy/praho/test-here.sh` and shellcheck pass; the CI job `praho-setup` passed on `main` at 5100add.
- Ticked: nothing. No milestone box describes the code tools. Issue #248 is closed; #116 stays open until the first real use.
- Done since: #111 (memory) is on `main` (005f5817). Next: the memory milestone (M5).

## 2026-12-27 — The code helper, first half of reading the code of both accounts (run 20261227-153100-code-helper, Lazy-Coder-03)

- Landed on the local branch `step-3/code-helper`, ten tasks merged there (T1 to T10): the code helper in `code-helper/`, read only: logins (`code-helper/src/logins.ts`), GitHub asked with GET only (`code-helper/src/github.ts`), git with four subcommands (`code-helper/src/git-runner.ts`), copies on disk (`code-helper/src/copies.ts`, `code-helper/src/copy-store.ts`, `code-helper/src/copy-writer.ts`), the repos of both accounts and the live branch (`code-helper/src/repos.ts`), branches, history, issues and pull requests (`code-helper/src/lookups.ts`), and the helper on its Unix socket with its start and stop (`code-helper/src/requests.ts`, `code-helper/src/main.ts`).
- It unblocks the second half of #116: the agent's tools and the caller in `server/`, which the next run writes against the Interfaces of its plan. The agent's code tools use the helper (ac4510a), and it is not on praho (issue #293).
- Checked: `npm run check` passes with 6,315 tests; the helper's 778 tests pass on Node 26.15.1. Not tried: a real GitHub login, and the unit's limits on praho.
- Found in this run: #235 (a crash of the server can write the API key to a file); `deploy/praho/gengar.service` sets `LimitCORE=1` against it (e859738, pull request #247, merged to `main`). No milestone box is ticked: M3 waits for the agent's tools.
- Done since: the `not_found` row of `code-helper/README.md` says that a repo can have its issues turned off (438416f).
- Done since: the second half of #116 is on `main` (ac4510a).

## 2026-12-27 — The page's half of file and photo upload (run 20261226-212147-files-page, Lazy-Coder-03)

- Landed on `step-2/files-page`, 14 tasks merged there (T2 to T15), so the page half of #13 is whole: the types and requests (`web/src/types.ts`, `web/src/api.ts`); drafts that hold files (`web/src/drafts.ts`); still pictures drawn again before the upload (`web/src/picture.ts`, `web/src/file-words.ts`); uploads one after another (`web/src/uploads.ts`); the rows above the words, `Files` and pasting (`web/src/chosen-files.tsx`, `web/src/ledge.tsx`, `web/src/ledge-controls.tsx`); sent messages with their files and a picture view over the page (`web/src/sent-files.tsx`, `web/src/picture-view.tsx`); two tabs, `Edit and send again` (`web/src/use-chat.ts`, `web/src/messages.tsx`); the name of a chat that began with files alone (`web/src/chat-name.ts`).
- Checked: `npm run check` passes with 5,528 tests; all 15 browser specs pass one at a time in Chrome on phone and desktop (387 checks), none over the 2 GB limit. Not tried: the real API, a real phone, Safari, Firefox, HEIC, a screen reader.
- Not live. GitHub jobs do not start (#143). No milestone box is about uploads.
- Left open: #49 (two tabs can take words put back out of the box), #204 (small points). The fill of a file's row under a finger was not seen in headless Chrome.
- One pull request for each piece, on #218. The last one raises the time limit of the browser job from 10 to 30 minutes, since the specs take 20 minutes here. Done since: files dropped on the page (#219, 306270b) and the refusal of a late clear or compaction (#203, 77727fe).

## 2026-12-26 — The controls of a chat: model and effort, the `/` list, and what the chat costs (run 20261226-082422-chat-controls, Lazy-Coder-03)

- Landed on `step-2/always-allow`, 14 tasks merged there: model and effort in the message box and a sheet that chooses them (`web/src/ledge-controls.tsx`, `web/src/model-sheet.tsx`); the `/` list with clear, compact, context, model and effort (`web/src/command-list.tsx`, `web/src/commands.ts`); context and cost, with the credit read (`web/src/context-sheet.tsx`, `web/src/chat-figures.ts`, `web/src/use-credit.ts`); a question before a change to a model that the chat must read again (`web/src/model-choice.ts`, `docs/decisions.md`); clear and compact with their outcome read after a lost connection (`web/src/use-chat.ts`).
- Checked: `npm run check` passes with 4,880 tests; all 12 browser specs pass on the phone and desktop projects after the last merge (9926a96). The screens were looked at in Chrome only.
- Not live: eight of the fourteen pull requests for #10, #11 and #12 are open (#205 to #212) and none is merged, and CI has not run since billing stopped (#143). Ticked: "Commands, model and effort" under M2.
- Left open: #203 (a late clear or compact request can act a second time), #204; the phone keyboard after the dialogs and the Safari tap guard need a real phone and Safari.
- Done since: the other six pull requests (#213 to #218) are merged to `main`, and the files page's half (#13) is on `main` (3c184f7, pull request #232).

## 2026-12-26 — The strip for waiting commands, Always allow, and the list of always allowed commands (run 20261225-210015-always-allow, Lazy-Coder-03)

- Landed on `step-2/always-allow`, five tasks merged on that branch: the chat read and the decided card's line (`web/src/use-chat.ts`, `web/src/command-card-state.ts`, `server/src/store.ts`); the strip for a waiting command with Show waiting command and Go to latest (`web/src/waiting-strip.tsx`, `web/src/message-list.tsx`); the list of always allowed commands (`web/src/always-allowed-commands.tsx`, `web/src/use-always-allowed-commands.ts`); its way in from the chat list's foot (`web/src/chat-list.tsx`); Always allow on a waiting card in two presses (`web/src/decision-buttons.tsx`, `web/src/command-card.tsx`).
- Checked: `npm run check` passes with 4,339 tests. All nine browser spec files pass in Chrome; one spec that stopped the clock before the list was painted was fixed, and 80 of 80 runs pass.
- Not tried: a real phone, a real screen reader, Safari, Firefox, an Always allow from the page against the real server. One UI check was never seen rendered (a real finger on a real phone), so the UI is not reviewed by eye for it.
- Not live: pull requests #184 to #196 stand on `main`, none merged; GitHub starts no job (#143). Ticked: nothing.
- Left open: #197; #192 is done on this branch (5d131e9, 2c9fc2c; pull request #199, not merged).
- Next: #197; #97 after #96 merges; then #116.

## 2026-12-25 — Step lines and markers in a reply (run 20261225-102548-step-lines, Lazy-Coder-03)

- Landed on `step-2/step-lines`, six pull requests against `main` (#171, #173, #175, #176, #177, #178), none merged: a reply shows its steps as lines between its text and its cards (`web/src/reply.tsx`, `web/src/step-line.tsx`); a press opens a line to its input, result and explanation (`web/src/step-details.tsx`, `web/src/text-block.tsx`); markers for a clear or a compaction (`web/src/marker.tsx`); browser tests in `browser-tests/step-lines.spec.ts`.
- Checked: `npm run check` exit 0 with 3,983 tests after the last merge; all browser tests in the installed Chrome 124 passed, 12 skipped. Not tried: the real API, a real reply, a real screen reader, Safari, Firefox, a real phone.
- Not live: GitHub Actions starts no job (#143). Ticked: nothing.
- Left open: #172 (a command of several lines shows only its first line), #179, and the Result line of a decided card (plan "Not doing").
- Next: merge in the order #164, #163, #169, #171, #173, #175, #176, #177, #178 once #143 is settled; #172; the strip above the message box and Always allow; #96; the notes of #165; the go-live issue after #96; then #116 and #111 to #115.

## 2026-12-25 — A limit for slow replies (run 20261225-071813-reply-time-limit, Lazy-Coder-03)

- Landed on `step-2/reply-time-limit`, not merged yet: a reply that could take the parser too long is plain text before it is parsed (`takesLongToParse` in `web/src/reply-markdown.tsx`, `openingCodeLength` in `web/src/markdown-pieces.ts`). Pull request #169 (#43) stands on `main` alone and conflicts with #164 in `README.md` and `docs/design-system.md`.
- Checked: `npm run check` with 3,610 tests on the task's branch. On #169's own branch types, lint, build, 1,843 web tests and all browser tests in the installed Chrome (67 passed, 5 skipped by screen size).
- Not tried: a real phone, Safari, Firefox. GitHub Actions starts no job (#143).
- Left open: #167 (marks reach a few pixels into the line above), #168 (text of two writing directions in turn).
- Next: merge once #143 is settled; #96; step lines, markers, the waiting strip and the always allowed list; then #116; then #111 to #115.
## 2026-12-25 — The cards of commands in the chat (run 20261224-102843-steps-and-cards-page, Lazy-Coder-03)

- Landed on `step-2/steps-and-cards`, three pull requests, none merged yet: the card of a waiting and of a decided command (#157, `web/src/command-card.tsx`, `web/src/decided-command.tsx`); the explanations, asked for one at a time (#158, `web/src/explanation-line.ts`); the cards in the reply, with browser tests (#164, `web/src/reply.tsx`, `browser-tests/command-card.spec.ts`). Beside the run, on `main`: a command whose marks hide its text is refused (#163, `server/src/command-gate.ts`, `web/src/command-box.tsx`).
- Merge order: the eight of the delete page first, then #157 and #158, then #164. #163 stands alone. Merging waits for GitHub Actions (#143).
- Checked: `npm run check` at the head of T8 passed with 3,551 tests, and at the head of #163 with 2,927. `browser-tests/command-card.spec.ts` passed in the installed Chrome on this machine, 12 of 12; GitHub has not run it.
- Not tried: a real screen reader, Safari, a real phone, the real model.
- Not live, and commands stay off until #96, which needs #163 and #164 first. Ticked: nothing. "Command approval" is done when #96 is merged and live.
- Left open: #153, #155, #156, #161.
- Next: merge once #143 is settled; #96; step lines, markers, the waiting strip and the always allowed list; then #116; then #111 to #115.

## 2026-12-25 — Delete chats, the page (run 2 of 2 for #110) (run 20261224-211121-delete-page, Lazy-Coder-03)

- Landed on `step-2/steps-and-cards`, eight pull requests, none merged yet: the delete question with its press guard (#146, `web/src/delete-question.tsx`); the server's answer to a delete, read by the page (#144, `web/src/api.ts`, `web/src/use-chat-deletion.ts`); a chat that is gone, said in every tab, with no unsent text kept (#145, `web/src/use-chat.ts`, `web/src/messages.tsx`); the list, the menu and the address take a delete (#147, `web/src/chat-menu.tsx`, `web/src/loaded-chats.ts`); another tab's delete reaches the open chat and its moves (#149, `web/src/app.tsx`); Delete in the menu of the open chat, with the fix of #148 (#150, `web/src/app.tsx`, `web/src/chat-menu.tsx`), and #151; Delete from a row of the chat list (#152, `web/src/chat-list.tsx`, `web/src/chat-list-rows.tsx`).
- Merge order: #144, #145, #147, #149, #150, #146, #151, #152. #144 to #147 and #149 to #151 are approved by the project's reviewer; #152 waits for its review. Merging waits for GitHub Actions, which has started no job since 24 December because of a payment or spending limit (#143).
- Checked: `npm run check` at the head of T7 passed with 3,302 tests. `browser-tests/archive-and-delete.spec.ts` passed in the installed Chrome on this machine (23 passed, 5 skipped by screen size); GitHub has not run it on these commits.
- Not tried: a real screen reader, Safari, Firefox, a real phone. The screens were seen in Chrome at phone and desktop size.
- Not live: the live page runs `634ab66`; #123 asks for `9a87e69`. Ticked: nothing, since no milestone box describes delete. Left open: #153 (small points).
- Next: merge once #143 is settled; ask in #123 for the new commit; the command card (run 20261224-102843-steps-and-cards-page, tasks T6 to T8); then #96; then #116; then #111 to #115.

## 2026-12-24 — Archive chats, the page (run 1 of 2 for #110) (run 20261224-150958-archive-page, Lazy-Coder-03)

- Merged to `main`, seven of the eight tasks: chat names by title and a main list without archived chats (#131, `web/src/chat-name.ts`, `web/src/chat-list.tsx`, `web/src/frame.tsx`); the dialog that a chat's menu stands in, with its press guard (#132, `web/src/chat-dialog.tsx`); schemas that migrate side by side (#133, `server/src/migrate.ts`); archive and put back in the list's state (#134, `web/src/loaded-chats.ts`); the Archived view at the foot of the list (#135, `web/src/chat-list.tsx`, `web/src/app.tsx`); the archived notice above the message box (#136, `web/src/archived-notice.ts`); the menu beside the open chat's title (#137, `web/src/chat-menu.tsx`); the menu in each row, with Undo in the row (#138, `web/src/chat-list-rows.tsx`).
- Merged: #140 (commit 9a87e69), put back from the Archived view and rows that close (`web/src/app.tsx`, `browser-tests/archive-and-delete.spec.ts`). All its checks passed.
- Checked: `npm run check` on the run branch passed with 2,881 tests. The browser spec `browser-tests/archive-and-delete.spec.ts` passed on GitHub Actions in #137 and #138.
- Not live: the live page still runs commit `634ab66`. Issue #123 asks for a newer commit to be put live.
- Open: when the drawer is closed and opened again before an answer, the row shows the result and a screen reader is not told. The screens were looked at in Chrome; a real screen reader, Safari and Firefox were not tried.
- Ticked: nothing. No milestone box describes the archive.
- Next: the command card (run 20261224-102843-steps-and-cards-page, tasks T6 to T8), then #96, then #116, then #111 to #115.

## 2026-12-24 — New look and steady text (run 20261224-123005-new-look, Lazy-Coder-03)

- Merged to `main`: the dark violet look and the icon (#122, `web/src/tokens.css`, `web/src/ledge.css`, `web/public/`), and words that flow at an even pace (#125, `web/src/use-paced-text.ts`, `web/src/reply-markdown.tsx`).
- In review: #128, the message in the chat from the press, the working line, the text flow connected, and drafts in two tabs that keep their parts (`web/src/working-line.tsx`, `web/src/use-chat.ts`); and #127, the gliding list and the first tap after a slide (#119, `web/src/message-list.tsx`).
- Measured in Chrome: 290 characters in 25 steps of at most 20, where before there were 5 jumps of up to 59; no frame over 50 ms on a long reply with the processor slowed 4 times. Not tested: Safari, a real phone.
- Issue #123 asks for the look to be put live. A second issue follows once #128 and #127 are merged.
- Open from the reviews: #124 (stars of unfinished bold show for a moment) and #126 (two new chats made at once).
- Ticked: nothing. The older log lines that name the lamp stay as they are.
- Next: the page half of #110 (archive and delete), the command card (run 20261224-102843-steps-and-cards-page, parked, tasks T6 to T8), then #96, then #116.

## 2026-12-24 — Command approval, the server half (#27) (run 20261224-065332-command-approval-server, Lazy-Coder-03)

- Merged to `main`, eight of nine tasks: the command rules (`server/src/command-rules.ts`), the gate before each command (`server/src/command-gate.ts`), waiting commands and approvals used once in the store with migration `0009` (`server/src/store.ts`), Allow as a new reply (`server/src/replies.ts`), the decision and "always allow" routes (`server/src/routes.ts`, `README.md`), the agent's command options and bounded tool calls (`server/src/model.ts`), and the sandbox settings with the CI proof that the key cannot be read in the service unit (`server/src/sandbox.ts`, `deploy/praho/`, `.github/workflows/ci.yml`).
- Not merged: pull request #96 switches the tools on. Until it merges, no command can run. Done since: it is merged (e25e46b).
- Ticked: nothing. "Command approval" also needs the page's cards and each command explained (#28), and both are open.
- Not tested: nothing has run on praho or with the real API (issue #8 holds those checks).
- Next: the page half of #27 (steps as accordions, approval cards in `web/`), then #28, #29, #76 and #97.

## 2026-12-24 — File and photo upload, the server half (#13) (run 20261224-052715-file-upload-server, Lazy-Coder-03)

- Landed on `step-2/file-upload`: the type and size check by bytes (`server/src/file-check.ts`), files kept with their message under migration `0006` (`server/migrations/0006_files.sql`, `server/src/store.ts`), files given to the model before the text (`server/src/model.ts`), upload and read back (`server/src/routes.ts`, `README.md`), and a message that names its files (`server/src/routes.ts`, `server/src/replies.ts`).
- Ticked: nothing. The page half of #13 is in `web/`, which this run left out, and no milestone box is about uploads.
- Nothing is merged to `main`. `npm run check` with the database passed with 474 tests.
- A PDF the API refuses gets its reason from the model's reply, not as a refusal at the upload (`docs/decisions.md`).
- Next: the page half of #13 in `web/`.

## 2026-12-24 — Tool steps from the model to the page's routes (server half of #9) (run 20261224-032627-steps-server, Lazy-Coder-03)

- Landed on `step-2/steps-server`: tool calls from the model (`server/src/model.ts`), their summaries in the store with migration `0003` (`server/src/store.ts`, `server/migrations/0003_tool_call_text.sql`), ordered saves in the reply runner (`server/src/replies.ts`), tool calls in a read chat and one call whole, and steps in development mode with the route for one whole step (`server/src/routes.ts`, `server/src/config.ts`, `server/src/main.ts`, `README.md`).
- Ticked: nothing. The steps on the page are the page half of issue #9, which stays open and waits for the chat page; nothing of the page is on `main`.
- Nothing is merged to `main`. Pull requests #55, #56, #58, #59 and #61 are open in a chain after #54 (issue #39, an earlier run). The final check on the branch passed with 308 tests, database included.
- Not tested: a real agent. Issue #8 holds its checks.
- Next: merge the chain in order, then the page half of #9 once the chat page (pull requests #44 to #48 and #50 to #53) merges. Issues #57 (a database that hangs holds a stop) and #60 (cache headers) are open from the reviews.

## 2026-12-24 — Plain chat page (issue #5) (run 20261223-230211-chat-page, Lazy-Coder-03)

- Landed on `step-1/chat-page` in nine tasks: the page served behind the login with browser tests and their CI job (`server/src/page.ts`, `browser-tests/`, `.github/workflows/ci.yml`); requests, the expired login and the reply stream (`web/src/api.ts`, `web/src/reply-stream.ts`, `web/src/login-ended.ts`); replies as Markdown that runs and loads nothing (`web/src/reply-markdown.tsx`); the message field with Send, Stop and the lamp (`web/src/ledge.tsx`); the frame, chat list and drawer (`web/src/frame.tsx`, `web/src/chat-list.tsx`); messages and the list that scrolls them (`web/src/messages.tsx`, `web/src/message-list.tsx`); the chat state, addresses and kept drafts (`web/src/use-chat.ts`, `web/src/chat-address.ts`, `web/src/drafts.ts`); the whole page (`web/src/app.tsx`).
- Ticked: Chat. The check "a reply runs on while the page is closed" passed in both browser projects in CI on `step-1/page-whole` at `9ef67c2`, with the jobs `check` and `praho-setup`.
- Nothing is merged to `main`. Pull requests #44 to #48 and #50 to #53 are open and none is reviewed yet. #52 needs #51, #53 needs #52, and #50 needs all of them.
- Five UI checks were never seen rendered, so the UI is not reviewed by eye for them. Their list is in the session note.
- Next: the reviews of the pull requests above, and issue #39 (a chat that stays busy when a reply's end cannot be saved; a model that forgets a first message).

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
