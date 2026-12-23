# Time log

How long each idleflow task took against its estimate, and why, one row per task, appended by the
retro after each run. The planner reads the latest rows to estimate the next plan from this repo's
own history. Times come from `run.json` (task start to report, epoch seconds); tokens only when the
harness reported them, otherwise `unknown`. Rows are not rewritten afterwards.

| Date | Run | Task | Model | Lines est / actual | Minutes est / actual | Tokens | Why they differ |
|---|---|---|---|---|---|---|---|
| 2026-12-23 | 20261223-213807-agent-server | T1 | opus | 430 / 1180 | 70 / 20 | 169407 | 853 of the 1179 lines are test files, against 430 estimated; one fix round; the first mutation sweep was cut off at 115 s and run again. Minutes ran well under the estimate. |
| 2026-12-23 | 20261223-213807-agent-server | T2 | opus | 900 / 2642 | 150 / 47 | 232654 | 1827 of the 2642 lines are test files, against 900 estimated; the diff limit tripped (split verdict), kept as one task per decisions.md; two fix rounds and one extension in run.json. Minutes ran well under the estimate. |
