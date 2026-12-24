# Lessons for this repo

One line per lesson, written by the idleflow retro or with `/idleflow:lessons add`. No agent reads the
whole file: each looks up the lessons for the files it works on (`run.sh lessons <paths>`), so the file
can grow. Prune what stopped being true, and strengthen a lesson that recurs rather than adding a
near-duplicate.

Format: `- [<run-id>] (<scope>) <lesson>  (seen Nx)`. The scope is a comma-separated list of path globs
(`*` and `?` cross folders; a trailing `/**` covers a folder) and area words for a concern no path names.
A line with no scope applies to every change.

<!-- lessons start -->
- [20261223-230211-chat-page] (server/src/**, web/src/**, browser-tests/**) Plan each task with its test files in estimate_lines: tests were 60-72% of the gate total in three server tasks (runs 20261223-211412-save-messages, 20261223-213807-agent-server) and 51-78% in seven web tasks (T3 to T9, run 20261223-230211-chat-page), and totals ran 1.8-2.9x estimate_lines for the server tasks and 1.1-3.8x for the web tasks. T2 of agent-server tripped the diff limit (1500 plus 300 slack) at 2642 lines, and T8 of chat-page came to 3268 lines against 850 estimated, so split a task estimated above about 500 lines.  (seen 3x)
- [20261224-032627-steps-server] (*.test.*) A check that compares the test counts a task report claims with the difference in `vitest list` output between the base and HEAD would have caught 2 review findings (runs 20261223-213807-agent-server, 20261224-032627-steps-server); add it to the repo's gate or lint.  (seen 2x)
- [20261224-052715-file-upload-server] (README.md, server/src/routes.ts) A script that compares the README's route, field, status-code, example and refusal-sentence tables with the code would have caught 5 review findings (runs 20261223-213807-agent-server, 20261224-032627-steps-server, 20261224-052715-file-upload-server); add it to the repo's gate or lint.  (seen 3x)
- [20261224-065332-command-approval-server] (commit messages) A commit-message check (subjects and body lines of at most 72 characters, over `<base sha>..HEAD`) would have caught 5 review findings (runs 20261223-230211-chat-page, 20261224-065332-command-approval-server); add it to the repo's gate or lint.  (seen 2x)
- [20261224-150958-archive-page] (web/src/use-chat*.ts, web/src/drafts*.ts, web/src/archived-notice.ts, web/src/app.tsx, web/src/chat-list*, web/src/chat-menu*) A pending answer can outlive the page memory that names it: a joined text's sendId and the visit's `joined` were lost when the page left or reloaded, so a sent text stayed in the box and went out again (new-look T3-correct F1 and F2, both blocking; chat-page T8-correct F1, major); an archive, put back or Undo whose answer came after the owner left the view, closed the drawer, reopened it or pressed another control was said or shown wrong or not at all (archive-page: 14 checkable findings in six review rounds of T4, T6, T7 and T8, 5 of them major, three rounds rejected). A task that touches drafts or such a control needs an app test for each case that leaves before the answer, reopens, or presses the control that took its place, and expects the words and the control shown; the random-order test does not compare the box with the chat, so it cannot see the draft case.  (seen 3x)
