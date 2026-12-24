# Time log

How long each idleflow task took against its estimate, and why, one row per task, appended by the
retro after each run. The planner reads the latest rows to estimate the next plan from this repo's
own history. Times come from `run.json` (task start to report, epoch seconds); tokens only when the
harness reported them, otherwise `unknown`. Rows are not rewritten afterwards.

| Date | Run | Task | Model | Lines est / actual | Minutes est / actual | Tokens | Why they differ |
|---|---|---|---|---|---|---|---|
| 2026-12-23 | 20261223-213807-agent-server | T1 | opus | 430 / 1180 | 70 / 20 | 169407 | 853 of the 1179 lines are test files, against 430 estimated; one fix round; the first mutation sweep was cut off at 115 s and run again. Minutes ran well under the estimate. |
| 2026-12-23 | 20261223-213807-agent-server | T2 | opus | 900 / 2642 | 150 / 47 | 232654 | 1827 of the 2642 lines are test files, against 900 estimated; the diff limit tripped (split verdict), kept as one task per decisions.md; two fix rounds and one extension in run.json. Minutes ran well under the estimate. |
| 2026-12-23 | 20261223-230211-chat-page | T1 | sonnet | 330 / 344 | 20 / 2 | 72512 | 77 of its 350 diff lines are tests (22%); one fix round, the commit bodies over 72 characters (T1-conform.1 F1); minutes count to the first report only. |
| 2026-12-23 | 20261223-230211-chat-page | T2 | opus | 810 / 474 | 45 / 8 | 134979 | 295 lines excluded from the gate total (excluded_total); no fix round; three lines of web-serving code in main.ts have no local test (report deviation). |
| 2026-12-23 | 20261223-230211-chat-page | T3 | opus | 900 / 1039 | 45 / 22 | 100536 | 806 of 1039 lines are tests (78%); a second review round fixed four findings (report: round 2). |
| 2026-12-23 | 20261223-230211-chat-page | T4 | opus | 420 / 802 | 25 / 49 | 89987 | 436 of 802 lines are tests (54%); two fix rounds after two security rejects (T4-security.1, T4-security.2) on nesting depth and address encoding; minutes count to the first report only. |
| 2026-12-23 | 20261223-230211-chat-page | T5 | sonnet | 540 / 820 | 30 / 23 | 91006 | 429 of 820 lines are tests (52%); one fix round after a correctness reject (T5-correct.1). |
| 2026-12-23 | 20261223-230211-chat-page | T6 | sonnet | 920 / 1564 | 45 / 23 | 124325 | 795 of 1564 lines are tests (51%) across ten files; one fix round after a correctness reject (T6-correct.1). |
| 2026-12-23 | 20261223-230211-chat-page | T7 | sonnet | 710 / 1378 | 35 / 29 | 122249 | 844 of 1378 lines are tests (61%); one fix round after rejects from conformance, correctness and design (T7-conform.1, T7-correct.1, T7-design.1). |
| 2026-12-23 | 20261223-230211-chat-page | T8 | opus | 850 / 3268 | 45 / 68 | 284375 | 2470 of 3268 lines are tests (76%); the gate said split (limit 2200 plus 300 slack); one fix round after a correctness reject (T8-correct.1); the auditor's three-way cut was taken. |
| 2026-12-23 | 20261223-230211-chat-page | T9 | opus | 440 / 1438 | 35 / 27 | 210870 | 74% of its branch diff is tests and specs; one fix round after design and conformance rejects (T9-design.1, T9-conform.1); 12 lines excluded. |
| 2026-12-24 | 20261224-032627-steps-server | T1 | opus | 420 / 386 | 20 / 5 | 77346 | tests are 231 of the 386 lines; approved at the first review; ran 15 minutes under estimate. |
| 2026-12-24 | 20261224-032627-steps-server | T2 | opus | 400 / 264 | 18 / 14 | 86146 | tests are 179 of the 264 lines; approved at the first review; the summary's text field is named `inputText` as the API review asked. |
| 2026-12-24 | 20261224-032627-steps-server | T3 | opus | 450 / 607 | 20 / 13 | 97974 | tests are 469 of the 607 lines; one fix round, a report-only reject for a test count that was one too high. |
| 2026-12-24 | 20261224-032627-steps-server | T4 | sonnet | 300 / 210 | 12 / 13 | 62589 | tests are 173 of the 210 lines; approved at the first review; one minute over the estimate. |
| 2026-12-24 | 20261224-032627-steps-server | T5 | sonnet | 400 / 290 | 20 / 10 | 109275 | tests are 241 of the 290 lines; one fix round, where the reject was an ownership check that could not run because T5 was not registered with `run.sh own`, not a code fault (gaps.md). |
| 2026-12-24 | 20261224-052715-file-upload-server | T1 | opus | 450 / 390 | 15 / 13 | 67800 | tests are 254 of the 390 lines; approved at the first review with no finding; 60 lines and 2 minutes under the estimate. |
| 2026-12-24 | 20261224-052715-file-upload-server | T2 | opus | 700 / 456 | 25 / 10 | 109914 | tests are 282 of the 456 lines; the estimate carried both sums of Q6, and the total came in 244 lines under; approved at the first review with one minor API finding (README lacks a filled `files` entry). |
| 2026-12-24 | 20261224-052715-file-upload-server | T3 | opus | 200 / 161 | 10 / 4 | 83882 | tests are 108 of the 161 lines; approved at the first review with no finding; 39 lines and 6 minutes under the estimate. |
| 2026-12-24 | 20261224-052715-file-upload-server | T4 | opus | 400 / 216 | 13 / 5 | 93321 | tests are 155 of the 216 lines; three API findings, one major (a wrong upload got 415 in place of the sentence that helps), and the route change to 400 for a JSON route sent octet-stream; approved at the first review; the fix commit 0631c7b came after T4, outside the run. |
| 2026-12-24 | 20261224-052715-file-upload-server | T5 | opus | 420 / 236 | 15 / 11 | 128854 | tests are 171 of the 236 lines; approved at the first review with one minor correctness finding (files alone in a new session end with an empty new message) and one accepted deviation (`plainId` with no test that can fail without it); the fix commit 4d2861b came after T5, outside the run. |
