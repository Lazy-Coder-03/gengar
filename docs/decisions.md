# Decisions

Choices `docs/design.md` leaves open, with the reason for each. Newest last.

| Date | Decision | Reason |
|---|---|---|
| 2026-12-23 | No market research or brainstorm round | The design is approved and answers both |
| 2026-12-23 | Readability `balanced`, conventional commit subjects | The defaults for a new repo |
| 2026-12-23 | idleflow runs in `autopilot`; answers it needs come from the design, else its simplest fitting option | Builds run unattended |
| 2026-12-23 | `kept_data: yes`: schema changes always ship as migrations | Saved messages are never lost |
| 2026-12-23 | npm workspaces in one repo | npm comes with Node; two or three small packages need nothing more |
| 2026-12-23 | Node 24 runs the server's TypeScript directly | No build step or output folder for the server |
| 2026-12-23 | Server-sent events, not WebSockets | Replies flow one way, and numbered events give catch-up after a lost connection |
| 2026-12-23 | Plain SQL migrations and `pg`, no ORM | A few tables, one database |
| 2026-12-23 | No extra Claude Code plugins or skills for this repo | What is installed covers the work |
| 2026-12-23 | Biome does not format Markdown | It rewrote the design and idleflow records |
| 2026-12-23 | The server listens on 127.0.0.1:4310 | The tunnel runs on the same machine; the port was free |
| 2026-12-23 | The gate is `npm run check`; each worktree installs with `npm ci` | The same command runs on GitHub Actions |
| 2026-12-23 | CI runs on Node 26 | praho's `/usr/bin/node` is 26, which every user there can run, so the services use it and nothing extra is installed |
| 2026-12-23 | idleflow runs no separate test-design step | Each issue lists its acceptance checks, the plan turns them into tests, and two reviewers plus the pull request review check them |
| 2026-12-23 | Ids are `bigint` identity columns | They order messages, which `created_at` cannot do for a message and reply written together |
| 2026-12-23 | A tool call still running when its reply ends becomes `interrupted` | Nothing is left looking busy after the reply is over |
| 2026-12-23 | The development database has no password | It listens on 127.0.0.1 only and holds invented data |
| 2026-12-23 | Only the `Cf-Access-Jwt-Assertion` header is read, never the cookie or the email header | Cloudflare adds that header to every request it lets through |
| 2026-12-23 | `/healthz` needs a login too | Every request does; a 401 already shows the server is up |
| 2026-12-23 | Development mode answers local host names only | If the tunnel ever pointed at it, it would refuse, unless the tunnel rewrites the host header |
| 2026-12-23 | Stopping a reply interrupts the model first and ends the call only after 5 seconds without an answer | An interrupt still brings the reply's cost |
| 2026-12-23 | Development mode always uses a scripted model | No key can be used by accident |
| 2026-12-23 | The agent's own Claude session gets a fixed title | It would otherwise name itself with an extra paid call |
| 2026-12-23 | A failed reply keeps its reason in the database | An old chat still says why a reply is missing |
| 2026-12-23 | CI and the development database use Postgres 16 | praho runs 16, so tests see the same version |
| 2026-12-23 | The service code in `/opt/gengar` belongs to root, one folder per commit | The service cannot change its own code, and an update that fails halfway leaves the old one in use |
| 2026-12-23 | Undo keeps the chats unless told to delete them | Saved messages are never lost by accident |
| 2026-12-23 | Every message carries a `sendId` the page makes, unique per chat | After a lost answer the page can send again without a second message or a second paid reply |
| 2026-12-23 | Chat text goes to the model exactly as written | The Agent SDK would otherwise read files named with `@path` and run `/commands` from it |
| 2026-12-23 | The server refuses to start with `DEBUG`, `DEBUG_SDK` or `DEBUG_CLAUDE_AGENT_SDK` set | The Agent SDK would write a log that can hold private text |
| 2026-12-23 | The chat list and a chat's messages have no size limit yet | One user, and both answers can take a limit later without changing shape |
| 2026-12-24 | The end of a reply that could not be saved is saved at the next send in that chat | The chat was busy until a restart; a retry on a timer would run with nobody waiting for it |
| 2026-12-24 | A chat without a session sends its earlier messages with the new one, up to 100,000 characters | A stopped or failed first reply may bring no session, and a session id saved without totals may lead to a session that cannot be resumed |
| 2026-12-24 | A database query fails after 10 seconds and a connection after 5; migrations have no limit | A database that hangs would hold a stop, a save and a shutdown forever, and a failed save is already handled. A migration may rightly take long |
| 2026-12-24 | Starts in one chat go one after another, and a reply stored as running that the server does not run is ended as failed at the next send there | A start can be stored just after its time limit. No model was called for it, and the chat would stay busy until a restart |
| 2026-12-24 | A model is chosen by the Agent SDK's short name, not by an exact version | With SDK 0.3.357 the names lead to Sonnet 5.6, Opus 5.6, Haiku 5.5 and Fable 5.2, seen in its requests to a stand-in server. A continued chat switched to another model or effort at its next message. Updating the SDK moves the names on, and for Sonnet, Opus and Fable the SDK asks an older model when the newest one refuses |
| 2026-12-24 | The server keeps no current model or effort for a chat; each message names its own | The last reply already holds the last choice, so there is one place to read it |
| 2026-12-24 | Clearing a chat stores a marker among its messages and forgets the session | The marker shows where the model's knowledge starts, and the earlier messages told to a new session begin after it |
| 2026-12-24 | A compaction is a step named `compact`, and one asked for is a reply without a message | Saving, stopping, cost and the event stream work as for any reply, and an automatic one shows in the same way |
| 2026-12-24 | Each reply is saved with the context use the Agent SDK estimates at its end | It makes no API call and took 8 ms in a test. The page can show it and `/context` can list it without starting the agent |
| 2026-12-24 | Once the server's own count reaches the credit, it refuses messages and compactions until the next cycle | What the API does then depends on the account, and it may bill more. The size and first day are settings |
| 2026-12-24 | The agent compacts by itself at a window of 200,000 tokens | Every message reads the whole chat again. Left alone, the Agent SDK compacted only at 967,000 tokens |
| 2026-12-24 | The bytes of files are kept in Postgres as `bytea` | One backup holds everything, and a file joins its message in the transaction that stores the message |
| 2026-12-24 | A file that is not sent is removed by the first upload 24 hours or more after it | Nothing that was sent is touched, and no timer has to run |
| 2026-12-24 | The PDFs of a chat since its last clear are held to 14 MiB together | The agent reads all of a session's PDFs back into memory: 327 MB at 14 MiB, 502 MB at 21 MiB, 813 MB at 35 MiB, against `MemoryHigh=1G` for the service |
| 2026-12-24 | A saved file is served as a download with a sandbox policy | It can hold markup or scripts from anywhere, and so it never runs as a page on the server's address |
| 2026-12-24 | A new session is told the names of earlier files, not their content | The content would cost up to 4,784 tokens for each picture and about 1,500 to 4,600 for each PDF page, again at every new session |
| 2026-12-24 | A PDF's pages are not counted at the upload | A count needs a PDF parser, a new package. The API refuses more than 100 pages on some models; the agent then removes the file and the model says so in its reply |
| 2026-12-24 | A title is made after the chat's first whole reply, from the start of the first message and of that reply | A first message such as "hi" or a photo alone does not say what the chat is about |
| 2026-12-24 | A title call runs through the Agent SDK with its own instructions and no saved session, one at a time | The key check and the cost count hold for it as for a reply, and each call is a process of about 150 MB |
| 2026-12-24 | The cost of a call beside the chats is saved in `side_calls` | The credit counts it, and a chat's replies keep only their own cost |
| 2026-12-24 | The lasting facts go before the first message of a session, not into the system prompt | A change to the system prompt throws away the whole cache of every chat. A running chat hears of a change only after a clear |
| 2026-12-24 | At most 50 lasting facts of at most 300 characters | Every new session pays for the whole list, at most about 4,000 tokens |
| 2026-12-24 | `setup.sh` installs `bubblewrap` and `socat`, and an AppArmor profile for `bwrap` when there is none | The agent's commands run in the Agent SDK's sandbox, which needs both programs and a user namespace. The cost: with the profile any local user can make a user namespace through `bwrap`, which the kernel setting otherwise prevents; it stays on for every other program. Under Ubuntu's stricter `bwrap-userns-restrict` the sandbox did not start on Ubuntu 24.04: the Agent SDK's `apply-seccomp` makes a second user namespace inside, and was refused the write to its `/proc/self/setgroups` |
| 2026-12-24 | The service unit does without `ProtectKernelTunables`, `ProtectKernelLogs` and `ProtectHostname` | With any one of them the sandbox does not start: each covers a part of `/proc`, and the kernel then refuses the sandbox a `/proc` of its own. They kept the service from writing kernel settings under `/proc/sys` and `/sys`, from reading the kernel log, and from changing the host name. The service still runs as its own user with no capability: the kernel settings belong to root, and Ubuntu lets only root read the kernel log or change the host name |
| 2026-12-24 | A waiting command ends its reply; Allow starts a new one | The user may decide hours later. A reply that waited would keep its chat busy and an agent process in memory, and a restart would lose it. The cost is one more model call for each command that is allowed |
| 2026-12-24 | An explanation of a command is made when the page asks for it, and stored by the exact text of the command | One way serves cards and steps, a repeated command costs nothing, and nothing is paid for a command nobody looks at. The page offers Allow only once there is an explanation, as the design says, so nothing can be allowed while Haiku cannot be reached. The cost: a card opened for the first time waits some seconds for it, and a wrong explanation stays until a migration removes it |
| 2026-12-24 | An explanation comes from Haiku, sees only the command, and never says whether to allow it | The chat may hold text that wants the command to look harmless. The person decides, and the exact command stays on the card, because the command itself can still mislead the model |
| 2026-12-24 | The server chooses the id of each agent session and stores it with its chat before the session starts | Deleting a chat must remove every file the agent wrote for it. An id learned from the agent at the end of a reply is lost when the server stops before that, and its file would stay for good |
| 2026-12-24 | A deleted chat leaves its cost behind, one row for each reply, with the model and the time but no chat | The monthly credit must stay right, and the rows hold no words of the chat |
| 2026-12-24 | Deleting a chat keeps its lasting facts and always allowed commands | Both belong to all chats and have a page or list of their own to remove them |
| 2026-12-24 | A chat that was moved keeps its place, with an Undo or a failure in its row, until the next thing done elsewhere, and never goes by a clock | Nobody has to hurry to undo. A failure that came while its list was out of sight waits until the list has been seen, or the owner would believe that the move had worked |
| 2026-12-27 | The code helper runs as a user of its own and has no npm dependency | It holds the GitHub logins, and the agent runs commands as the server's user. With only Node's own modules, no package can read a login |
| 2026-12-27 | The code helper uses fine-grained tokens that can only read, one for each owner of repos | Such a token reaches the repos of one owner. When one gets out it can change nothing |
| 2026-12-27 | The code helper writes a copy from the contents git stores, and git never checks a repo out | A checkout can run a filter or a hook that the repo chooses, and makes links |
| 2026-12-27 | Links and submodules are left out of a copy and counted in the answer | No path in a copy can then lead out of it, and the reader still knows that something is missing |
| 2026-12-27 | One copy has at most 1,000,000,000 bytes and 100,000 files, folders, links and submodules | One repo cannot push all others out of the 5 GB for all copies, and GitHub lists no more than 100,000 |
| 2026-12-27 | Each fetch takes the whole commit again, without the history and without what an earlier fetch had | No store of git's data stays on the disk or has to be kept in order. The cost: a branch that moved by one line is fetched whole |
| 2026-12-27 | The code helper makes its socket at a path by itself, with no socket unit of systemd | One unit is enough, and the code helper lets its group in by itself. A caller that comes before the start is over has to try again |
| 2026-12-27 | The list of copies is only in memory, and each start empties the copies folder | A list on the disk could differ from the folders after a crash. The cost: after a restart each repo is fetched again |
| 2026-12-27 | A replaced copy stays for one hour | A reader may still be in its folder when the branch moves |
| 2026-12-24 | For 400 ms after a control has taken another's place, or a row has left a list, a press there does nothing | The second tap of a double tap would press what came under the finger, such as Undo or another chat. The cost: a real press within that time is dropped |
| 2026-12-24 | One place tells a screen reader how a move ended: the list it was pressed in, or, for the open chat, the page's status line once the drawer has closed | Two would say it twice. When the drawer is closed and opened again before the answer, only the row shows the result: telling it there needs a second change of voice for a rare case |
| 2026-12-25 | Only the server's own 404 for a chat tells a tab that the chat is gone; a list without it only makes the tab read the chat | A list can be older than a chat just made, and a proxy can answer 404 too. The text not sent to a gone chat is removed for good, so the proof has to be certain |
| 2026-12-25 | A tab reads its chat 3 seconds after the reply was stopped elsewhere | A delete stops the reply first and removes the chat after that, which took 20 to 250 ms on the test database. A slower delete is noticed at the next Send or list |
| 2026-12-25 | After a delete whose answer was lost, the question says that the chat may already be deleted and does not look by itself | Looking could take as long as the delete, and a second Delete does no harm. When Close is pressed instead, the text not sent to that chat stays in the browser until its address is opened |
| 2026-12-25 | The menu at the title does not open while an archive or put back of that chat has no answer | The server could answer a delete and a move of one chat in either order |
| 2026-12-25 | The delete question says when a chat was started only if another listed chat looks to have the same name | The name alone cannot tell the two apart, and a date in every question would be read by nobody. Two of one name from the same minute still read alike |
| 2026-12-25 | The name of a deleted chat stays in the browser's own history | It was the title of the page, and a page cannot remove it. Without names in the title, tabs and history could not be told apart |
| 2026-12-25 | Allow can be pressed only once the explanation has come and the whole command was on screen, and a press counts only after the button has stood still for 800 ms | A tap meant for something else, or for text that has just moved, must never run a command. Deny waits for no explanation, because it can do no harm |
| 2026-12-25 | Opening a long command ends the following of the list | The list would jump to the end of the command, past most of its lines, with Allow in view |
| 2026-12-25 | A command card has a closed frame, and the text of a reply is cut 4 px above and below itself | The model writes the text beside a card. Rules above and below could be borrowed by text between two cards, and marks stacked on a letter were drawn over the command and its warning |
| 2026-12-25 | The page asks for the explanation of each waiting command by itself, one at a time and once for each page load | Allow needs it, so waiting for a press would only add a step. Each may be a paid call. A failed one is tried again after a reload or by Ask again |
| 2026-12-25 | In a command, plain ASCII lies on top of stacked marks, and the server refuses marks without a letter and long runs of them | How far a mark reaches depends on the font, so looking for tall letters failed twice in review. A lower limit in the server would refuse real Burmese |
| 2026-12-25 | A reply whose text could take the parser too long is plain text by a limit on its length, not by a worker with a time limit | A prototype of the worker made long lists stand still on a slow phone, refused the first long list of a visit and opened chats at the wrong place. A limit on the number of marks let texts through that take 2 to 9 seconds. The price: a single list, table or paragraph block of 6,000 characters or more is not formatted |
| 2026-12-25 | More than three step lines in a row become one, such as "40 steps: 1 failed" | A long reply would be mostly lines. The reply's own words come first |
| 2026-12-25 | In a line for a whole run, each opened row says what was done and then its file or search word; in a line of one kind only the latter | Reading and changing one file gave two rows that looked the same. In a line of one kind the line above already says it |
| 2026-12-25 | What the owner opens grows where it stands, and only the owner's own way to the end makes the list follow again | Text that moves under a finger is lost, and a press can land on something else. A line opened at the very end shows little of its details until the owner scrolls |
| 2026-12-25 | The room that joined lines give back stays at the end of the list, at most half a view, until text fills it or the owner scrolls after the reply | A short answer would drop by about 88 px just as it is read |
| 2026-12-25 | Texts of one reply that steps cut apart count together against the limit for slow replies | Each cut started the limit anew: 40 slow texts held the page for up to 9 seconds, now for about 2 |
| 2026-12-25 | Opening a command asks for its explanation by itself, once for each opened command and page; nothing else asks | The owner opens a command to understand it. Drawing or folding a line must never cost money |
| 2026-12-25 | A step that asked for a command is a card on the reply, never a row under a subagent | A command that waits must not be hidden in a closed line |
| 2026-12-25 | Text and names of the agent stand in `code`, with turning characters as codes and a clip of their own | A tool's name could reverse or cover the page's own words beside it, such as "failed" or "Ran a command" |
| 2026-12-25 | An explanation that arrives above the view does not move the text being read; with a finger on the list the text moves once | A list that scrolls under a finger fights it |
| 2026-12-26 | Always allow takes two presses, and only a press after 800 ms without one sends it; each early press starts the wait again | On a narrow phone steady tapping could reach the second button. A command that runs without asking for good must never come from a tap that was not meant |
| 2026-12-26 | The question says "To be asked again, remove it", never "undo" | Only the permission can be taken back, not what the command has done |
| 2026-12-26 | A card for sudo or a protected service says "A command like this always asks." | An empty place looks like a fault |
| 2026-12-26 | Always allowed commands stand in the chat list's panel, with their way in below Archived; the page has no settings | One list needs no page of its own, and the card can name the place in a few words |
| 2026-12-26 | When a command leaves the list, the open chat is read again | A card must not go on saying that its command runs without asking |
| 2026-12-26 | While a waiting command is out of sight, a strip above the message box says so; in a low view a button floats there instead | A reply that waits looks like one that has stopped |
