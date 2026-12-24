# Lessons for this repo

One line per lesson, written by the idleflow retro or with `/idleflow:lessons add`. No agent reads the
whole file: each looks up the lessons for the files it works on (`run.sh lessons <paths>`), so the file
can grow. Prune what stopped being true, and strengthen a lesson that recurs rather than adding a
near-duplicate.

Format: `- [<run-id>] (<scope>) <lesson>  (seen Nx)`. The scope is a comma-separated list of path globs
(`*` and `?` cross folders; a trailing `/**` covers a folder) and area words for a concern no path names.
A line with no scope applies to every change.

<!-- lessons start -->
- [20261223-213807-agent-server] (server/src/**) Plan each server task with its test files in estimate_lines: tests were 60-72% of the gate total in three tasks (runs 20261223-211412-save-messages, 20261223-213807-agent-server), and totals ran 1.8-2.9x estimate_lines. T2 tripped the diff limit (1500 plus 300 slack) at 2642 lines, so split a task estimated above about 500 lines.  (seen 2x)
- [20261224-032627-steps-server] (*.test.*) A check that compares the test counts a task report claims with the difference in `vitest list` output between the base and HEAD would have caught 2 review findings (runs 20261223-213807-agent-server, 20261224-032627-steps-server); add it to the repo's gate or lint.  (seen 2x)
- [20261224-052715-file-upload-server] (README.md, server/src/routes.ts) A script that compares the README's route, field, status-code, example and refusal-sentence tables with the code would have caught 5 review findings (runs 20261223-213807-agent-server, 20261224-032627-steps-server, 20261224-052715-file-upload-server); add it to the repo's gate or lint.  (seen 3x)
