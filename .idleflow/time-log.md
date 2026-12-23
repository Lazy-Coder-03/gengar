# Time log

How long each idleflow task took against its estimate, and why, one row per task, appended by the
retro after each run. The planner reads the latest rows to estimate the next plan from this repo's
own history. Times come from `run.json` (task start to report, epoch seconds); tokens only when the
harness reported them, otherwise `unknown`. Rows are not rewritten afterwards.

| Date | Run | Task | Model | Lines est / actual | Minutes est / actual | Tokens | Why they differ |
|---|---|---|---|---|---|---|---|
| 2026-12-23 | 20261223-213807-agent-server | T1 | opus | 430 / 1180 | 70 / 20 | 169407 | 853 of the 1179 lines are test files, against 430 estimated; one fix round; the first mutation sweep was cut off at 115 s and run again. Minutes ran well under the estimate. |
| 2026-12-23 | 20261223-213807-agent-server | T2 | opus | 900 / 2642 | 150 / 47 | 232654 | 1827 of the 2642 lines are test files, against 900 estimated; the diff limit tripped (split verdict), kept as one task per decisions.md; two fix rounds and one extension in run.json. Minutes ran well under the estimate. |
| 2026-12-24 | 20261224-032627-steps-server | T1 | opus | 420 / 386 | 20 / 5 | 77346 | tests are 231 of the 386 lines; approved at the first review; ran 15 minutes under estimate. |
| 2026-12-24 | 20261224-032627-steps-server | T2 | opus | 400 / 264 | 18 / 14 | 86146 | tests are 179 of the 264 lines; approved at the first review; the summary's text field is named `inputText` as the API review asked. |
| 2026-12-24 | 20261224-032627-steps-server | T3 | opus | 450 / 607 | 20 / 13 | 97974 | tests are 469 of the 607 lines; one fix round, a report-only reject for a test count that was one too high. |
| 2026-12-24 | 20261224-032627-steps-server | T4 | sonnet | 300 / 210 | 12 / 13 | 62589 | tests are 173 of the 210 lines; approved at the first review; one minute over the estimate. |
| 2026-12-24 | 20261224-032627-steps-server | T5 | sonnet | 400 / 290 | 20 / 10 | 109275 | tests are 241 of the 290 lines; one fix round, where the reject was an ownership check that could not run because T5 was not registered with `run.sh own`, not a code fault (gaps.md). |
