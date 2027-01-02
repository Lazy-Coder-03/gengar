# Gengar

A private personal agent for one user: a web chat with saved memory and tools.

The approved design is in [docs/design.md](docs/design.md).

## Working on it

Needs Node 24 or newer. CI and the services on praho use 26.

```
npm ci
npm run check    # lint, types, tests, page build
npm run format   # fix formatting
npm run db:start # the development Postgres, in Docker on 127.0.0.1:55432
npm run db:stop  # stops it and keeps its data
npm run build    # the page, into web/dist
GENGAR_DEV_NO_LOGIN=1 npm start    # the server and the built page, on 127.0.0.1:4310
npm run dev -w web                 # the page from its source, beside a running server
```

`npm run dev -w web` prints its address, shows a change to the page at once, and forwards `/api` to the server on `GENGAR_PORT`, or 4310.

The server and the database tests each read a database URL. For the development database:

```
export GENGAR_DATABASE_URL=postgres://gengar@127.0.0.1:55432/gengar
export TEST_DATABASE_URL=postgres://gengar@127.0.0.1:55432/gengar_test
```

To see chats with saved [memories](#memories) without a model, start the server once on that database, which applies the migrations, and then run `node scripts/make-memory-chats.ts`. It takes the database from `GENGAR_DATABASE_URL` and makes two chats with invented texts through the server's own save and undo: one with 200 memories, and one with a new memory, one in place of another, one with a suggested pin and one that is undone. It prints the ids of the two chats and no text. Each run adds two more chats, which share no memory with others. It refuses an address with a socket, such as `?host=/var/run/postgresql`, because the live service has one.

In development mode no real push service is ever called. A stand-in for one lies in `server/src/stand-in-push-service.ts`: it listens on a free port of this machine and answers 201 to every request. This starts one and prints its address:

```
node --input-type=module --eval "
  import { createStandInPushService } from './server/src/stand-in-push-service.ts';
  console.log((await createStandInPushService()).url);"
```

`GENGAR_DEV_PUSH_SERVICE` gives that address to the server, such as `http://127.0.0.1:40123`. Then only a [device](#devices-that-get-notifications) with an address there can be turned on, and the notifications of the [reminders](#the-schedule) and the [loops](#what-a-loop-tells-you) go there. Without the setting no device can be turned on, so nothing is sent. The server does not start with any other form of address, nor with the setting outside development mode.

`npm start` stops with an error when `GENGAR_DATABASE_URL` is missing, or when the page has not been built. Without `TEST_DATABASE_URL`, `npm test` skips the database tests; on CI they fail instead.

The browser tests in `browser-tests/` run on GitHub Actions only, in the CI jobs `browser (phone)` and `browser (desktop)`: Playwright starts the server in development mode and opens the built page in Chromium, at a phone's size in the one and a desktop's in the other. They send, stop and reopen chats, choose files, look for camera data in what goes up, send them and see refused ones, show and save the files of a sent message, cut requests off, open the chat list, archive a chat, undo it and put it back, delete one, read a hostile reply, leave a reply with hundreds of steps while it runs, watch the text above step lines that become one, show a reply with its steps and markers in order, open and close a step by touch and by keyboard, show a whole result of 130,000 characters, keep opened details in place while text arrives, keep Deny ready while steps come and go, hold the marks of a step's text off a card, allow, always allow and deny a waiting command on its card, measure the strip for waiting commands, use its buttons and watch the text above it as it comes and goes, and open the list of always allowed commands with a hostile one in it, scroll it and remove from it by touch and by keyboard, and each fails when the page does something its `Content-Security-Policy` forbids that the test does not name. `npm run check` type-checks and lints them.

The page's own tests lie beside its source in `web/src` and run with `npm test`, in jsdom with a fake server.

## Login

Cloudflare Access is the login. The server checks its token on every request and does not start without these settings:

| Setting | Example |
|---|---|
| `GENGAR_PUBLIC_URL` | `https://gengar.example.com` |
| `GENGAR_ACCESS_TEAM_URL` | `https://example.cloudflareaccess.com` |
| `GENGAR_ACCESS_AUDIENCE` | the Access application's audience tag |
| `GENGAR_ALLOWED_EMAIL` | `owner@example.com` |

`GENGAR_DEV_NO_LOGIN=1` turns the login off for development. It answers local requests only, and is refused in production or beside any setting above.

## Installing

[deploy/praho](deploy/praho/README.md) has the setup and undo scripts.

## Agent

Outside development mode the server needs one more setting and one file:

- `GENGAR_CONFIG_DIRECTORY` — the absolute path of the folder where the agent keeps its settings and sessions. The server does not start without it.
- `api-key` — a file with the Anthropic API key, in the folder systemd names in `CREDENTIALS_DIRECTORY`. The server reads it once, when it starts.

Two settings are for the count of the monthly credit and can be left out:

- `GENGAR_CREDIT_USD` — the credit of one cycle in dollars, 200 when it is not set.
- `GENGAR_CREDIT_CYCLE_DAY` — the day of the month a cycle starts, 1 to 28, at midnight UTC; 1 when it is not set.

One more setting belongs to the [memory](#memory) and can be left out, in development mode too:

- `GENGAR_MEANING_SOCKET` — the absolute path of the socket on which the [meaning model](meaning/README.md) answers. Without it the server finds memories by their words alone. A path that is empty or not absolute stops the start with the setting's name.

One more belongs to the [nightly backup](deploy/praho/README.md#the-nightly-backup) and can be left out:

- `GENGAR_LAST_BACKUP_FILE` — the absolute path of the file with the time of the last good backup. When that is older than 48 hours, or the file tells no time, the page says so over the foot of the chat list. Without the setting no backup is expected. A path that is empty or not absolute stops the start with the setting's name.

The count is the sum of the costs saved with the replies, the [titles](#titles) and the [explanations](#explaining), not what the account was billed. A reply that is cut off, such as by a restart or by a stop that gets no answer, or that fails without telling its cost, counts with an estimate: what its responses had cost until then by the list prices, and at least 1 US cent. The cost of a [compaction](#compacting) is told only at its end, so it is missing from the estimate: one that is cut off counts 1 US cent, whatever the size of the chat. An estimated cost can count twice, because a later reply in the same session can bring it again. A title or an explanation that is cut off without its cost counts with the most it can have cost, about 5 US cents. Once it reaches the credit, the server refuses messages, compactions, and allowing or [explaining](#explaining) a [command](#commands) until the next cycle. A reply that is running then goes on to its end.

The Agent SDK compacts a chat by itself at about 167,000 tokens. Every message reads the whole chat again, so this bounds what one message costs.

The server starts without a key, but then refuses every message, compaction and allowed [command](#commands) with the reason. It refuses them as well while the config folder holds a subscription login (`.credentials.json`). It does not start while `DEBUG`, `DEBUG_SDK` or `DEBUG_CLAUDE_AGENT_SDK` is set, because the Agent SDK would write a debug log.

In development mode every reply to a message is a fixed sentence, and neither the key nor the Agent SDK is used. Its cost, its context use and the sizes of a [compaction](#compacting) are invented. Two more settings change that reply:

- `GENGAR_DEV_REPLY_PAUSE_MILLISECONDS` slows it down: the server waits this long before each word and before each start and finish of a step. It is a whole number from 0 to 10000, and 0 when it is not set.
- `GENGAR_DEV_REPLY_STEPS=1` puts invented [steps](#steps) between the words. They end `done` or `failed`, one has a step under it, one has a result too long to be shown whole, and one never finishes. Without it such a reply has no steps. In development mode the server does not start with any other value.

Outside development mode the server does not start while either is set.

### In a meeting

The agent of a [meeting](#first-meeting) has three tools: `mcp__gengar__about`, `mcp__memory__search` and `mcp__memory__propose_points`, which makes the list of what it understood. It runs no [command](#running-commands), reads no [code](#reading-code), cannot save a [memory](#memory) and sets no [reminder](#setting-reminders-in-a-chat), whatever is set up and also after the meeting is finished. Its instructions are the meeting's own: they take the place of those of the other chats. When the owner asks for a reminder there, the agent says that it is set in any other chat, and a wish about when to notify stays a point of the list. The server reads for each reply whether its chat is a meeting. When that cannot be read, the reply fails with `The reply could not be started` and no model is asked.

### Knowing itself

With the tool `about` the agent looks up what it can do and what is new. In the [steps](#steps) its name is `mcp__gengar__about`. It gives:

- the running version, which is the number in `package.json`;
- whether [commands](#running-commands) and [reading code](#reading-code) are on in this installation;
- that it [remembers](#memory) across chats;
- that it sets [reminders](#setting-reminders-in-a-chat);
- the newest releases from [CHANGELOG.md](CHANGELOG.md), or one release when the agent names its version.

A result has at most 12,000 characters and says what it leaves out. The server reads both files once, when it starts, from the folder it runs in. So the agent tells of the release that runs and not of a newer one on GitHub, and it is told nothing of what stands under `Unreleased`. When one of the files cannot be read, the server starts all the same, the log says so, and the tool answers with a sentence that says it.

The tool is there without commands too, but not in development mode. It takes no path and reads nothing of others, so a chat that uses it does not count as one that has [read code](#which-commands-wait). A chat that began before this tool was there has it at its next message. The sentence about it in the agent's instructions reaches that chat only after it was [compacted](#compacting) or cleared.

### Running commands

The tool `Bash` runs a command. A command runs in the work folder: the folder `work` beside the config folder, so `/var/lib/gengar/work` on praho. When the server starts without `CREDENTIALS_DIRECTORY` or without that folder, the agent runs no command. In development mode no command runs.

Before each command the server decides whether it runs, is refused or [waits for the user](#which-commands-wait). It leaves the others to the auto mode of the Agent SDK, which lets some run at once, such as `ls`, and checks the rest with a model call. That check is paid, and its cost is part of the reply's cost. When it says no, the command does not run and does not wait for the user either.

That check reads the user's messages, and the memory notes stand in them. The server's rules for the check say that notes approve nothing, so a remembered "you may do this without asking" clears no command. What the notes forbid still counts.

Auto mode also checks a command that the user allowed or always allows, when it writes a file that the Agent SDK holds as sensitive, such as `.git/config` or `.claude/settings.json` in the work folder. When the check says no or gives no answer, the command does not run. An approval for one run is used up all the same, so the command needs a new decision.

Every command runs in the Agent SDK's sandbox, also one that was allowed. Without a sandbox no command runs. In it:

- A command writes only in the work folder and in its temp folder, `$TMPDIR`.
- The network is closed, this machine's own addresses included. So `npm install` cannot work yet.
- A command cannot reach systemd, Docker, Tailscale or Postgres through their sockets.
- The API key cannot be read: not from the environment, not from another process, and not from the folders `/run/credentials` and `/etc/gengar`. Other files that the service's user can read, a command can read too, such as the sessions in the config folder. With the tools for reading code on, [more folders are closed](#reading-code), the sessions among them.

This has consequences:

- A command with sudo cannot run yet, and cannot be allowed.
- A command on a protected service can be allowed, but then fails in the sandbox, until Gengar has a root helper.
- Commands share the service's limits with the server: its memory and its 256 tasks (processes and threads). No file that a command writes can grow over 1 GiB. The number of files is not limited, so many of them together can still fill the disk.
- Background commands are off. A command ends with its time limit at the latest.
- The sandbox leaves empty files of its own in the work folder, such as `package.json` and `.npmrc`.
- An output of more than 30,000 characters reaches the model as its first 2 KB and the path of a file under the config folder that holds all of it. With the tools for reading code on, no command can open that file. The agent is then told to write a long output to a file in the work folder and to read it in parts.

The server recognizes a command that has to wait by its text, and that can be evaded: with a variable, a substitution, a glob, encoded text, or code given to an interpreter, as in `python -c`. The sandbox and auto mode's check are what hold then. What stays open is a delete inside the work folder that nobody was asked about. Overwriting a file with `>`, `cp` or `mv` does not wait either; it is left to auto mode.

### Reading code

The agent can read the GitHub repos of your personal and your work account. It asks the [code helper](code-helper/README.md), a service of its own that holds the logins and only reads. Two settings turn this on:

| Setting | What it is |
|---|---|
| `GENGAR_CODE_SOCKET` | the absolute path of the code helper's socket, `/run/gengar-code/helper.sock` on praho. Without it the agent reads no code |
| `GENGAR_CODE_COPIES_DIRECTORY` | the absolute path of the folder with the copies, `/var/lib/gengar-code-copies` on praho. It is required with the first. No part of it may be a link, or the server refuses every read |

A path that is missing or not absolute stops the start with the setting's name. The server's user has to be in the code helper's group, or it can neither ask nor read a copy. When the agent has no [commands](#running-commands), it reads no code either, and the start says so in the log. In development mode both settings do nothing.

The agent then has thirteen more tools. In the [steps](#steps) their names begin with `mcp__code__`:

| Tool | What it gives |
|---|---|
| `repos` | the repos that can be read, with the live branch of each |
| `open` | the branch and commit that is read, and how many files the copy has |
| `files` | the files of a repo or of one of its folders |
| `search` | the lines that have a text or fit a pattern |
| `read` | a text file, or some of its lines |
| `branches` | the branches |
| `history` | the commits of a branch, or only those that changed one file or folder |
| `commit` | one commit and what it changed |
| `issues`, `issue` | the issues, and one of them with its comments |
| `pull_requests`, `pull_request` | the pull requests, and one of them with its comments and changes |
| `pull_request_reviews` | the reviews of a pull request and the comments on its lines of code |

`files`, `search` and `read` work on a copy of one branch on this machine. When the agent names no branch, it is the repo's live branch. The other tools get their answer from the code helper, which asks GitHub.

What reading code means for commands:

- **Every command then waits for you.** From the first use of one of these tools until you clear the chat, no command there runs by itself, also not one that is always allowed. [Which commands wait](#which-commands-wait) has the details. The text of a repo or an issue is written by others and could ask the agent for a command.
- **No command reads a copy.** In every chat, also one that has read no code, five folders are closed to commands: the copies, the folder of the socket, `/etc/gengar-code`, `projects` in the config folder, which holds the sessions of all chats with the code that was read in them, and `.cache/claude-cli-nodejs` in the home folder of the server's user, where the agent's program logs each use of these tools. A command cannot connect to the code helper either.

The limits:

- One result has at most 40,000 characters and says what it leaves out.
- `files` lists at most 1,000 files. `search` gives at most 200 matches, and cuts a line after 500 characters. `read` looks at the first 20,000,000 bytes of a file. Of a binary file it shows nothing: the step is `done`, and its result says so.
- One search or list runs at a time, for at most 10 seconds, and at most five wait behind it.
- The server waits 50 seconds for an answer of the code helper. A fetch goes on after that, so the first copy of a large repo may need a second question some minutes later. One use of a tool can take more than 100 seconds, because it may ask twice or wait for other searches.
- The [code helper's own limits](code-helper/README.md#limits) hold too, such as the size of a copy.

When something cannot be read, the step is `failed`, and its result tells the agent why and often what to do next. The code helper's refusals are [listed with their reasons](code-helper/README.md#refusals), such as a repo that is in neither account, a login that GitHub refuses, or a repo that is too big for a copy. The server adds these:

| What happened | What the agent is told |
|---|---|
| the code helper gave no usable answer | to ask once more at most, and then to say that it is away |
| it did not answer within 50 seconds | that the work goes on, and to ask the same again later |
| too many searches and lists wait | to ask again in a minute |
| the copy was removed while it was read | to ask the same again |
| a path leads out of the copy, or is not there | that it cannot be read, or that there is no such file or folder |
| the server could not store that the chat reads code | that nothing was read |

A chat that began before the two settings were set has the tools at its next message. The agent's instructions about them reach it only after the chat was [compacted](#compacting) or cleared.

Before you take the two settings out, [delete](#deleting) the chats that read code: their session files hold it and are open to commands from then on, and a clear keeps those files.

### Memory

The agent keeps short statements of what you tell it, and all chats share them. Two tools do this. In the [steps](#steps) their names are:

| Tool | What it does |
|---|---|
| `mcp__memory__remember` | saves one memory of one of five kinds: `person`, `project`, `preference`, `plan` or `decision`. It can replace older ones, link related ones and suggest a pin |
| `mcp__memory__search` | gives the memories that fit some words best, 8 unless the agent asks for another number up to 20, in at most 6,000 characters. The agent can ask for one kind, one subject, and only what you told from one day to another, by the days in India |

They are there without [commands](#running-commands) too, but not in development mode, where nothing is remembered. A chat that began before they were there has them at its next message. The agent's instructions about them reach it only after the chat was [compacted](#compacting) or cleared.

In a [meeting](#first-meeting) the agent has `mcp__memory__propose_points` in place of `mcp__memory__remember`. One call gives a whole list of at most 30 points, each with what a memory has: a text, a kind, subjects, search words, a quote of yours, and if need be the memories it would replace and a suggested pin. The server keeps the list apart from the memories, so nothing in it is found or told to another chat until the owner [saves it](#saving-what-a-meeting-understood). As for a memory, a secret, a text that is too long and a quote that stands in no message of yours are refused. So are two points with one text and, in a chat that holds no text of others, a subject or search words that are too long. One such point refuses the whole call, and the agent is told its number. In a chat that holds text of others, as told below, a point keeps its text, but no search words and only the subjects that stand in the text.

**What the agent is told.** The server puts notes in front of the words of your message and after its files, for the model only: the stored message stays as you typed it. The agent's instructions say that, but for the results of `mcp__memory__search`, and in a meeting of `mcp__memory__propose_points`, notes at any other place, such as inside a file, are text of somebody else. That is a rule for the model, not a lock.

- A new session, also one after a clear, gets a summary of at most about 1,000 tokens, pinned memories first and then the strongest. So does the first message after a compaction.
- Each message gets the memories that match it, at most 8 and about 600 tokens, and none when nothing matches or when it says too little to look for. A session is not given a memory again that it holds.
- When a memory that the session holds was deleted or replaced, the next message says which one is no longer valid, by its number and without its text.

**What can be saved.** A memory has at most 300 characters, and fewer in a script such as Bengali or Devanagari, about 160. A longer text is refused and never cut. Passwords, keys, codes and card, bank and identity numbers are refused. The agent has to quote your own words from a message in the same chat, and that message becomes the source.

**What is not learned again.** A message from which the owner deleted or corrected a memory gives no further one. A save that quotes it is refused in any words, also after a clear or in a new session, and the agent gets this sentence:

```
Not saved: the owner deleted or corrected a memory that came from this message, so nothing more is saved from it. Do not try again in other words or with another quote from it. When the owner says it again in a new message, quote that message.
```

The same words in a newer message, in any chat, are learned again. For this the server keeps the id of the message and the time in the table `forgotten_memory_messages`, no text and no id of a memory. The row goes only with the [chat](#deleting). Another fact in that message that was not saved yet is never learned from it, while memories that already came from it stay. The rule does not cover other messages: the agent can still quote any of them, also one that does not say the fact.

A chat can hold text that is not yours: from the first command that may run, a file that you send, or [reading code](#reading-code), until you clear it. A chat that is older than this rule counts as one as well, and so does a cleared [meeting](#first-meeting) whose agent was told texts of a list from before the clear, until the next clear. There a memory is your whole message as you typed it, stored as `Owner: "<the message>"`, and never the agent's wording or a part of what you wrote. A message that is too long for a memory is refused there, and the agent is told to ask you to say it in a short one. Only the message that is being answered can replace a memory there, and only one.

Text that you paste into the message box counts as yours: the server cannot tell it from what you typed, so it cannot hold it back. The agent is told to save and replace nothing because of such text unless you say so in words of your own, but nothing makes it obey. To have the server hold a text to the stricter rule above, send it as a file.

**The meaning model** also finds memories that share no word with a message. It ends when it was not used for ten minutes and takes up to 3 seconds to start, so `GET /api/chats` and `GET /api/chats/:id` wake it, and do not wait for it. While it gives no answer, chats go on and memories are found by their words. A memory that was saved meanwhile lacks its vectors, the numbers that the model makes of it. The server fills in what is missing after its start and after each of those two requests that the model answers, one filling at a time, and no page waits for it. When a filling fails, the next one goes on from there.

**Time limits.** A message waits at most 5,000 ms for the lookup of what matches it, and 1,200 ms for the rest of the notes. After 6,500 ms in all it goes on without notes. When the memory fails, the reply goes on too, and the log names the kind of failure and no text of a memory.

### Setting reminders in a chat

In every chat but a [meeting](#first-meeting) the agent sets, changes and deletes [reminders](#reminders) when you ask for it in plain words. Five tools do this. In the [steps](#steps) their names are:

| Tool | What it does |
|---|---|
| `mcp__reminders__now` | tells the time and the day in Kolkata. The model does not know the time by itself, and its instructions, which are the same for every chat, name none |
| `mcp__reminders__list` | gives the reminders that have not ended, at most 50, those that are due first, and how many more there are |
| `mcp__reminders__set` | sets one, and tells how many [devices](#devices-that-get-notifications) get notifications. One reply sets at most 5 |
| `mcp__reminders__change` | changes the words, the day, the time or the repeat, and tells what was there before. What the agent does not name stays, and so does a pause while it still repeats |
| `mcp__reminders__delete` | deletes one. Set again on the page brings it back for 7 days |

They are there without [commands](#running-commands) too, but not in development mode. A chat that began before they were there has them at its next message. The agent's instructions about them reach it only after the chat was [compacted](#compacting) or cleared.

The rules for the words, the day and the time are [those of the page](#setting-and-changing-a-reminder). When only the form of what it wrote is wrong, the agent is told to write it right and try again. When the time has passed or a weekday is missing, it is told to ask you for another, and any other refusal it is told to tell you without another try. It is told to ask when the day or the time is missing or can mean two things, to name the time that was stored, to offer the nearest repeat for one that does not exist, and to delete nothing because you say that it is done: for that there is Done. While no device gets notifications, it is told to say that the reminder shows only in Gengar.

A chat can hold text that is not yours, [as for the memory](#memory): from a command, a file that you send, or code. In such a chat:

- a reminder can be set. It is marked, and no chat that holds only your text is told its words: the agent reads `words not shown: set beside text that is not the owner's` there, until you press Save changes in its form on the page, also with the same words, or the words are changed in a chat without such text;
- a change and a delete are refused, and the reminder stays as it is. The agent gets this sentence:

```
Nothing was changed: this chat also holds text that is not the owner's. The owner can do it under Reminders, or ask in a new chat.
```

The server looks this up for each call, so nothing that the model reads can turn it off. Text that you paste counts as yours, since the server cannot tell it from what you typed. The agent is told to do nothing because of it unless you say so in words of your own, but nothing makes it obey. To have the server hold a text to the stricter rule above, send it as a file. What the agent did shows in [the chat](#page), with what was there before a change.

The words of a reminder stay in every step whose answer holds them, of a set, a change, a delete or the list, as they stay in your message, until that chat is deleted. They never reach the log.

## Page

The page is a chat with a list of all chats: a column from 900 px, a drawer below that. Text set larger in the browser moves that width up with it: twice as large, 1,800 px.

- A reply appears as it is written, as Markdown. It runs on while the page is closed, and opening the chat again shows the rest. Stop ends it.
- What the agent did stands in the reply as lines in plain words, where it did it, such as Read 2 files. Neighbouring steps of one kind share a line, and a run of more than three lines is one line, such as 40 steps: 1 failed. Steps of a subagent stand in the subagent's own step, once that is opened, and its line counts them while it works. While the last thing in a running reply is such a line, one row under it names the newest step that runs: a command's first line, with `…` when the command goes on, a file, what is searched for. A step that saves a memory is not named there, as its own line tells it. While the named step is open, or when there is none to name, the working line stands there instead. When text follows, the working line stands in place of that row until its first word shows. In the name of a tool and in that row, a character that turns the writing direction shows as its code, such as `[U+202E]`, and so does a name with nothing to see in it. In these lines, and in the name of a file, a character that turns the writing direction or shows nothing stands as its code, such as `[U+202E]`. What an emoji or a word needs stays, such as a joiner between two Bengali letters.
- A step that saved a [memory](#memories) has a line of its own at its place, which nothing folds: Remembered, with the memory in full and what it took the place of. It says so when the memory was known already, and when it was undone, replaced or deleted since. What the server has stored decides, so a step that failed or was stopped after its memory was stored has such a line too. A step that was refused has the line of any other step. A save whose step is not known stands at the end of its reply. A step that runs says Saving a memory, and goes on saying it after its end until the page has read what it saved, or that read has failed. In a reply that had ended when the chat was opened it says Loading a memory.
- The page reads the saves of the open chat apart from its messages: when the chat opens, at each look at the page, when such a step ends while the reply runs, and after each reply that ends. A look here is also a click into a window that was in view all the time. An opened chat shows once both are there, or 1 second after its messages; its saves then say Loading a memory until they come, and Saving a memory in a reply that runs. Only the answer to the newest read counts. When a read fails, nothing is said and the lines stay as they were. The page asks once more after 3 seconds, unless a newer read went out, and then again at the next look. A save that was undone in another tab shows as Undone after the next look.
- Undo at the end of such a line [takes the save back](#undoing-a-save-and-pinning), as long as the server says that it can. The line then says Undone, and names what is remembered again. Each answer to an undo, unless it says that the login has ended, sends a read of the saves, which the other lines follow. When the undo is refused because the memory changed since, the reason stands under the line until the read after that one. An undo that was made before is told in the page's status line, and a memory that was deleted shows on the line. When no answer came, the page reads the saves once and shows what is true: the line has changed, or Undo is back and says so. It never sends an undo again by itself. A press on Undo, or on a button of a pin, counts only 400 ms after its own line said something else, after any such line came, went or changed its height, after a chat that follows a reply moved by 22 px or more, after something that reaches into the view or stands above it changed its height by as much without the list making up for it, or after a line in view was moved as far by anything but the owner's scroll, such as the result of an open step.
- A pin that the agent suggests waits under the line of its memory for a yes or no: Pin or Do not pin. It waits as long as it takes, also after a reload, and stands only at the last line of the memory that is not undone. Once answered, the line says Pinned or Not pinned, with one button for the other answer, Remove pin or Pin, which changes it at once. That button is there until the chat is left. After that a pinned memory still says Pinned, and an unpinned one says nothing. When no answer came, the page reads the saves once, and shows what is stored or brings the buttons back and says so. It never sends the answer again by itself.
- For a screen reader the page's status line tells what a reply saved once, with the reply's end: the memory, or how many there are, whether a pinned one was replaced, and whether a suggested pin waits for an answer. Only memories that are still current then are told. One that the page learns of later is told alone. Lines that were there when the chat was opened, a repeat that replaced nothing and what another tab did are not told. Behind the drawer or a dialog the words wait until it closes.
- A press on the line of any other step opens it: one step shows what it was given and its result, and several show a row each, which opens in the same way. A subagent also shows the steps directly under it, as lines by the same rules. All of it is text only. A long text shows its first 12 lines or 600 characters until Show all. The page reads the step from the server only when the chat came with a part of it. What was opened stays open while the reply goes on, and later steps get lines of their own below it. A chat opened again has every line closed.
- An opened command also shows its [explanation](#explaining), above the command, and the agent's own note about it, below. The press that opens the command asks for the explanation, once until the page is reloaded, also when the chat is left and opened again. The first request for a text makes a paid call. A command that is only listed asks for nothing, and after a failure only Ask again asks once more. A command whose input was too large to keep has no explanation.
- A sent message shows its [files](#files) above its words: first the pictures, then a row for each other file with its name, type and size, such as PDF, 1.2 MB. Files sent without words stand alone. One picture has a room of 240 by 180 pixels, several have squares of 116 in two columns, smaller only in a narrow message. The room is there before the picture is, so nothing in the chat moves when it comes, and the picture stands whole in it. A picture that was drawn again before the upload comes from a small drawing that the page keeps until it is reloaded. The server is asked for any other one, only when it is about to come into view. One that did not load keeps its room and says Did not load. A press on a picture opens it whole over the page, with its name, Save and Close, and saves nothing. One that did not load is asked for again then. A press on another file saves it under the name it was sent with. The page never opens it. In a name, a character that turns the writing direction shows as its code, but the saved file has the name without the code.
- A chat is named by its [title](#titles), and until it has one by the start of its first message. One whose first message was files without words is named by when it was started, such as Chat from 24 Dec, 09:05, written as the device writes a date, with the year when that is another one. A chat with no message is not in the list and is headed Chat, and so is a chat of files without words until the list has read it.
- A rule with one sentence under it marks where the chat was [cleared](#clearing) or [compacted](#compacting). What stands above it stays as it was, and a command that waits there can still be decided.
- A list that stands at its end follows the reply. Scrolling up stops that, and so does a finger held on it while more comes, or opening a long command, the second step of Always allow, a step line or Show all of its text. Go to latest leads back to the end. It floats over the end of the list, but hides while the button of a meeting's point list is in its place there, and while a command waits for a decision it stands in a strip above the message box, unless the chat is too low for that, as over a keyboard with large text, where Show waiting command floats in the place of Go to latest, at the end of the list, while no waiting card is in sight. Show waiting command, at the left of that strip, puts the card of the next waiting command at the top of the list and gives it the focus; after the last comes the first, and the list no longer follows until it is at its end again. The text that is read stays where it is when the strip comes or goes, unless the list follows its end, and for 400 ms after Show waiting command came or went neither of the two buttons takes a press. Lines that become one leave the text above where it is, also when the reply ends.
- Nothing in a reply runs or loads by itself. HTML shows as text, and an image becomes a link to its address.
- A reply that could take the browser too long to format is plain text under a note, with every word kept. The page formats a reply in pieces, cut at blank lines where a new block begins. For each piece it multiplies its length by the number of its marks, which are all characters that are no letter, digit or space, line ends and tabs included. It adds 120 for each character and 2,200 for the piece. An open bracket also adds the square of the number of spaces from it to the next blank line, since the parser reads the words after it again and again. Fenced code that a piece begins with counts for its length only. A reply whose sum is over 12 million is plain. So a list of 34 steps, a table of 12,000 characters and 99,000 characters of words stay formatted, and neither 3,500 brackets nor 3,500 words after one do. Steps and cards cut a reply into texts, and each is counted by itself. Texts whose sum is over 3 million are also added up: from the one that takes them over 12 million together, each such text is plain. A second limit of 24 million holds for all texts whose sum is over 400,000, with 200 more for each table cell. So 300 texts of 1,000 characters stay formatted. A text that turned plain stays so while the reply grows, and turns no text above it plain. Code alone, with plain line ends, is formatted at any length, and 100,000 characters of it can take over half a second. Text directly above code makes the code count in full. Text directly below it counts together with the code. A reply with `]:` outside fenced code, as in a link address (`[1]: https://a.example`), is not cut, so all of it counts as one piece. A reply just under the limit that is made to be slow still holds the page for about 1 to 1.5 seconds on a desktop, and longer on a phone. Several such replies in one chat add up. The browser also takes long to lay out one long text in letters that come from another font, as those of Bengali, Hindi, Arabic or Hebrew do, and emoji, or one that changes often between two alphabets, such as Latin and Cyrillic. A reply is plain when such letters and changes in one block, times its length, are over 50 million, which a paragraph of about 8,000 Bengali characters reaches. Such plain text, and a message of the owner like it, is drawn in pieces of at most 2,000 characters. Each begins a new line, and ends at a line end or between two words where there is one.
- A [command](#commands) that waits has a card in the reply, where it was asked for: its [explanation](#explaining), the exact command, why it waits, and Deny and Allow. Deny can be pressed at any time. Allow can be pressed once no reply runs, no other decision is on its way, the explanation is there and the whole command was shown. A press counts only after the button has stood still for 800 ms, and 800 ms after the page has uncovered it. Allow covers one run. To [always allow](#always-allow) the command takes two presses: Always allow this command, under the two buttons, first puts in their place what that means, over Cancel and Always allow, and only the second press sends it. It is offered when Allow can be pressed. A command that uses sudo or touches a protected service always asks, and so does each command in a chat that [read code](#which-commands-wait); one whose text is already always allowed needs no offer: the card says so in the place of that button. It is undone with Remove in Always allowed commands, below the chat list. A command that can never be allowed, as every sudo command for now, has a card that says so, with neither button and without why it waits. After a decision the card says what was decided and whether the command ran, and also that the command runs without asking when it is [always allowed](#always-allow). When the answer to a press is lost, the page reads the chat again and sends nothing by itself.
- The message box has the field at its full width, and under it a row with the model and effort of the next message, such as Sonnet, medium, how full the context is, such as 42% full, Files, and the Send button. In a low, wide page, as on a phone held sideways, all of it stands in one line, unless a file is chosen. A press on the model and effort opens a sheet, from 900 px a panel over them, with Sonnet, Opus, Haiku and Fable, and low, medium, high, xhigh and max. A press on one chooses it and closes the sheet, also while a message is sent or a reply runs, and counts from the next message. Each chat keeps its own choice until the page is reloaded. A chat starts from what its last reply was asked of, a new chat from Sonnet, medium. What was chosen in the new chat goes along into the chat its first message makes.
- Files opens the device's own chooser for one file or several, and files pasted into the field are added too. When the clipboard holds text as well, only the text is pasted. On a computer, files can also be dropped anywhere on the page: while they are held over it, the message box says so. Over an open dialog, or a chat that has not loaded, a drop does nothing. A folder is not sent. Each file has a row above the words, with its name, how it stands and Remove, and a picture has a small one of itself. The page uploads the files at once, one after another, before the message is sent. Send waits until each is there, and a press before that says why and brings the first file that failed into view. A file without an answer, or one the server failed on, has Try again. One the server refused for what it is says so in the server's words and can only be removed. The words stay in the box in both cases. Files can go without words, and a command such as `/clear` leaves them in the box.
- The page holds to four limits by itself: 5 files in a message, 7 MiB for a file, no empty file, and 3,000 pixels for the longer side of a photo, which it makes smaller. Every other limit is the [server's](#files), and its sentence stands in the row of the file, or over the box when it is about the [whole message](#sending).
- A still picture is drawn again before the upload, however small it is: JPEG, PNG and WebP, and HEIC and AVIF where the browser can read them, which become JPEG. The place it was taken and all other camera data then stay on the device. One that is still over 7 MiB is drawn once more, as a JPEG of lower quality. A JPEG, PNG, WebP, HEIC or AVIF that cannot be drawn again is not uploaded, nor is a TIFF or a raw photo built on it, such as DNG, CR2, NEF or ARW. A GIF, an animated PNG or WebP, a PDF and a text file, also an SVG, go as they are, with whatever is in them, such as the place in a PDF made from a photo. A picture of any other type, such as the raw photo CR3, goes to the server as it is too, which refuses it and keeps nothing.
- How full the context is comes from the last reply that told it. It is 0% full in a new or just cleared chat until a reply has ended there, and ?% full when none of the replies ended since the last clear has told it. A press on it opens a sheet, from 900 px a panel over it, with three parts: what the model holds and what it is made of, what the replies of the chat have cost since it began and how much of their input came from the cache, and how much of this cycle's [credit](#agent) is used and when the next cycle starts. The size and the cost change once a reply has ended and the page has read the chat again, not while it runs. The page reads the credit when it opens, after each reply that ends in it, when the sheet opens, and with Try again in the sheet after a failed read. A figure that is not known says Not known, never $0.00, and a cost that holds an [estimate](#agent) has `about` before it.
- Another model has to read the whole chat again at full price. When the chat holds 50,000 tokens or more, the page asks before it changes the model: Change to Opus? It names the number of tokens, and Keep Sonnet leaves the choice as it is. When the chat has grown that long only after the choice, here or on another device, Send asks the same; Keep Sonnet then sets the choice back to the model that has the chat, and the text stays in the box. The page goes by the size it last read, so a chat that has grown since then is not asked about until the page has read it. The effort is never asked about, nor a message that may have arrived and goes again.
- `/` as the first character of the message box opens a list of commands over the box: `/clear` and `/compact`, `/context` for the sheet of context and cost, `/model` for the sheet of model and effort, and `/effort` for the same sheet, started at the effort. Typing on narrows the list. A press on a row uses it, as do Enter for the marked row, which Up and Down move, and Send for a whole name. Using a command empties the box, and when its sheet or question closes, the focus is in the box again. Escape closes the list and keeps the text; it opens again once the text is `/` alone. A blank, a line break or a second `/` closes it too, so `/etc/hosts` goes as text, and so does a name that no command has. Until Escape has closed the list, a part of a name cannot be sent. Words after a command, such as `/model opus`, are not sent, and the box says so. The list lies over the messages and over Deny and Allow, and a button it uncovers waits its 800 ms anew.
- `/clear` makes the model start anew and keeps every message on the page; what it does on the server is under [Clearing](#clearing). `/compact` lets the model go on from a summary, which is [paid](#compacting) and runs like a reply: it can be stopped, and it puts an archived chat back in the list. Both first ask, and `/compact` names the size of the chat where it is known. Cancel has the focus, and only the other button sends the request. Taps that began before the question came and go on at the same place, less than 800 ms apart, do not press it. While a reply runs, or when the model holds nothing of the chat, the box says so and there is no question.
- After a refused `/clear` or `/compact` the box gives the reason, and the command stands in it again, unless something else was typed. When no answer comes, the page never asks for the same again by itself. It reads the chat until that tells whether the chat was cleared or compacted, and nothing can be sent until then. If it was not, the box says so and the command is back; the page looks once more 3 seconds later.
- A message that may have arrived without an answer goes again with the model and effort it had at first. When something else is chosen by then, the box says so: This message goes again with Sonnet, medium. Opus, high counts from the next one. Changed words make a new message, which goes with what is chosen.
- Text and files not sent yet are kept in the browser, for each chat and for the new chat: of a file its id, name, type and size, never its bytes. A file that was still on its way when the page was closed or reloaded has a row that says Did not arrive. Choose it again. Until it is removed, Send waits. Remove takes a file out of the message only: the server keeps it for [24 hours](#files), as every file that is not sent. Send shows the message in the chat at once. If it was not sent, it goes back into the box with its files, and a repeated try never sends it twice. When that happens while another chat is open, the page says Not sent when its chat is opened again, also after a reload, until the text is changed or sent.
- When the server no longer has a file of a message at Send, the page uploads it again when it still holds the bytes, which is the case for a file chosen in this tab since it was last loaded, and the message waits for another press on Send. Else the row says No longer on the server. Choose it again.
- Under the last reply of a chat, when it failed or was cut off by a restart of the server, stands Edit and send again. It does not stand there after Stop, or when the reply answers no message, as one to `/compact` or to an allowed command. A press puts the words and files of the message in the box, and nothing goes before Send is pressed. It goes as a new message, which is paid like any other, and the first one stays in the chat with its failure. With words or a file in the box already, the press changes nothing and the box says so. A sent file belongs to its message for good, so the page reads each one from the server and uploads the same bytes again. A PDF then counts a second time towards the [14 MiB](#sending) of the chat. A message with more than 7 MiB of PDFs therefore goes again only after `/clear`, which leaves the files in the box but takes the place of the words, and after which the button is gone.
- A tab reads the list and the open chat again when it is looked at again. While a message is on its way, a look reads only the saves of memories, and the chat is read after the answer to the message. The tab also reads the chat once after each reply that ends in it, 3 seconds later when the reply was stopped elsewhere. A look at the tab within those 3 seconds reads only the saves of memories. When one of these reads of the chat fails, the tab asks again after 3 seconds. It also reads the chat when no list has it, and when Archive, Put back or Undo finds it deleted. Only the server's 404 to a read of the chat or to a message shows that the chat is gone: This chat was deleted. Its row then leaves the list. An address without a chat says This chat does not exist. Both offer New chat, take no message, and drop the text and files not sent to that chat from the box and from the browser. Where there was something, the page adds: What you had not sent is gone too. Any other failed answer keeps the text.
- Each row of the list and the title of the open chat have a menu with Archive, or Put back for an archived chat. An archived chat is under Archived, at the foot of the list, and a new message or `/compact` puts it back. An open archived chat says so above the message box, with Put back or Undo. The row of a chat just archived offers Undo until the drawer closes, a chat is opened, New chat is pressed, the browser goes back or another view of the list is opened. A row put back under Archived offers Undo until the view is left, the drawer closes, a chat is opened, New chat is pressed or the browser goes back. A row that leaves either list closes up.
- Each of these menus also has Delete. A question names the chat, and only its Delete sends the request, once it has stood still for 800 ms. Where another chat in the list has the same name, archived or not, the question also says when this one was started. When a reply of the chat runs, the question says that it is stopped first; for a chat that is not open, the page reads the list for this when the question opens. A chat named by its start is asked about as in Delete the chat from 24 December, 09:05?, without quotation marks and without that sentence. After a delete from a row the list stays in the view it was in, and a drawer stays open. If the deleted chat is open at that moment, the page goes to the new chat. In every case the page removes from the browser the text and files not sent to the deleted chat, ends its uploads, and removes what it kept of that chat's first message. What was written or chosen in the new chat stays. A first message still on its way to the deleted chat goes with it and does not come back into the box. A chat the server no longer has counts as deleted. When a memory was kept and no earlier try may have deleted the chat, the question first says that the memory may be gone too, and only Close is left. After a delete whose answer did not come, the question says that the chat may already be deleted. The question also lists the [memories of the chat](#the-memories-of-a-deleted-chat), as the next entry says.
- Each time the question opens, the page reads the memories that would go with the chat and those that stay, each of the latter with the server's reason. Delete can be pressed only once this list stands. Each memory that goes has a button Keep, which says Kept once pressed. Nothing is sent before Delete, which then sends the id of every listed memory once, as deleted or as kept, and which of them were shown as pinned, or empty lists when there is none. When the memories have changed meanwhile, or one that would go was pinned, nothing is deleted: the new list stands in the question, with New in this list over what the one before did not have. What was kept and is still in it stays kept, and Delete has to be pressed again. When the answer to a delete does not come, the list and the choices stay for another try, which sends the same: what was kept can no longer be changed then, unless the server's refusal shows that the chat is still there. When the memories cannot be read, the question says so and offers Try again. Closing the question drops the choices, so a press beside it closes it only while nothing is kept. After a delete the page's status line, or that of the list for a delete from a row, says how many memories were kept. A chat found already gone gives no number. Archiving a chat reads no memories.
- The [first meeting](#first-meeting) opens by itself, once. The page asks for it when the server says that it is due, the page was loaded at the bare address, the message box is empty, and the owner has not pressed, typed or scrolled since. Until the answer the page shows what it always shows there and can be used. All of that is asked again when the answer comes. When it still holds, the meeting opens as a step of its own, so Back leads to what was there, and the focus stays where it was. When it does not, the page stays and says that Gengar would like to get to know the owner, and that First meeting is in the chat list. A page that is not in view asks once it is. Another tab or device that comes second shows nothing of it.
- Under Memories, the foot of the list has one row for the [first meeting](#first-meeting). It says what a press does: `Start the first meeting`, `Carry on the first meeting` while one is not finished, `Carry on the new meeting` when an earlier one was finished, or `Run the first meeting again` after one was. When the owner has gone on to something else before the answer comes, the page stays there and says that the first meeting is in the chat list. A meeting has no button that ends it early: whoever leaves it carries on later, from this row or from its own in the list. It is finished once the list of what Gengar understood is [saved](#saving-what-a-meeting-understood) with the button under it.
- In a meeting that is not finished, Skip this question stands above the message box while the box is empty, no reply runs and no list is open. It sends `Skip this question.` as a message. When that cannot be sent, the words stay in the box.
- Under Archived, the foot of the list has Always allowed commands. It shows in the place of the list what [runs without asking](#always-allow) in every chat and every run of a loop that has read no code, newest first: each command, cut after 3 lines until Show the whole command is pressed, the day it was added, or the time of today, and Remove. Remove asks nothing. The commands are read each time the view opens, after an Always allow on a card, and when the page is looked at again. When they cannot be read, the page says so and shows none. After a removal whose answer did not come, it says that the command may already be removed, and reads them once more.
- The bare address leads to the chat last open in that browser. After New chat it stays the new chat.
- The [memories](#all-memories-and-one-memory) have addresses of their own: `/memories` for all of them, `/memories/map` and `/memories/list` for one of the two views, and `/memories/<id>` for one memory. The chat stays open behind such an address, with its half-written message, its chosen files and its running reply.
- `/memories/map` shows the map and `/memories/list` the list. `/memories` opens with the map on a wide screen, where the chat list has its column. On a phone it opens with the map up to 50 current memories, and with the list when there are more. This is decided once, when the memories have loaded. Map and List over the two switch between them: the address changes without a step in the browser's history, and each view keeps its place and the list its search until the page is left. Without a memory there is no such choice.
- The map has You in the middle and a dot for each memory of the list. The stronger a memory is, the closer to You, the larger and the more violet its dot; a pinned one has a hole. A dot stands in the direction of its first topic, whose name is at the edge, and lines join the names of topics that are linked. Names that have no room are left out. The same memories always give the same map, and a corrected one keeps its place.
- A tap on the map chooses a memory, and never opens, pins or deletes one. With one dot in reach of the finger it is that one, with several the nearest of them, and on the name of a topic the strongest of that topic. A strip under the map shows the chosen memory in two lines, and over them its strength, its kind and where it stands, such as `3 of 50`, `1 of 14 here` or `1 of 18 in Tea`. Previous and Next walk along that row, round at its ends; with nothing chosen Next starts with the strongest of all. The row keeps its order while memories are pinned or read again. Pin and Open act on the chosen memory. The choice stays over a look at the list and at the memory, and goes once the memory is gone; Next then goes on from its place in the row, or with the strongest of all when nothing is left there. What a later read brings waits while a finger is on the map. When a pin fails after another memory was chosen, the strip says so in the place of the line over the text, until the next choice.
- One finger moves the map and two zoom it, up to 16 times. A mouse drags it, and its wheel zooms around the pointer; with Ctrl or Meta the wheel zooms the page. Zoom in, Zoom out and Whole map under the map, or in the row over it on a phone held sideways, do the same with a press: by 2, around the chosen memory while it is in view, else around the middle. Zooming in brings names that had no room. The name of a topic that covers the chosen dot goes, unless it has the focus. Whole map also lets the choice go. Zooming out comes back to the middle from 1.5 times on, and at the end the whole map stands there again. When Previous, Next or the name of a topic chooses a memory outside the view, the map moves until it is inside. A zoomed map also moves when the owner's own pin, or a turn of the phone, would take the chosen dot out of view. Everywhere beside the map a pinch zooms the page, and while the page is zoomed fingers move the page and not the map, which then only takes taps. A reload starts with the whole map.
- When a pin, a correction or a later read changes the strength of memories, their dots glide to their new places in 280 ms, nearer to You or further away, and their size and colour change on the way. All others stand still, except where new or deleted memories give a topic another room in the circle: its dots are there at once. A new dot shows and a deleted one goes at once, and the first picture of a visit does not move. A tap counts for the dots as they are drawn at that moment: they stand still under a finger and go on once it is lifted. Another change on the way leads a dot on from where it is. With reduced motion every dot is at its new place at once.
- `browser-tests/memory-map-speed.spec.ts` measures the map and the list at 390 px with the processor slowed 4 times, and prints each time. On a small computer with a slow processor and no graphics card, the page worked at most 31 ms for 95 % of the drawings of 500 memories while a finger moved the map, and at most 27 ms while two zoomed it; the limit is 33 ms, and only CI fails over it, since a slower computer can need longer. The drawings came further apart than that, 95 % of them within 48 ms when moving and 36 ms when zooming. A real phone was not measured. The first rows of the list stood 0.4 s after the answer with 500 memories, of at most 1 s, and 0.5 s after it with 2,000, of at most 3 s. With 2,000 a tap showed its memory within 0.2 s, of at most 0.5 s.
- The list holds the current memories, grouped by their strength in words: Pinned, Strong, Clear, Fading and Faint, the strongest first in each group and equal ones newest first. An empty group is left out. At most the 2,000 strongest are listed. `Memories`, at the foot of the chat list, leads to them. The first 100 rows are drawn, and Show 100 more draws the next. The way back from a memory leads to the same place in the list, and Back to chat to the chat that was open before.
- A field over the list searches all memories and shows at most the 20 closest, the best first. Clear, an empty field or Escape brings the groups back at their old place. The words stand in no address and are not kept over a reload. The way back from a memory that was found searches for them again. A search that failed keeps its words and is sent again only by the owner. After an ended login the search says so and does not reload the page itself; the next read of the list does.
- `/memories/<id>` shows one memory: its text, its strength, its kind, its topics, the day it was saved and when it was last used. That day is named Learned, or Changed for a version that replaced another, or Saved when the part of the history that is read does not tell which. A memory that the owner corrected keeps the day it had. Ends shows only for a plan or a project that has a last day. An older version leads to the newer one, or says that it was deleted. A row of the list leads there, and Open under the map.
- A memory is pinned and unpinned from the list, from what a search found, under the map and from its own page. A row keeps its place and its group until the next read, so several can be pinned one after the other. When the answer is lost, the page reads the memory once more and tells what it found; a pin is never sent again by itself.
- Export as md, over the map and the list, opens a sheet that makes one zip: a Markdown file for each topic and an index, with the replaced memories when that is chosen. A second press saves the file. A file that was not saved is gone once the sheet is closed. The server [keeps no copy](#exporting-the-memories), and nothing is read back from it.
- Correct, on the page of one memory, puts a field in the place of its text: one line of at most 300 characters. The [rules of a save](#memory) hold for it. The [new version](#correcting-a-memory) takes the place of the old one, whose text stays in the history. When the memory changed meanwhile, nothing is saved, and the page shows its text as it is now before another save. What was typed is kept in the open tab until it is saved or cancelled, also when the page is left, and never in the browser's storage: a reload drops it. When the answer to a save is lost, the page reads the memory and compares its text with what was typed. It then says that the correction was saved, that it was not, or what the memory says by now, and when that read fails, that this is not known. A save that fails after its page was left is told over the map or the list, with the text of the memory unless it was deleted meanwhile.
- A memory is deleted after a question that names it, with its [whole history](#deleting-a-memory), and is not [learned again](#memory) from the same message. When the memory changed meanwhile, nothing is deleted, and the question shows it as it is now. After a lost answer the page reads the memory once and tells whether it is gone. The page never sends a delete again by itself.
- Under that stand the chats the memory came from, each named once as a link with its newest day, and marked archived when it is. A memory without a chat says either that its chat was deleted or that it was saved before Gengar kept the chat of each memory. Then comes its history, newest first, at most 200 entries: what happened on which day, with the text before each change.
- The [reminders](#reminders) have a page too, `/reminders`, which the link Reminders and loops in the foot of the chat list opens, directly over Memories. The chat stays open behind it. Over the list, Reminders and Loops lead from one list to the other. One list holds what is Due, newest first, what is Coming up, by its next time, what is Paused, and what was Done or deleted in the last 7 days. Under the words of a due or coming one stands its time in full, such as `Mon 4 Jan 2027, 09:00`, and its repeat; a snoozed one says until when, a paused one only its repeat, and a done or deleted one which of the two it is and the day it goes. The page says once that times are Kolkata time. A due one also says when its notification was sent late, and when no device had notifications on or none could be reached. One that the agent set in a chat that holds text that is not yours says so, until its words are changed. The page reads the list as it opens and at each look.
- A press on a row opens it, and a due one is always open. An open row has the words in full and Edit, Pause or Resume for one that repeats, and Delete. A due or snoozed one also has Done, and Snooze for 30 minutes, 2 hours or until 09:00 of the next day, as far as that ends before its next time. One that is done or deleted has Set again alone, which opens the form with its values, and saving brings it back. Delete asks nothing for that reason. What a press did stands under the list until the next press. A press that was not saved says so in its row, and is never sent again by itself. Nothing counts for 400 ms after the list changed, so a second tap never meets the row that moved up.
- New reminder, Edit and Set again open a form in the place of the list: What, at most 200 characters, Day, Time, Repeat, and On with the weekdays for every week. A new one starts at the next full hour that is at least 30 minutes away. The browser says when What, Day or Time is missing, and the server's own sentence says everything else, such as that the time has passed; what was typed stays. When no answer came, the form says that it is not known whether it was saved, and the same press again never sets a second reminder. Cancel, Escape and the browser's Back close the form and drop what was typed.
- `/reminders/<id>` is the same list with that row open, at the top and marked. When there is no such reminder, the page says that it is gone.
- The [loops](#loops) are on the page at `/loops`, which Loops in the row over the reminders opens. One list holds the loops that need you, those that are coming up, the paused and the ended ones, and those that were deleted in the last 7 days. New loop opens a form in the place of the list, and Change under it sets the [limit for all loops](#what-loops-may-spend). A press on a loop opens its own page, with its task, its limits, what it said last and its runs. There it is paused, resumed, edited, deleted and set again, and a press on a run shows that run like a chat, with the command that waits.
- What the agent did with a [reminder](#setting-reminders-in-a-chat) stands in the chat as a line of its own at the place of its step, and is never folded away: that it was set, changed or deleted, the words and the time in full, with the repeat of one that repeats. A change also says what was there before. For one that was changed while it is paused the line says Paused in place of the new time, and `It was paused, and comes again after Resume under Reminders.` Words that this chat [is not told](#setting-reminders-in-a-chat) are not in the line either: `Words not shown here. They were set in a chat with text that is not yours.` The line is drawn from the stored answer of the tool, not from what the agent says, so a wrong day is seen even when the reply names another. Show reminder leads to its row. In a chat that also holds text that is not yours, the line of a new reminder says so and asks you to check the words and the time. When the answer was cut off before it was stored, the line says so and leads to the reminders. A call that was refused is a failed step like any other.
- While a due reminder reached no device, a notice over the message box says so in any chat, such as `A reminder is due and did not reach you.`, with Show reminders. It comes at the next look, and within a minute while Gengar is in front. It goes when the reminder is done, snoozed, deleted or gets another time. It comes from the page's own read of the reminders, and does not show on the pages of the memories and the reminders.
- A notification of a [reminder](#the-schedule) or a [loop](#what-a-loop-tells-you) is shown by a service worker, `web/public/service-worker.js`, which the built page registers when it starts, and which works while no page is open. Every push shows one notification, and one that cannot be read says `Reminder`. Where the browser shows buttons in notifications, that of a reminder has Done and Snooze 30 min. A press that got through closes it and says nothing. After any other, as when the login has ended, a notification in the same place says `Not marked as done` or `Not snoozed`, and nothing is sent again by itself. Where the server refused it, as when the reminder was changed or deleted meanwhile, or comes again before the snooze would end, it says that this can no longer be done and does not ask for the same press again. A tap on it leads to the reminder's row, also where there are no buttons, as on an iPhone. Where the worker takes the tap, a page that is open comes to the front and shows the row without loading anew, so what was typed in a chat or for a memory stays. Safari shows the notification and opens its address by itself, without the worker, so there this is not promised. An open form in which something was changed is laid aside by the tap. What became of its save stands under the list. A tap on that of a loop opens the loop, or the run that it is about, in the same way. A tap opens no address but those of the reminders and the loops, and any other leads to the reminders. What a locked phone shows is set in the phone: it can show the words of a reminder there, and can take Done and Snooze without being unlocked. Hide the words in notifications, on the page, keeps the words out. The worker keeps nothing for use without a connection, answers no request of the page and writes no log. `npm run dev -w web` registers it only when notifications are turned on there.
- A form of a reminder or of a loop in which something was changed is laid aside when you go elsewhere: by Back to chat, by a link of the chat list or by a tap on a notification. Its button then says Go on with the new reminder or Go on with the new loop, over its list, or Go on with Edit or Go on with Set again, at the reminder or the loop that it is about, and brings it back with what was typed. Nothing is sent by itself. Cancel, Escape and the browser's Back out of the form close it and drop what was typed, and so does a reload. A form in which nothing was changed is dropped, and so is Edit of a loop that was deleted meanwhile.
- Notifications, at the foot of the reminders and of the loops, says whether this [device](#devices-that-get-notifications) gets them, whether they are blocked and where to allow them, or why its browser cannot get them: an iPhone or iPad can only when Gengar is opened from the home screen. Turn on notifications asks the browser, which nothing else here does, and then the device shows one notification, `Notifications are on`, as an example. It shows that this device displays them, not that its push service delivers. Turn off turns this device's notifications off. The example goes when the device goes off, there or at the page's next look. Hide the words in notifications holds for all devices and is saved with the press. Under it stand the quiet hours, such as `Quiet from 22:00 to 07:00. Loops run, but tell you nothing until then. Reminders still come.` Change opens the fields From and To, in Kolkata time, and Turn off ends them with the press. While they are off it says `No quiet hours. Loops can notify you at any time.`, with Set quiet hours. While no device is on it says `Quiet from 22:00 to 07:00, once a device gets notifications.` or `No quiet hours.` Two equal times are refused. Where a save got no answer and the page then reads the hours that were sent, the setting closes as after a save; so does the limit for all loops. Where the settings could not be read, neither the quiet hours nor the choice to hide words is there. With other devices on, it says how many, and Turn off on the others leaves none of them on. That is there also in a browser that gets no notifications itself, so a lost phone can be turned off from any. Where this device was turned off meanwhile, or turned on, no other is, and the page says how this one stands now. A press that was not saved changes nothing and says so, with `Not saved. Your login has ended.` where that was the reason, and a browser that does not reach its push service is named as the reason. While no device is on, a line over each list says that its reminders, or what its loops say, show only here. Else another line says it where notifications were turned on in this browser and it is found off without a press on Turn off, as after a press on another device. That one stays until the device is on again or the owner presses Leave off. Turn on notifications in the line leads to this part and asks the browser nothing itself. The count of the devices then says that it can include this one from before, also after Leave off. For this the browser keeps one mark, without an address or a key; a browser that keeps nothing loses only the line and that addition.
- When the login has ended, the page reloads once to log in again. If the login is still refused, or the page holds a typed correction of a memory that is not saved or an open form of a reminder or of a loop, or an open setting of the quiet hours or of the limit for all loops, it says so beside a button that reloads. Over such a correction, or while such a form is laid aside, it also names what logging in here drops, and says that a login from another tab keeps it; an open field says so before a save. Once the page is looked at again and the server answers, the notice goes.

The server serves the built page from `web/dist` on its own address, behind the same login as the routes:

| Address | For |
|---|---|
| `/` | a new chat |
| `/chats/<id>` | the chat with that id, 1 to 18 digits |
| `/memories` | all memories, as a map or a list |
| `/memories/map` | all memories as a map |
| `/memories/list` | all memories as a list |
| `/memories/<id>` | the memory with that id, 1 to 18 digits |
| `/reminders` | all reminders |
| `/reminders/<id>` | all reminders, with the one of that id open, 1 to 18 digits |
| `/loops` | all loops |
| `/loops/<id>` | the loop with that id, 1 to 18 digits |
| `/loops/<id>/<run id>` | that run of the loop, each id 1 to 18 digits |

The server does not check that the chat, the memory, the reminder, the loop or the run exists: the page opens, and `GET /api/chats/:id` or `GET /api/memories/:id` answers 404. The page looks a reminder up in its list.

Each answers with the page document, which a browser checks for a new version each time (`Cache-Control: no-cache`). The other files of the page keep the paths they have in `web/dist`. The server lists them when it starts, so it is started again after a build.

Every answer for the page and its files carries three headers:

- `Content-Security-Policy` — the page loads scripts, styles, images, data and its manifest from this server only. Inline scripts and styles are refused, and no other site can show the page in a frame.
- `X-Content-Type-Options: nosniff` — a browser goes by the type the server names.
- `Referrer-Policy: no-referrer` — a link to another site does not tell it the page's address.

## Routes

Bodies are JSON, except the bytes of a [file](#files) and the zip of an [export](#exporting-the-memories). Field names are camelCase, event names are snake_case, and every id the server gives is a string of digits. Every request but a `GET` needs the page's own `Origin` header, also one that changes nothing, such as a search. Every answer of these routes has `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, errors and the event stream included. Apart from `GET /healthz`, which answers 200 `{ "ok": true }`, and the addresses of the [page](#page), an address or method not listed here gets a plain 404 without them.

| Route | Answer |
|---|---|
| `POST /api/chats` | 201 `{ id }` |
| `GET /api/credit` | 200 `{ usedUsd, sizeUsd, cycleStart, cycleEnd }`, the [credit](#agent) used this cycle |
| `GET /api/chats` | 200 `{ chats }`, newest first and without the [runs of loops](#the-chat-of-a-run), each `{ id, title, firstWords, beganWithFilesAlone, hasRunningReply, createdAt, archivedAt }`. `archivedAt` is null unless the chat is [archived](#archiving). `title` is null until the chat has [one](#titles). `firstWords` is the start of the first message, up to 80 characters, and is empty when the chat has no message. `beganWithFilesAlone` is true when the first message has at least one file and no text but blanks; `firstWords` is then empty or holds only blanks. `hasRunningReply` is true while a reply of the chat runs |
| `GET /api/chats/:id` | 200 `{ messages }`, oldest first |
| `GET /api/chats/:id/memories` | 200 `{ deleted, staying, olderVersionsNote }`, the memories that a [delete](#the-memories-of-a-deleted-chat) of the chat would take and those that would stay |
| `GET /api/chats/:id/memory-saves` | 200 `{ memorySaves }`, the [saves of memories](#the-saves-of-a-chat) that the chat made, oldest first, as they stand now |
| `DELETE /api/chats/:id` with `{ deletedMemoryIds, keptMemoryIds, pinnedMemoryIds }` or no body | 204 once the chat is [deleted](#deleting). 428 or 409 when its [memories](#the-memories-of-a-deleted-chat) are not confirmed |
| `POST /api/chats/:id/archive` | 204 once the chat is [archived](#archiving) |
| `POST /api/chats/:id/unarchive` | 204 once it is out of the archive |
| `GET /api/meeting` | 200 `{ isOpeningDue, unfinishedChatId, wasFinished }`, how things stand with the [first meeting](#first-meeting) |
| `POST /api/meeting` | 200 `{ chatId }`, the unfinished [meeting](#first-meeting), or a new one when there is none |
| `POST /api/meeting/opening` | 200 `{ chatId }`, the new chat of the [first meeting](#first-meeting) that opens by itself, or 409 when that is not due |
| `GET /api/chats/:id/meeting` | 200 `{ meeting }`, null for a chat that is no [meeting](#first-meeting), else `{ isFinished, list }` |
| `POST /api/chats/:id/meeting/lists/:listId/save` with `{ kept }` | 200 `{ savedCount, isRepeat }` once the kept points of the list are [memories](#saving-what-a-meeting-understood) and the meeting is finished |
| `POST /api/chats/:id/messages` | takes `{ text, sendId, files?, model?, effort? }`; 202 `{ replyId }`; see [Sending](#sending) |
| `POST /api/chats/:id/compact` with `{ lastMessageId? }` | 202 `{ replyId }`; see [Compacting](#compacting). 409 when the chat has a newer message than that one |
| `POST /api/chats/:id/clear` with `{ lastMessageId? }` | 204 once the chat is [cleared](#clearing). 409 when the chat has a newer message than that one |
| `GET /api/replies/:id/events` | 200 and the reply's events as a stream |
| `POST /api/replies/:id/stop` | 204 once the reply has stopped and is saved |
| `GET /api/tool-calls/:id` | 200 and one [step](#steps) with all that is stored of its input and result |
| `POST /api/commands/:id/decision` | takes `{ decision, alwaysAllow? }`; 202 `{ replyId }` for `allow`, 204 for `deny`; see [Deciding](#deciding) |
| `POST /api/commands/:id/explanation` with `{ skipIfFailed? }` | 200 `{ explanation }`, what the command does in plain words; see [Explaining](#explaining) |
| `POST /api/tool-calls/:id/explanation` | the same for the command of a `Bash` [step](#steps) |
| `GET /api/always-allowed-commands` | 200 `{ alwaysAllowedCommands }`, oldest first, each `{ id, command, createdAt }`; see [Always allow](#always-allow) |
| `DELETE /api/always-allowed-commands/:id` | 204 once the command is no longer always allowed |
| `POST /api/files` | takes a file's bytes; 201 `{ id, mediaType, sizeBytes }`; see [Files](#files) |
| `GET /api/files/:id` | 200 and the file's bytes |
| `GET /api/memories` | 200 `{ memories, count }`, the 2,000 strongest [current memories](#all-memories-and-one-memory) and the number of all current ones |
| `GET /api/memories/:id` | 200 with [one memory](#all-memories-and-one-memory), current or older, its source chats and its history |
| `DELETE /api/memories/:id` | takes `{ olderVersions }`; 204 once the memory is [deleted](#deleting-a-memory) with its history |
| `POST /api/memories/search` | takes `{ query }`; 200 `{ memories }`, at most 20 [current memories](#all-memories-and-one-memory) that are closest to the query, the best first |
| `POST /api/memories/export` | takes `{ withReplaced }`; 200 and a zip with all current memories as Markdown files; see [Exporting the memories](#exporting-the-memories) |
| `POST /api/memories/:id/undo` | takes `{ saveId }`; 204 once that save of the memory is [taken back](#memories) |
| `PUT /api/memories/:id/text` | takes `{ text }`; 200 `{ id }` of the new version once the memory is [corrected](#correcting-a-memory) |
| `PUT /api/memories/:id/pin` | takes `{ isPinned }`; 204 once the memory is [pinned or not](#memories) |
| `GET /api/memories/pin-suggestions` | 200 `{ pinSuggestions }`, the [memories](#memories) that the agent suggests to pin, the oldest suggestion first |
| `GET /api/reminders` | 200 `{ nowWords, reminders }`, the time now in words and at most 500 [reminders](#reminders) |
| `POST /api/reminders` | takes `{ createId, words, day, time, repeat, weekDays? }`; 201 `{ reminder }` once the [reminder](#setting-and-changing-a-reminder) is set, or 200 when one with this `createId` is there already |
| `PUT /api/reminders/:id` | takes `{ words, day, time, repeat, weekDays? }`; 200 `{ reminder }` once the reminder is [changed](#setting-and-changing-a-reminder), also one that has ended |
| `DELETE /api/reminders/:id` | 200 `{ reminder }` once the [reminder](#acts-on-a-reminder) has ended |
| `POST /api/reminders/:id/done` | takes `{ dueAt }`; 200 `{ reminder, wasDoneAlready }` once that time is [done](#acts-on-a-reminder). 409 when it is no longer due |
| `POST /api/reminders/:id/snooze` | takes `{ dueAt, length }`; 200 `{ reminder }` once that time is [snoozed](#acts-on-a-reminder). 409 when it is no longer due |
| `POST /api/reminders/:id/pause` | 200 `{ reminder }` once the repeating [reminder](#acts-on-a-reminder) is paused. 409 for one that does not repeat or has ended |
| `POST /api/reminders/:id/resume` | 200 `{ reminder }` once it [goes on](#acts-on-a-reminder). 409 for one that has ended |
| `GET /api/loops` | 200 `{ loops, all, zoneLine }`, the [loops](#reading-and-setting-loops), what all of them cost in this month with their limit, and the time zone in words |
| `POST /api/loops` | takes `{ createId, name, task, when, model, monthLimitUsd, lastDay }`; 201 `{ loop }` once the [loop](#reading-and-setting-loops) is made, or 200 when one with this `createId` is there already. From then on it runs and spends money |
| `PUT /api/loops/limit` | takes `{ usd }`; 204 once the [limit for all loops](#what-loops-may-spend) is set |
| `GET /api/loops/:id` | 200 `{ loop }`, [one loop](#reading-and-setting-loops) |
| `PUT /api/loops/:id` | takes `{ version, name, task, when, model, monthLimitUsd, lastDay }`; 200 `{ loop }` once it is changed. 409 when it was changed since that version |
| `DELETE /api/loops/:id` | 200 `{ loop }` once the loop is deleted and its run has ended |
| `POST /api/loops/:id/pause` | 200 `{ loop }` once it starts no more runs |
| `POST /api/loops/:id/resume` | 200 `{ loop }` once it goes on |
| `POST /api/loops/:id/set-again` | takes `{ name, task, when, model, monthLimitUsd, lastDay }`; 200 `{ loop }` once a loop that has ended or was deleted is back |
| `GET /api/loops/:id/runs` | 200 `{ runs, hasMore }`, the newest 100 [runs](#reading-and-setting-loops), or with `?before=` and the id of a run the 100 before that one |
| `GET /api/loops/:id/runs/:runId` | 200 and [one run](#reading-and-setting-loops) |
| `POST /api/loops/:id/runs/:runId/stop` | 204 once the run is stopped; it can show as running for a moment longer. 409 when it waits or has ended already |
| `POST /api/loops/:id/runs/:runId/read` | 204 once it is noted that you saw how the run ended. 409 while it goes on |
| `GET /api/push` | 200 `{ publicKey, hideWords, devicesOn, quietHours }`: the key a browser needs to become a [device](#devices-that-get-notifications), whether the words are hidden, how many devices are on, and the [quiet hours](#devices-that-get-notifications) |
| `PUT /api/push/device` | takes `{ endpoint, keys: { p256dh, auth } }`; 204 once the [device](#devices-that-get-notifications) is on. 409 for one that was turned off from another device, and for an eleventh |
| `DELETE /api/push/device` | takes `{ endpoint }`; 204 once the [device](#devices-that-get-notifications) is off |
| `POST /api/push/others-off` | takes `{ endpoint }`, or `{}` from a browser that is no device; 204 once every other [device](#devices-that-get-notifications) is off |
| `PUT /api/push/hide-words` | takes `{ hideWords }`; 204 once the words are [hidden](#devices-that-get-notifications) or shown on all devices |
| `PUT /api/push/quiet-hours` | takes `{ from, to }`, or `{ off: true }`; 204 once the [quiet hours](#devices-that-get-notifications) are set or off |

With `GENGAR_DEV_NO_LOGIN=1 npm start` running, and the ids it gives back:

```
curl -X POST -H 'Origin: http://localhost' http://127.0.0.1:4310/api/chats
# {"id":"1"}
curl -X POST -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"text":"What can I cook with leeks?","sendId":"7c9e6679-7425-40de-944b-e07fc1f90ae7"}' \
  http://127.0.0.1:4310/api/chats/1/messages
# {"replyId":"2"}
curl -N http://127.0.0.1:4310/api/replies/2/events
curl -X POST -H 'Origin: http://localhost' http://127.0.0.1:4310/api/replies/2/stop
```

The last call answers 409 here, because the reply in development mode has ended by then, unless a pause is set.

### Sending

`text` is up to 100,000 characters with no NUL character. It is always there, and may be empty only when the message has files. `sendId` is an id the page makes for each message: 1 to 64 letters, digits or `-`, such as a UUID. A page that gets no answer sends the same message again with the same `sendId`. The repeat stores nothing and gives the first `replyId` again, also after that reply has ended. A `sendId` is never used for another message in the same chat: a repeat has the same `text` and the same file ids, and with another `text` or other files it is refused with 409, and nothing is stored. The same `sendId` in another chat is a new message.

`model` is `sonnet`, `opus`, `haiku` or `fable`, and `effort` is `low`, `medium`, `high`, `xhigh` or `max`. Left out, they are `sonnet` and `medium`. They hold for this message only and are saved with its reply, so a page that keeps the last choice sends it each time. A repeat gives the first reply again, whatever model or effort it names. Each model name stands for the newest model of its line that the Agent SDK knows.

`files` names up to 5 [uploaded files](#files), each as `{ "id": "1", "name": "leeks.pdf" }`. The name is 1 to 255 characters with no control character, and is the one the chat shows. The model gets the files before the text, in the order they were uploaded:

```
curl -X POST -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"text":"What is in this?","sendId":"0b8f6c1e-52d3-4f0a-9a57-3c1d2e4f5a6b","files":[{"id":"1","name":"leeks.pdf"}]}' \
  http://127.0.0.1:4310/api/chats/1/messages
```

A message whose files cannot be taken is refused, and nothing is stored:

| Code | `error` |
|---|---|
| 409 | `A file of this message does not exist or already belongs to a message` |
| 413 | `The text files of one message may be at most 400,000 bytes together` |
| 413 | `The PDF files of a chat may be at most 14 MiB together. Clearing the chat makes room` |

The 409 also comes when a message lists one file twice, or when a file was removed because it was not sent within 24 hours. The page asks for each of these files with `GET /api/files/:id`. It uploads one that is gone again, and sends the new id at the next press on Send. The PDF files count from the chat's last [clear](#clearing) on.

A chat whose first replies ended before a session was saved starts a new session with the next message. That session is told the earlier messages with the names of their files, not the content.

### Files

A file is uploaded on its own, as the body of `POST /api/files` with `Content-Type: application/octet-stream`:

```
curl -X POST -H 'Origin: http://localhost' -H 'Content-Type: application/octet-stream' \
  --data-binary @leeks.pdf http://127.0.0.1:4310/api/files
# {"id":"1","mediaType":"application/pdf","sizeBytes":48213}
curl -o leeks-copy.pdf http://127.0.0.1:4310/api/files/1
```

The server finds the type from the bytes and ignores any name or claimed type. `mediaType` is `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `application/pdf` or `text/plain`. All text is `text/plain`, also an SVG or HTML document. A GIF counts as large as its largest frame, when one reaches beyond the size in its header.

A file that cannot be taken is refused and not stored:

| Code | `error` |
|---|---|
| 400 | `An empty file cannot be sent` |
| 413 | `A file may be at most 7 MiB` |
| 413 | `A picture may be at most 3000 pixels wide and high` |
| 413 | `A text file may be at most 400,000 bytes` |
| 415 | `Only pictures (JPEG, PNG, GIF, WebP), PDF files and plain text in UTF-8 can be sent` |
| 415 | `This picture cannot be read` |
| 415 | `A PDF with a password cannot be read` |
| 415 | `A file is sent as the body of the request, with Content-Type: application/octet-stream` |

The page checks a file's size against 7 MiB before it uploads, because the server's refusal of a larger body can arrive as a broken connection.

A file that no message has is kept for 24 hours, also when it was removed from the message box, because no route deletes one file. The first upload after that removes it. After an upload without an answer, Try again in the page uploads the file once more and uses the new id; the first copy is removed in the same way.

Once sent, a file belongs to its message and cannot be sent with another. After a reply that failed, the file is uploaded again to be sent again. A PDF that the API cannot read is removed from what the model gets, and the model says so in its reply. When every message in a chat fails with `The model refused this request. If it happens again, clear the chat`, the chat is too long, and [clearing](#clearing) it helps.

`GET /api/files/<id>` gives the exact bytes with the stored type, and `text/plain; charset=utf-8` for text. A file can hold markup or scripts from anywhere, so the answer carries headers that keep it from running as a page on the server's address:

- `Content-Disposition: attachment` — a browser saves the file and does not open it.
- `Content-Security-Policy: default-src 'none'; sandbox` — if it is opened all the same, it loads nothing and runs no script.
- `X-Content-Type-Options: nosniff` — a browser goes by the type the server names.
- `Cross-Origin-Resource-Policy: same-origin` — no other site can load it.
- `Cache-Control: no-store` — no copy stays in a browser's cache.

### Titles

After a chat's first whole reply Haiku gives it a title of a few words, at most 60 characters. The reply does not wait for it, so a page finds the title in `GET /api/chats` a few seconds after the reply has ended. When no title comes, the chat goes on as before and the next whole reply tries again. One title is made at a time, and none while the server refuses messages because the credit is used up or the agent cannot send. In development mode the title is the invented reply. A [meeting](#first-meeting) has its title from the start, so it gets no other.

### Clearing

Clearing empties what the model holds of a chat and deletes nothing. The chat gets a message with role `clear` at that place, and the next message starts a new session that is told nothing from before it but what the [memory](#memory) holds. The chat then counts as one that has [read no code](#which-commands-wait) and holds no [text of others](#memory). A chat that is empty or was just cleared gets no second marker.

A page sends the id of the last message it shows with each request to clear or to [compact](#compacting). A request that lands late, after the chat went on or after the same was done, is refused with 409 and changes nothing. Without the id nothing is compared.

### Archiving

An archived chat keeps everything and can be opened, read and written in. `archivedAt` only tells a page to leave it out of the main list. Every new reply in it, also one started by allowing a [command](#commands) or by [compacting](#compacting), takes it out of the archive.

### The chat of a run

Each run of a loop is a chat of its own. `GET /api/chats` and the source chats in an [export](#exporting-the-memories) leave it out. It is read like any other, with its events, [steps](#steps) and explanations, and its reply can be [stopped](#routes). That ends the run, and denies each of its commands that waits. A command that uses sudo does not keep a run waiting, since nobody can allow it: the run then ends with its own result, and its loop goes on.

It takes no message. Sending, [compacting](#compacting), [clearing](#clearing), [archiving](#archiving), taking out of the archive and [deleting](#deleting) are refused with 409 and change nothing; a reply that runs there runs on:

```
{ "error": "This chat is a run of a loop. It takes no message and cannot be changed" }
```

So what a run cost stays in the month of its loop, and a run that read code stays marked as one. The store itself refuses the clear, and the delete until 7 days after its loop was deleted.

### Deleting

Deleting cannot be undone. A reply that is running is stopped and saved first; when it cannot be saved, the delete is refused with 409. Then the chat goes with its messages, steps, files, commands, [records of saves](#memories), lists of a [meeting](#first-meeting) and rows of [messages that give no memory](#memory), with the [memories](#the-memories-of-a-deleted-chat) that were confirmed, and with every explanation of a command that no other chat has. The explanation of an always allowed command goes once it leaves that list as well. A page that has the chat open in another tab gets 404 from then on.

Three things stay: the always allowed commands, the memories that are kept, came up in another chat too or came from a lasting fact, and what the chat cost, which still counts in the [credit](#agent) but no longer names the chat.

The agent's own files of the chat are removed as well, from the folder in `GENGAR_CONFIG_DIRECTORY`. For this the server chooses the id of every session and stores it before the session starts, so sessions from before a [clear](#clearing) or from a reply that failed are found too. The server looks for them again at each later delete and once more at its next start, because an agent that was still exiting may write a last time. When the files cannot be removed, the chat is gone all the same, and the server logs it. A session from before the server stored these ids is known only if it was its chat's current one, so the file of one that was cleared or cut off by then stays.

#### The memories of a deleted chat

A memory that came up in this chat alone goes with it, unless it is kept. A kept memory stays without its source chat. Three kinds of memories stay whatever is decided: one that also came up in another chat, with that chat as its source, one that was kept when an earlier chat was deleted, and one that came from a lasting fact. The last two stay also after the owner [corrected](#correcting-a-memory) them. An older version of the last two kinds is in `deleted` all the same when what replaced it is there or no longer exists. A memory that only another chat holds stays too, when one of this chat replaced it: it stays an older version, also when the newer one goes.

The lasting facts were a list that every new session was told. The migration `0016_facts_become_memories.sql` made each of them a memory of the kind `preference`, with the same text and date and without a source, and removed the list. Facts with exactly the same text became one memory, with the date of the oldest.

`GET /api/chats/<id>/memories` lists the memories of a chat, pinned ones first, then the newest:

| Field | Value |
|---|---|
| `deleted` | the memories to decide on, which go unless they are kept |
| `staying` | the memories that stay whatever is decided, given also when `deleted` is empty: those of this chat, and those of another chat that one of this chat replaced |
| `olderVersionsNote` | always the sentence `An older version that is not listed is deleted with the memory that replaced it, and stays when that one is kept.` |

Each memory is `{ id, text, kind, isPinned, isReplaced, createdAt }`, where `kind` is `person`, `project`, `preference`, `plan` or `decision`. One in `staying` also has `reason`, a sentence for the owner, the first of these that is true:

| `reason` | When |
|---|---|
| `It also came up in another chat.` | this chat and another one hold it |
| `You kept it when another chat was deleted.` | it, or a version that it corrects, was in `keptMemoryIds` of an earlier delete, or stayed with one that was |
| `It was one of your lasting facts.` | it came from a lasting fact, or corrects one that did |
| `An older version from another chat. It stays in the history.` | only another chat holds it, and a memory of this chat replaced it |

`isReplaced` is true for an older version, one that a newer memory has replaced. Most older versions are not listed: they go with a deleted memory and stay with a kept one. One in `deleted` is there because the owner decides on it by itself: it did not come from this chat alone, or what replaced it is not in the list. It can be deleted while the newer one is kept, and the other way round. One in `staying` is an older version that stays, named when nothing that replaced it is in `staying`.

A client reads the list before each delete and shows it. The delete then sends every id of `deleted` exactly once, in `deletedMemoryIds` or in `keptMemoryIds`, each a list of at most 10,000 ids, and no other id. `pinnedMemoryIds` names those of them that were shown as pinned, and may be left out when none was:

```
curl http://127.0.0.1:4310/api/chats/1/memories
curl -X DELETE -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"deletedMemoryIds":["7"],"keptMemoryIds":["9"]}' http://127.0.0.1:4310/api/chats/1
```

A client that can show the list always sends the body, with empty lists when `deleted` is empty. When a memory was saved after the list was read, the refusal then brings the new lists. A delete without a body confirms nothing, so it goes through only when `deleted` is empty. The delete is refused in these cases, and chat and memories stay as they are:

| Code | When | Answer |
|---|---|---|
| 428 | there is no body and `deleted` is not empty | `{ error }` with `This chat has <n> memories that would be deleted with it, and the request does not say which to keep`, or for one memory `This chat has 1 memory that would be deleted with it, and the request does not say whether to keep it` |
| 409 | an id of `deleted` is missing or given twice, another id is given, or a memory to delete is pinned and not in `pinnedMemoryIds` | `{ error, deleted, staying, olderVersionsNote }` with `The memories of this chat have changed` and the lists as they are now |
| 400 | the body is not as described here | `{ error }` with `A delete takes no body or { deletedMemoryIds, keptMemoryIds, pinnedMemoryIds }: lists of at most 10,000 memory ids each, as strings, the last one optional` |

After a 428 a client reads the list, shows it and sends the delete again with the body. After a 409 with `deleted` it shows the lists of that answer and asks again. A 409 without `deleted` means that the running reply could not be saved, and the same delete can be sent again.

A running reply is stopped only when the memories were confirmed, so such a refusal normally leaves it running. When a memory is saved or changed while the reply is being stopped, the delete is refused with the same 428 or 409 after the stop: the chat then stays with its reply stopped.

### First meeting

A meeting is a chat in which Gengar gets to know the owner. The server marks it, so every device sees the same one. It is a chat like any other, with the title `First meeting` and one message of Gengar's that is there from the start. That message is a fixed text: no model is called for it and it costs nothing. The text is another one while an earlier meeting that was finished is still among the chats. At most one meeting is unfinished at a time. A meeting is finished once a list of it is [saved](#saving-what-a-meeting-understood). The page uses all the routes below.

`GET /api/meeting` gives:

| Field | Value |
|---|---|
| `isOpeningDue` | true when a page should open the first meeting by itself, with `POST /api/meeting/opening` |
| `unfinishedChatId` | the id of the chat of the unfinished meeting, or null |
| `wasFinished` | true while a finished meeting is among the chats that are still there |

The first meeting opens by itself once. That is due while no meeting was ever started, the agent has its key and no other login, and this cycle's [credit](#agent) is not used up. In development mode it is never due. When two pages ask for the opening at once, one gets the chat and the other gets 409 with `The first meeting does not open by itself now`. A page whose answer got lost has no need to ask again: the chat is in the list, and `unfinishedChatId` names it.

`POST /api/meeting` works at any time, also without a key, without credit and in development mode. It uses up the opening too. A [delete](#deleting) of the chat does not bring the opening back.

`GET /api/chats/<id>/meeting` gives `{ "meeting": null }` for a normal chat. For a meeting, `isFinished` says whether it is finished, and `list` is the newest list of what Gengar understood, or null when there is none or the newest one was saved. It answers 404 when there is no such chat.

```
{ "meeting": { "isFinished": false, "list": { "id": "3", "points": [
  { "id": "0b0e7a52-6f0c-4c55-9d1e-2f6a3c1b7d90", "text": "Drinks tea without milk", "replaces": [{ "id": "7", "text": "Drinks tea with milk" }] }
] } } }
```

A list never changes: each time the agent proposes, there is a new one with an `id` of its own, and it can be empty. A point whose text was in an earlier list since the last saved one keeps its `id`. `replaces` holds the memories that the point would replace, without those that were deleted or replaced since.

#### Saving what a meeting understood

`POST /api/chats/<id>/meeting/lists/<list id>/save` with `{ "kept": [...] }`, the ids of the points to keep, makes each of them a [memory](#memory) and finishes the meeting. It is the only way in which a meeting saves anything. With an empty `kept` no memory is saved, and the meeting is finished too. A later list of a finished meeting can be saved in the same way.

```
{ "savedCount": 7, "isRepeat": false }
```

The save stores all kept points or none, and the points that are not kept are dropped. A point is stored as the list has it, with the message it was understood from as its source. A point whose text is a current memory already makes no new one: it adds its source to that one, and counts in `savedCount` too. What a point would replace is looked up again: a memory that was deleted or replaced since stays as it is, one whose text is that of a kept point is kept, and one that two kept points name is replaced by the first of them. [Clearing](#clearing) the chat before the save changes nothing. Each point has its own [record](#the-saves-of-a-chat), which names the reply and the step that made the list, so each can be [undone](#undoing-a-save-and-pinning) alone. A point that was a memory already and replaced nothing has nothing to undo.

The request is safe to repeat. A list is saved once: the same request again, also with other points in `kept`, answers with the first `savedCount` and `isRepeat` true, and writes nothing. The answer does not wait for the [meaning model](#memory): the memories are found by their words at once, and the server starts to fill in their vectors after the save.

```
curl -X POST -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"kept":["0b0e6f0c-5a4e-4a57-9d0e-3f6f0f0a7c11"]}' \
  http://127.0.0.1:4310/api/chats/1/meeting/lists/3/save
```

It refuses with these sentences, and nothing is saved then. A 422 also has `pointId`, the id of the first point that was refused:

| Code | `error` |
|---|---|
| 400 | `An id must be a number of 1 to 18 digits` |
| 400 | `A save must be { kept }: a list of the ids of the points to keep` |
| 400 | `Not saved: a kept point is not in this list.` |
| 404 | `This chat does not exist` |
| 404 | `Not saved: this chat is no meeting.` |
| 404 | `Not saved: this meeting has no such list.` |
| 409 | `Not saved: a reply is running in this chat. Wait for its end.` |
| 409 | `Not saved: a newer list has come. Read it, then save.` |
| 422 | `Not saved: you deleted or corrected a memory from the message behind this point. Leave it out, or say it again below.` |
| 422 | `Not saved: this point reads as a secret, and secrets are never kept as a memory. Leave it out.` |

### Memories

A memory is saved by a [step](#steps) with the name `mcp__memory__remember`, or when the owner [saves the list](#saving-what-a-meeting-understood) of a meeting. The page shows what was saved as a [line in the reply](#page), read from `GET /api/chats/:id/memory-saves`. Undo in that line uses the [route for undo](#undoing-a-save-and-pinning). The answer to a suggested pin uses the route for pins. The page does not use the list of suggested pins.

When such a step saved something, it is `done`, and the first line of its `result` is JSON:

```
{"memory":{"id":"12","text":"Drinks tea without milk","kind":"preference"},"isRepeat":false,"replaced":["7"],"closeTo":[],"leftOut":[]}
```

| Field | Holds |
|---|---|
| `memory` | the memory as it is stored, `{ id, text, kind }` |
| `isRepeat` | true when a current memory already had this text. Then `memory` is that one, and none was added |
| `replaced` | the ids of the memories that this one replaced |
| `closeTo` | up to 3 other memories that are close to it, each `{ id, text, kind }` |
| `leftOut` | the names of what the agent gave and what was not stored as given. In a chat that holds [text of others](#memory) it always has `text` for a new memory. When it is not empty, a sentence for the agent follows on a second line |

A result can be longer than the 2,000 characters that a step event brings, and then a client reads the whole [step](#steps) first. When nothing was saved, the step is `failed` and its result is a sentence that says why, without the text that was refused. One exception: when the reply was stopped while the memory was being saved, the step can be `failed` though the memory was saved, and its result does not say so. `GET /api/chats/<id>/memory-saves` of that chat then has the save.

The server also keeps a record of each save that stored a memory or found it there already, in the table `memory_saves`. A refused save has none, and neither has a save from before the migration `0017_memory_saves.sql`. The record holds no text of a memory, only:

- the ids of the chat, the reply and the memory, and of the memories that it replaced, with those among them that were pinned;
- the model's own id of the call, `call_id`, which the agent's program gives to the tool. It is not the `id` that the API gives a [step](#steps). The step is the one in the same reply with that `call_id`. When the program gives none, the record is stored without it and names no step;
- for a save of a meeting's list, the id of the point, by which the text is found in the list after the memory is gone;
- whether the save was a repeat, and the names in `leftOut`;
- the last entry that the save wrote in the memory's history, empty for a repeat that replaced nothing;
- for a repeat, the time at which a pin of the memory had been suggested before it, if one was;
- when it was saved, and when it was undone, empty until then.

A record stays when its memory is deleted. The [delete](#deleting) of a chat removes the records of the saves in that chat; one of another chat stays, also when it names a memory that went with the deleted chat.

#### The saves of a chat

`GET /api/chats/<id>/memory-saves` gives the record of each save that the chat made, oldest first, with how things stand now. It answers 404 when there is no such chat.

```
{ "memorySaves": [
  {
    "id": "31",
    "replyId": "2",
    "toolCallId": "4",
    "memoryId": "12",
    "text": "Drinks tea without milk",
    "isRepeat": false,
    "leftOut": [],
    "replaced": [{ "id": "7", "text": "Drinks tea with milk", "wasPinned": true, "isCurrent": false }],
    "tookOverPin": true,
    "state": "current",
    "replacedByText": null,
    "canUndo": true,
    "isPinned": true,
    "isPinSuggested": false
  }
] }
```

| Field | Holds |
|---|---|
| `id` | the id of the save, which an undo names as `saveId` |
| `replyId`, `toolCallId` | the reply, and the `id` of the [step](#steps) in it that made the save, or for a [meeting](#saving-what-a-meeting-understood) the list, or null when that step is not known. The step can be `failed`, `interrupted` or `taken_back` though the memory was saved |
| `memoryId` | the id of the memory, also after it is gone |
| `text` | the text of the memory. After it is gone the text comes from the result of the step, or from the point of a [meeting's list](#saving-what-a-meeting-understood) that was saved, and is null when that does not hold it |
| `isRepeat`, `leftOut` | as in the result of the step |
| `replaced` | the memories that the save replaced, those that were pinned then first, each `{ id, text, wasPinned, isCurrent }`. `text` is null when the memory is gone, and `isCurrent` is true when it is current again |
| `tookOverPin` | true when the memory was new and pinned from the start, because one that it replaced was pinned |
| `state` | `undone` once the save is undone, else `gone` when the memory no longer exists, `replaced` when a newer one replaced it, or `current` |
| `replacedByText` | the text of the memory that replaced this one, or null when none did or that one is gone |
| `canUndo` | true when an undo of this save would succeed at the moment of the read |
| `isPinned` | whether the memory is pinned; a replaced one keeps the pin it had, and one that is gone has none |
| `isPinSuggested` | true while a suggested pin of a current memory waits for the owner |

#### All memories and one memory

`GET /api/memories` gives the current memories, the strongest first, then the newest, then the highest id. It gives at most 2,000, and no part of a request changes that. `count` is the number of all current ones.

```
{ "memories": [
  {
    "id": "12",
    "text": "Drinks tea without milk",
    "kind": "preference",
    "topics": ["tea"],
    "isPinned": false,
    "createdAt": "2026-01-05T09:30:00.000Z",
    "strength": 0.75,
    "placeId": "7",
    "linkedIds": ["9"]
  }
], "count": 1 }
```

| Field | Holds |
|---|---|
| `id`, `text`, `kind`, `createdAt` | the id, the text, one of the five [kinds](#memory) and when this version was saved. A version that the owner [corrected](#correcting-a-memory) has the time of the one before it |
| `topics` | its subjects, up to 5 |
| `isPinned` | whether it is pinned |
| `strength` | from 0 to 1, worked out from its use, its age at the start of the day in India, and its kind. It changes within a day only when the memory does. A pinned memory has 1, and one whose end day cannot be read has 0 |
| `placeId` | the lowest id among all versions of its history. It stays when the memory is replaced, unless the version with that id is deleted or the memory is joined with an older one |
| `linkedIds` | the current memories linked to it, the lowest ids first, at most 20 |

`POST /api/memories/search` with `{ "query": "tea" }`, a text of 1 to 300 characters, gives `{ memories }` with the same fields: the current memories closest to the query, at most 20, the best first. It has no `count`. The search goes by meaning and by the words of the text, the topics and the search words, and by the words alone while the [meaning model](#memory) gives no answer. While the model answers, the closest memories come back however far they are from the query. The list is empty when the model gives no answer and no word matches, when there is no memory to compare, and for a query of blanks alone, which is answered with 200 too. The query stands in the body only, and no log holds a word of it.

`GET /api/memories/<id>` gives one memory, also an older version that was replaced, with these fields and:

| Field | Holds |
|---|---|
| `lastUsedAt` | when it was last used, or null |
| `endsOn` | the last day of a plan or a project, such as `2027-03-31`, or null |
| `state` | `current`, or `older` when a newer version replaced it |
| `newerId` | for an older version the id of the current one, however many versions lie between. Null when that one was deleted, and for a current memory |
| `olderVersions` | how many other versions its history has |
| `sources` | the chats that this version comes from, each `{ chatId, addedAt }`, newest first, at most 50. A chat is named once for each message that says it |
| `sourcesGone` | null when there is a source. Else `before_sources` for one of the older facts, which came from no chat, and `chat_deleted` for any other. An older fact that was said again in a chat also has `before_sources` once that chat is deleted, and its history then shows `came_up_again`. One that the owner kept at the delete of a chat has `chat_deleted` |
| `history` | what happened to all versions, newest first, at most 200 entries, each `{ what, at, before }` |
| `historyCount` | how many entries there are, also those over 200 |

`before` holds the texts that a step replaced, without those deleted since. It is empty for a step that replaced nothing. `what` is one of these:

| `what` | Means |
|---|---|
| `learned` | saved, in place of nothing |
| `changed_in_chat` | saved in place of one or more others, or known already and put in their place |
| `corrected` | [corrected](#correcting-a-memory) by the owner |
| `came_up_again` | said again in another message |
| `pinned`, `unpinned` | pinned, or its pin taken off |
| `pin_suggested` | saved with a suggestion to pin it |
| `kept` | kept when a chat was deleted |
| `from_fact` | taken over from the older facts |

A link to another memory is no entry.

```
{
  "id": "12",
  "text": "Drinks tea without milk",
  "kind": "preference",
  "topics": ["tea"],
  "isPinned": false,
  "createdAt": "2026-01-05T09:30:00.000Z",
  "strength": 0.75,
  "placeId": "7",
  "linkedIds": ["9"],
  "lastUsedAt": "2026-01-06T08:00:00.000Z",
  "endsOn": null,
  "state": "current",
  "newerId": null,
  "olderVersions": 1,
  "sources": [{ "chatId": "3", "addedAt": "2026-01-05T09:30:00.000Z" }],
  "sourcesGone": null,
  "history": [
    { "what": "changed_in_chat", "at": "2026-01-05T09:30:00.000Z", "before": ["Drinks tea with milk"] },
    { "what": "learned", "at": "2026-01-02T18:00:00.000Z", "before": [] }
  ],
  "historyCount": 2
}
```

None of these requests counts as a use of a memory. Each statement of a read or a search may take 1,500 ms, and the answer is a 503 when one takes longer. A search first waits up to 3,500 ms for the meaning model.

```
curl http://127.0.0.1:4310/api/memories
curl http://127.0.0.1:4310/api/memories/12
curl -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"query":"tea"}' http://127.0.0.1:4310/api/memories/search
```

| Code | `error` |
|---|---|
| 400 | `An id must be a number of 1 to 18 digits` |
| 400 | `A search must be { query }: a text of 1 to 300 characters` |
| 404 | `This memory does not exist` |
| 503 | `The memories could not be read in time` |

#### Undoing a save and pinning

`POST /api/memories/<id>/undo` with `{ "saveId": "31" }` takes back one save of a memory, named by the id of its record, a string of 1 to 18 digits. It answers 204:

- after a save that added the memory, the memory is deleted, and those it replaced are current again;
- after a repeat that replaced others, those are current again and the memory stays.

A memory that is current again has the pin it had. When the repeat had suggested a pin, the suggestion goes, and one from before the repeat comes back, unless the owner pinned the memory or took its pin off since.

Only the latest step of a memory can be taken back; its pins are no step. The same message saved again is none either, unless that replaced something. An undo is refused when the memory was saved again or replaced since, and when a memory that would be current again was deleted or saved anew. A repeat that replaced nothing has nothing to undo, so it is refused too.

The request is safe to repeat. A save is undone once: the same request again gets 409 with `already_undone` and changes nothing, also when both arrive at once. After an answer that did not come, a client can send it again, and `already_undone` then means that the save is undone. Once the chat of the save is deleted, its record is gone and the answer is 404, whether or not the save was undone.

A 409 of this route says in `refused` which case it is, `already_undone` or `not_latest`:

```
{ "error": "Already undone.", "refused": "already_undone" }
```

`PUT /api/memories/<id>/pin` with `{ "isPinned": true }` pins a current memory, and with `false` it takes the pin off. Both also settle a suggested pin. The same request can be sent again.

`GET /api/memories/pin-suggestions` gives whole memories:

```
{
  "id": "12",
  "text": "Drinks tea without milk",
  "kind": "preference",
  "subjects": ["tea"],
  "searchWords": "chai drink",
  "endsOn": null,
  "isPinned": false,
  "pinSuggestedAt": "2026-01-05T09:30:00.000Z",
  "useCount": 0,
  "lastUsedAt": null,
  "createdAt": "2026-01-05T09:30:00.000Z",
  "replacedAt": null,
  "replacedBy": null
}
```

`endsOn` is the last day of a plan or a project, such as `2027-03-31`. `replacedAt` and `replacedBy` are always null here, because a memory that was replaced is not suggested.

```
curl http://127.0.0.1:4310/api/chats/1/memory-saves
curl http://127.0.0.1:4310/api/memories/pin-suggestions
curl -X PUT -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"isPinned":true}' http://127.0.0.1:4310/api/memories/12/pin
curl -X POST -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"saveId":"31"}' http://127.0.0.1:4310/api/memories/12/undo
```

They refuse with these sentences:

| Code | `error` |
|---|---|
| 400 | `An id must be a number of 1 to 18 digits` |
| 400 | `A pin must be { isPinned }: true or false` |
| 400 | `An undo must be { saveId }: the id of a save, as a string` |
| 404 | `This chat does not exist` |
| 404 | `Not undone: this memory or this save of it does not exist.` |
| 404 | `Not changed: this memory does not exist or was replaced.` |
| 409 | `Already undone.` |
| 409 | `Not undone: this memory was saved again or replaced since.` |
| 409 | `Not undone: this save replaced nothing, so there is nothing to undo.` |
| 409 | `Not undone: the memory it replaced was deleted or saved again since.` |

#### Deleting a memory

`DELETE /api/memories/<id>` with `{ "olderVersions": 1 }` deletes a current memory with every older version in its history, however many chats they come from, and with all their sources, events and links. It answers 204, and it cannot be undone. An older version whose newer one went with a deleted chat is no longer part of the history: it stays, and goes only with a chat that it came from, if there is one. The chats stay with their messages and steps, and the steps can still hold the text of the memory. The messages that a version came from give [no further memory](#memory). A session that holds the memory is told with its next message that it is no longer valid. The record of its save stays, and the line in the chat says that the memory was deleted.

`olderVersions` is the number that [`GET /api/memories/<id>`](#all-memories-and-one-memory) gave, a whole number from 0. The delete is refused with 409 and changes nothing when the id is no longer the current version, or when the history has another number of older versions by now. The check compares only the number, so a history in which one version left and another joined since the read passes. In the 409, `current` holds the current version and whether it is pinned, or null when that one is gone:

```
{
  "error": "Not deleted: this memory was changed since it was read.",
  "refused": "changed",
  "current": { "id": "15", "text": "Drinks tea with lemon", "olderVersions": 2, "isPinned": true }
}
```

The request is safe to repeat: after a delete the same request gets 404 and changes nothing. After an answer that did not come, a client can send it again, and 404 then means that the memory is gone.

```
curl -X DELETE -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"olderVersions":1}' http://127.0.0.1:4310/api/memories/12
```

| Code | `error` |
|---|---|
| 400 | `An id must be a number of 1 to 18 digits` |
| 400 | `A delete must be { olderVersions }: the number of older versions that the memory had when it was read` |
| 404 | `Not deleted: this memory does not exist.` |
| 409 | `Not deleted: this memory was changed since it was read.` |

#### Correcting a memory

`PUT /api/memories/<id>/text` with `{ "text": "Drinks tea with lemon" }` puts a new version with this text in the place of a current memory. It answers 200 with the id of the new version, `{ "id": "15" }`. The new version keeps the kind, the topics, the search words, the end day, the pin or the suggestion of one, the links, the source chats, the time it was saved, its uses and the time of the last one, so it is as strong as before. The old version stays in its history, where the correction is an entry `corrected`.

The messages that the corrected version came from give [no further memory](#memory), so the old text does not come back from them. A newer message can still replace the corrected memory. A session that holds the old version is told with its next message that it is no longer valid, and is given the new one. The correction is stored before the server asks the [meaning model](#memory), and the answer to the request waits up to 3,500 ms for the model. The new version is found by its words from the moment it is stored, and by its meaning once the model has answered.

The rules of a [save](#memory) hold: 1 to 300 characters, fewer in some scripts, and no secret, also not together with the topics and the search words. A line break becomes a blank. A text that is too long is refused and never cut. No refusal repeats the text that was sent. A 409 says in `refused` which case it is:

| `refused` | When |
|---|---|
| `text` | the text cannot be a memory, or the memory has it already |
| `secret` | the text holds a secret, alone or together with the topics and the search words |
| `same_text` | another current memory has this text |
| `changed` | the id is no longer the current version. `current` then holds the current one as `{ id, text, isPinned }`, or null when that one is gone |

```
{
  "error": "Not saved: this memory was changed since it was read.",
  "refused": "changed",
  "current": { "id": "15", "text": "Drinks tea with lemon", "isPinned": true }
}
```

A correction is stored once: the same request again gets 409 with `changed`. After an answer that did not come, a client reads the memory. The correction is stored when the memory is now an older version, and the history has a `corrected` entry with its text in `before` that was not there when the client read the memory before the request. An older entry does not count, since the same words may have been corrected before. A correction from another tab looks the same.

```
curl -X PUT -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"text":"Drinks tea with lemon"}' http://127.0.0.1:4310/api/memories/12/text
```

| Code | `error` |
|---|---|
| 400 | `An id must be a number of 1 to 18 digits` |
| 400 | `A correction must be { text }: the new text of the memory` |
| 404 | `Not saved: this memory does not exist.` |
| 409 | `Not saved: it holds nothing to read.` |
| 409 | `Not saved: it is longer than 300 characters. Shorten it.` |
| 409 | `Not saved: it is too long for the notes. Shorten it: in a script such as Bengali or Devanagari about 160 characters fit.` |
| 409 | `Not saved: it holds the name of the tag around the notes, memory-notes.` |
| 409 | `Not saved: this memory already says this.` |
| 409 | `Not saved: the text holds a password, and secrets are never kept as a memory.`, with the kind of secret that was found |
| 409 | `Not saved: the text together with the topics or search words of this memory reads as a secret, and secrets are never kept as a memory. Leave the number or code out of the text.` |
| 409 | `Not saved: another memory already says this.` |
| 409 | `Not saved: this memory was changed since it was read.` |

#### Exporting the memories

`POST /api/memories/export` with `{ "withReplaced": false }` answers 200 with a zip of all current memories, to read and to keep. It is a copy: nothing is ever read back from it. It is a `POST` though it changes nothing, so that the page's `Origin` is needed and no link of another page can start it.

| Header | Value |
|---|---|
| `Content-Type` | `application/zip` |
| `Content-Disposition` | `attachment; filename="gengar-memories-2026-12-30.zip"`, with the day in India |
| `Cache-Control` | `no-store` |
| `X-Content-Type-Options` | `nosniff` |

The zip has `index.md`, with the day it was made, whether the replaced memories are in it and each topic with its number of memories, a file for each topic, and `no-topic.md` for memories without one. A memory with several topics stands whole in the file of each. In a file the strongest memories come first, then the newest, then the highest id. Each has its text, its strength as a word, its kind, when it was learned and last used, the end day of a plan or a project, whether it is pinned, and the chats it comes from, the newest first. A chat stands there by its title, or as `Chat <id>` without one, with its address. That address begins with `GENGAR_PUBLIC_URL`, or in development mode with `http://127.0.0.1` and the port of the server. For a memory without a source the file says why there is none. The day is called `Changed` in place of `Learned` when the memory was first saved in the place of another, as on the page, also when the older ones are not in the zip.

With `"withReplaced": true` each memory also has all older versions in its history, those that were [corrected](#correcting-a-memory) included, the last replaced first, each with the days it was saved, there always called `learned`, and replaced. An older version whose newer one went with a deleted chat belongs to no current memory and is not in the zip.

All memories are read as they are at one moment. An export counts as no use of a memory and changes nothing. The zip is made in the server's own memory, and no file is written on the server.

| Limit | When it is passed |
|---|---|
| 10,000 files, the index included, and 32 MB (33,554,432 bytes) of text before it is packed | 413 with `"refused": "too_much"`. The export stops while it reads the memories, before it builds a file, when what they add to the files at the least passes 32 MB, or when there are more than 10,000 topics |
| one export at a time | 503 with `"refused": "busy"` for the second one |
| 20 seconds | 503 with `"refused": "too_long"`. The work ends at the next statement or file |
| 1,500 ms for each statement of the read | 503 without `refused` |

When the client closes the connection, the work ends in the same way, and another export can be made. The request changes nothing, so it can be sent again at any time. After `too_much` the same request is refused again until there are fewer memories. After `too_much` or `too_long`, `"withReplaced": false` asks for a smaller export.

```
curl -fOJ -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"withReplaced":false}' http://127.0.0.1:4310/api/memories/export
```

Without `-f`, `curl` would save a refusal as if it were the zip.

| Code | `error` |
|---|---|
| 400 | `An export must be { withReplaced }: true or false` |
| 413 | `Not exported: the memories do not fit into 10,000 files and 32 MB of text.` |
| 503 | `Not exported: another export is being made. Try again when it is done.` |
| 503 | `Not exported: it took longer than 20 seconds.` |
| 503 | `The memories could not be read in time` |

### Reminders

A reminder holds up to 200 characters of words, a day from which it counts, a time of day in Kolkata, and whether it repeats every day, every week on chosen weekdays, every month or every year. It belongs to no chat, so it stays when a chat is deleted. At most 200 reminders that have not ended are kept.

A reminder that was deleted has ended, and so has one without a repeat that is done. An ended one stays in the list for 7 days, and a [change](#setting-and-changing-a-reminder) brings it back. 7 days after its end it is removed together with its words.

When its time has come, a reminder is due until it is done, is deleted or gets another time, or until it comes again. A snooze only puts it off. [The schedule](#the-schedule) says when it is looked at and how its notification is sent.

`GET /api/reminders` lists the due ones first, then those that are coming, the paused ones and the ended ones. `nowWords` is the time now, such as `Thu 31 Dec 2026, 18:04`. Every field whose name ends in `Words` is a text to show as it is, and its times are Kolkata time. Each reminder has:

| Field | Value |
|---|---|
| `id` | its id |
| `words` | what it says |
| `day`, `time` | the day from which the reminder counts, such as `2027-01-04`, and its time of day, such as `09:00`. A weekly one first comes on the first chosen weekday on or after `day` |
| `repeat` | `none`, `day`, `week`, `month` or `year` |
| `weekDays` | for `week` the weekdays in order, from 1 for Monday to 7 for Sunday, else null |
| `repeatWords` | the repeat, such as `Every Monday at 09:00`, or null for `none` |
| `nextWords` | the next time it comes, or null when it is paused, has ended or comes no more |
| `state` | `due`; `snoozed`, which is due with a snooze that still runs; `coming`; `paused`; `done`, for one without a repeat; or `deleted` |
| `dueAt`, `dueWords` | the newest time that came due, such as `2027-01-04T03:30:00.000Z` and `Mon 4 Jan 2027, 09:00`. They stay when that time is no longer due, and are null when none came yet |
| `isLate` | true when the notification for that time was sent [late](#the-schedule) |
| `sendResult` | what [became](#the-schedule) of that notification: `sent`, `no_device` or `not_delivered`. Null while it is not known |
| `snoozedUntilWords` | the end of the snooze for `snoozed`, else null |
| `snoozeLengths` | the lengths a due one can be snoozed for: those of `30-minutes`, `2-hours` and `tomorrow-morning` that end before it comes again. Empty when it is not due |
| `goneOnWords` | for an ended one the time 7 days after its end, else null |

A refusal is `{ error }` with one of the sentences below, and nothing is changed then. Every route with an id answers 400 with `An id must be a number of 1 to 18 digits` and 404 with `This reminder does not exist.`

#### Setting and changing a reminder

```
curl -X POST -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"createId":"3f2b8c1e-7a4d-4e09-b6c5-1d2e3f4a5b6c","words":"Bins out","day":"2030-01-07","time":"09:00","repeat":"week","weekDays":[1]}' \
  http://127.0.0.1:4310/api/reminders
```

`createId` is a UUID that the client makes for each new reminder. A client that gets no answer sends the same request again, and the reminder is set once: the repeat answers 200 with the reminder as it stands now. `weekDays` goes only with `week`, which needs at least one. A weekday given twice counts once.

`PUT /api/reminders/<id>` takes all fields but `createId`, and all but `weekDays` are needed. When only the words differ, a time that is due stays due. Any other change starts the reminder anew with its next time: what was due is no longer due, and an ended one is back. A paused one stays paused while it repeats.

| Code | `error` |
|---|---|
| 400 | `A reminder must be { createId, words, day, time, repeat, weekDays? }: a createId that is a UUID, texts for words, day, time and repeat, and weekDays as a list of numbers` |
| 400 | `A change must be { words, day, time, repeat, weekDays? }: texts for words, day, time and repeat, and weekDays as a list of numbers` |
| 400 | `Not saved: the reminder has no words.` |
| 400 | `Not saved: the words are longer than 200 characters. Shorten them.` |
| 400 | `Not saved: the words hold a line break or a control character. Write them in one line.` |
| 400 | `Not saved: the words hold a hidden character that turns the direction of text. Leave it out.` |
| 400 | `Not saved: the words hold a hidden tag character. Leave it out.` |
| 400 | `Not saved: the words hold a hidden character that shows nothing. Leave it out.` |
| 400 | `Not saved: this day does not exist.` |
| 400 | `Not saved: this time does not exist. A time is written as 09:00.` |
| 400 | `Not saved: a reminder repeats every day, week, month or year, or not at all.` |
| 400 | `Not saved: choose at least one weekday.` |
| 400 | `Not saved: weekdays go only with a reminder that repeats every week.` |
| 400 | `Not saved: a weekday is a number from 1 for Monday to 7 for Sunday.` |
| 400 | `Not saved: this time has passed. Choose one after Thu 31 Dec 2026, 18:04.`, with the time now, or the newest time that came due when that is later |
| 409 | `Not saved: there are 200 reminders already. Delete one first.` |

#### Acts on a reminder

Done and Snooze name the time they are for: `dueAt`, as the list gave it. So a press on an old page never ends a newer time. When that time is no longer due, because a newer one came or the reminder was changed or has ended, the answer is 409. A time that is done already is no refusal: Done then answers 200 with `wasDoneAlready` true and changes nothing.

Done ends a reminder without a repeat, and a repeating one comes again at its next time. A snooze runs for 30 minutes, for 2 hours or until 09:00 of the next day. A paused reminder does not come until it is resumed, and then goes on with its next time from now. Pausing a paused one, resuming one that is not paused and deleting an ended one answer 200 and change nothing.

| Code | `error` |
|---|---|
| 400 | `Done must be { dueAt }: the time that is done, as the list gave it` |
| 400 | `A snooze must be { dueAt, length }: the time that is due, as the list gave it, and a length of 30-minutes, 2-hours or tomorrow-morning` |
| 409 | `Not marked as done: this time of the reminder is no longer due.` |
| 409 | `Not snoozed: this time of the reminder is no longer due.` |
| 409 | `Not snoozed: the reminder comes again before that.` |
| 409 | `Not paused: only a reminder that repeats and has not ended can be paused.` |
| 409 | `Not resumed: this reminder is done or deleted.` |

#### The schedule

The server looks for reminders whose time has come when it starts and every 15 seconds, also in development mode. No model takes part, so a reminder comes also when the agent cannot reply.

- **Due:** each time becomes due once. When several times of a repeating reminder passed while the server was off, only the last of them becomes due.
- **Sent:** each [device](#devices-that-get-notifications) that is on then gets one notification, and one more when a snooze ends. Its title is the time, such as `Due Fri 1 Jan 2027, 09:00`, and its body the words, or `Open Gengar to read it.` when they are hidden. At most 20 reminders are sent every 15 seconds, so of many with the same time some come a little later.
- **Late:** a notification that is sent more than 5 minutes after its time says `Late, was due Fri 1 Jan 2027, 09:00`. After the server was off, each reminder that is due comes once in this way.
- **Tried again:** only when it is certain that the push service does not have the notification: there was no connection, or the answer was 429 or 503. The second try is 5 seconds after the first, and the third and last 30 seconds after that. A reminder that was done, snoozed, deleted or given another time meanwhile is not tried again. A further try has the words as they are then, hidden or not, and goes only to devices that are still on.
- **Never twice:** the send is noted before the first request. When the server breaks off in the middle, or a push service gives no clear answer, that notification is not sent again. A stop tries nothing again either, and gives a request that is under way up to 4 seconds for its answer.

What became of it stands in `sendResult`: `sent` when the push service of at least one device took it, which does not say that the device showed it; `no_device` when no device was on; `not_delivered` when none took it, or 3 minutes after a send that was broken off. The reminder is due in every case. A push service that answers 404 or 410 no longer knows the device, which is then off.

#### Devices that get notifications

A device is a browser that the owner turned notifications on for. `PUT /api/push/device` takes what the browser's `PushSubscription` gives: the address at its push service and two keys, with which a notification is sealed so that only this browser can read it. The same address again replaces the keys. At most 10 devices are on at a time. No answer holds an address or a key of a device.

`POST /api/push/others-off` turns off every device but the one with this address. Without an address, as from a browser that gets no notifications itself, it turns off all; an address that is no text is refused with 400, so that a mistake does not do that. A device that was turned off this way is refused with 409 from then on, so it does not turn itself on again at its next visit, and `DELETE` does not change that. To turn it on, its browser has to make a new subscription, which has a new address. A device that `DELETE` turned off itself is forgotten. `DELETE` answers 204 also when no device has the address.

No way of turning a device off calls back what its push service has already taken. A phone that was without power or a connection meanwhile can still show that later, with the words unless they were hidden before. A push service keeps a notification for up to 28 days, and that of a repeating reminder that is not paused only until its next time. So one that came before the [quiet hours](#what-a-loop-tells-you) can still ring in them.

The page gives the server the subscription of its browser again when it starts and at each look, as long as the browser has one and the owner allows notifications. It ends it when the answer is 409, and the device stays off. When the key of the server changed, the server takes the old address first and forgets it, and then the page makes a new subscription. It never asks the browser for the permission at a visit. Where the browser has more than one page of Gengar open, they do this one after the other, so that no address is left at the server that no browser has.

A device has no tie to the login: it stays on after its login has ended and goes on getting the words of each reminder and loop. Done, Snooze and the page need the login. To end it from another device there is `POST /api/push/others-off`, and `hideWords` keeps the words out.

`hideWords` holds for all devices. It is false at first. While it is true, no notification that the server sends holds the words of a reminder, or the name or the words of a loop, not even sealed. One that a push service has already taken cannot be called back, and can still show them.

The owner sets the quiet hours under Notifications on the page of the reminders and loops. `quietHours` is one span for every day, such as `{ "from": "22:00", "to": "07:00" }` in Kolkata time, or null when it is off. At first it is from 22:00 to 07:00. It begins at `from`, ends just before `to`, and goes over midnight when `to` is the earlier time. It holds for all devices and for [what loops tell](#what-a-loop-tells-you) alone: a reminder comes at its time, also within it.

| Code | `error` |
|---|---|
| 400 | `A device must be { endpoint, keys: { p256dh, auth } }: texts, as the browser gave them` |
| 400 | `The body must be { endpoint }: the address of this device, as the browser gave it` |
| 400 | `The choice must be { hideWords }: true or false` |
| 400 | `Quiet hours must be { from, to }: times of day such as 22:00 and 07:00, or { off: true }` |
| 400 | `This time does not exist. A time is written as 09:00.` |
| 400 | `From and To are the same. Choose two different times.` |
| 400 | `Not turned on: the address of this device is not one of a push service.` |
| 400 | `Not turned on: the keys of this device are not usable.` |
| 409 | `Not turned on: this device was turned off.` |
| 409 | `Not turned on: 10 devices get notifications already. Turn one off first.` |

### Loops

A loop is a task that Gengar repeats by itself: every 15 minutes up to every 12 hours, at a set time of day, week or month, or at a time that each run sets for the next. It has a model, a limit for each month and a last day. It is made, changed and set again in a form on the [page](#page), or by a [route](#reading-and-setting-loops). The agent has no tool for it.

Each go at the task is a run, in a [chat of its own](#the-chat-of-a-run) with a new session. The agent gets the task, the time now, and of the run before its time, its result and the words it said. When that run read code, its words are left out.

#### Reading and setting loops

```
curl -X POST -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"createId":"5d1f0c7a-2b3e-4f60-8a91-c2d3e4f5a6b7","name":"Free disk space","task":"Say how full the disk is when it is over 80 %.","when":{"kind":"interval","minutes":180},"model":"haiku","monthLimitUsd":5,"lastDay":"'"$(date -d '30 days' +%F)"'"}' \
  http://127.0.0.1:4310/api/loops
```

`lastDay` is today or a day in the year after it. Several spaces in a row in `name` are stored as one. `createId` is a UUID that the client makes for each new loop, so a request that is sent again makes no second one. The repeat answers 200 with the loop as it stands now. `when` is one of three:

- `{ kind: "interval", minutes }`: 15, 30, 60, 120, 180, 360 or 720 minutes. The first run starts at once.
- `{ kind: "times", timeOfDay, repeat, weekDays?, monthDay? }`: a time such as `09:00` in Kolkata, each `day`, `week` or `month`. A week needs `weekDays`, from 1 for Monday to 7 for Sunday, and a month needs `monthDay`, from 1 to 31. A shorter month has it on its last day.
- `{ kind: "self" }`: the first run starts at once, and each run sets the next.

`GET /api/loops` lists the loops in the order of the page: those that need you, those that are coming up, the paused ones, the ended ones and those that were deleted in the last 7 days. Every field whose name ends in `Line` is a text to show as it is, and its times are Kolkata time. `all` is `{ usedUsd, limitUsd, line }`. Each loop of the list has:

| Field | Value |
|---|---|
| `id`, `name` | its id and its name |
| `part` | where it stands in the list: `for_you`, when a command waits or words are not read yet; `coming_up`; `paused`; `ended`; or `deleted` |
| `state` | the first of these that holds: `deleted`; `ended`; `waiting`, for the answer to a command; `running`; `paused`; `at_limit`, when less than 1 cent is left under one of the three limits; `due`; or `coming_up`. Money that is only held back makes no loop `at_limit` |
| `pauseReason` | `owner`, `failures` after 3 failed runs in a row, or `other_text` for one that was made beside text that is not yours. Also beside another state, such as running or ended. Null for a loop that was not paused |
| `stateLine` | the state in words, such as `Next run Fri 1 Jan 2027, 12:00`. In the first minute after a loop is due it is `Starts in a moment`, unless what is under way holds the loop up. When the next run would come only after the last day, it is `No more runs. Its last day is Sun 31 Jan 2027.`, and at a limit `At its limit of $5.00. No more runs before its last day, Sun 31 Jan 2027.` |
| `pausedLine` | that it is paused, for a paused loop whose run waits or goes on, else null |
| `lastLine` | how the last run ended, or `No run yet`. Null while the first run waits or goes on |
| `costLine` | the cost of this month with its limit, and the whole cost for one that is over |
| `waitingRunId`, `runningRunId` | the run that waits or that is under way, else null |
| `unreadRunId` | the last run with words for you, when you have not read it, else null. One that ended without a result counts as one with words |
| `isLastLineUnread` | true when `lastLine` is of that run |

One loop has these as well:

| Field | Value |
|---|---|
| `task`, `when`, `model`, `monthLimitUsd`, `lastDay` | as they were set |
| `monthUsedUsd` | its cost of this month in dollars |
| `version` | goes up with each change. `PUT` takes the one that was read |
| `madeBesideOtherText` | true while name and task were set beside text that is not yours, and neither a change, a set again nor Resume has confirmed them |
| `whenLine`, `monthLine`, `totalLine`, `lastDayLine` | when it runs, its cost of this month with its limit, its whole cost, and its last day |
| `saidLast` | `{ runId, timeLine, words }` of the last run that said something, else null |

`runs` has the newest first, and `hasMore` is true when there are runs before the last of these. Each run of the list has:

| Field | Value |
|---|---|
| `id`, `timeLine` | its id and when it started |
| `state` | `running`; `waiting`, for the answer to a command; or `ended` |
| `result` | `said`, `nothing`, `no_result`, `denied`, `stopped`, `limit`, `failed`, `server_stopped`, or `closed` when its loop ended or was deleted while it waited. Null until it has ended |
| `resultLine` | what it said, or how it ended. One that was cut off names the limit that was reached, or none when that limit was raised since |
| `costLine` | its cost, with `about` for an estimate. Null until it has ended |

One run has:

| Field | Value |
|---|---|
| `chatId` | the [chat](#the-chat-of-a-run) with its messages |
| `markerLine` | when it started |
| `state`, `result` | as in the list |
| `statusLine` | how it ended. Null while it goes on, and where its cost stands alone |
| `costLine` | its cost. Null until it has ended |

A change holds from the next run, and the time of that run is set anew only when `when` changed. Pause lets a run that is under way go to its end. Resume starts the loop at once, or at its next set time. Delete stops a run that is under way and closes one that waits, and until 7 days later the loop can be set again with its runs. A loop that was paused stays so after a change or a set again, until Resume. A change or a set again that is sent again after a lost answer is answered with 200 and the loop, as long as what is stored is what was asked. Pausing a paused loop, resuming one that is not paused and deleting a deleted one answer 200 and change nothing. A limit is changed by these routes alone. Raised, it lets a loop that stood at it go on within 15 seconds.

A 500 is no refusal. An act is stored before the loop is read for the answer: make, change, pause, resume, delete and set again. When that read takes too long, the act can answer 500 though it holds. The same request sent again then answers 200 with the loop.

A refusal is `{ error }` with one of these sentences, and nothing is changed then, other than after the 500 above. Those about what the name holds come for the task as well, with `The task` in front:

| Code | `error` |
|---|---|
| 400 | `An id must be a number of 1 to 18 digits` |
| 400 | `A loop must be { createId, name, task, when, model, monthLimitUsd, lastDay }: a createId that is a UUID, texts for name, task, model and lastDay, a number for monthLimitUsd, and a when of { kind: "interval", minutes }, { kind: "times", timeOfDay, repeat, weekDays?, monthDay? } or { kind: "self" }` |
| 400 | `A change must be { version, name, task, when, model, monthLimitUsd, lastDay }: the version of the loop as it was read, texts for name, task, model and lastDay, a number for monthLimitUsd, and a when of { kind: "interval", minutes }, { kind: "times", timeOfDay, repeat, weekDays?, monthDay? } or { kind: "self" }` |
| 400 | `To set a loop again takes { name, task, when, model, monthLimitUsd, lastDay }: texts for name, task, model and lastDay, a number for monthLimitUsd, and a when of { kind: "interval", minutes }, { kind: "times", timeOfDay, repeat, weekDays?, monthDay? } or { kind: "self" }` |
| 400 | `A limit for all loops must be { usd }: a number of dollars` |
| 400 | `The runs are read from the newest, or with ?before= and the id of a run` |
| 400 | `This request takes no body` |
| 400 | `The loop has no name.` |
| 400 | `The name is longer than 80 characters. Shorten it.` |
| 400 | `The name holds a line break or a control character. Write it in one line.` |
| 400 | `The loop has no task.` |
| 400 | `The task is longer than 2,000 characters. Shorten it.` |
| 400 | `The task holds a control character. Leave it out.` |
| 400 | `The name holds a hidden character that turns the direction of text. Leave it out.` |
| 400 | `The name holds a hidden tag character. Leave it out.` |
| 400 | `The name holds a hidden character that shows nothing. Leave it out.` |
| 400 | `The name holds a blank that only looks like a space. Write a plain space.` |
| 400 | `The name holds an accent or vowel sign without its letter. Leave it out.` |
| 400 | `The interval is 15 or 30 minutes, or 1, 2, 3, 6 or 12 hours.` |
| 400 | `This time does not exist. A time is written as 09:00.` |
| 400 | `A loop repeats every day, week or month.` |
| 400 | `Choose at least one weekday.` |
| 400 | `Weekdays go only with every week.` |
| 400 | `A weekday is a number from 1 for Monday to 7 for Sunday.` |
| 400 | `The day of the month is a number from 1 to 31.` |
| 400 | `A day of the month goes only with every month.` |
| 400 | `The model is Haiku, Sonnet, Opus or Fable.` |
| 400 | `The limit of a month is in whole dollars, from $1.00.` |
| 400 | `That is over the limit for all loops, $50.00.` |
| 400 | `This last day does not exist.` |
| 400 | `The last day has passed.` |
| 400 | `The last day is more than a year ahead.` |
| 400 | `It would not run before its last day is over.` |
| 400 | `It would not run again before its last day is over. To end it now, delete it.` |
| 400 | `The limit for all loops is in whole dollars, from $1.00 up to the credit, $200.00.` |
| 404 | `This loop does not exist.` |
| 404 | `This run does not exist.` |
| 409 | `Not saved. This loop was changed meanwhile.` |
| 409 | `There are 50 loops already. Delete one first.` |
| 409 | `This loop has ended or was deleted. Set it again first.` |
| 409 | `This loop has not ended.` |
| 409 | `This run is not running.` |
| 409 | `This run has not ended yet.` |
| 503 | `The loops could not be read in time` |

#### What a run can reach

| A run can | A run cannot |
|---|---|
| look up what Gengar [knows of itself](#knowing-itself) | open a web page, a mailbox or a calendar |
| search the [memories](#memory) | save, change or delete a memory. It gets no memories by itself either |
| [read code](#reading-code), where the server has the code helper | set, change or delete a [reminder](#reminders) or a loop |
| [run commands](#running-commands), where the server has them. The same ones wait for you as in any chat, and once code was read every command does | use the network in a command, or go past a command that waits |
| end with words for you, at most 200 characters, or with nothing to say | take a message from you |

The server holds these bounds, not the instructions of the agent. A command that waits has no time limit. Until it is allowed or denied, its loop starts no other run, while other loops go on.

#### When a run starts

The server looks for loops whose time has come when it starts and every 15 seconds, also in development mode, where a run gets the fixed sentence as its reply.

- **One at a time:** while a run of any loop is under way, no other starts. Then the loop that has been due for the longest time is first. One that is at its limit or cannot start is passed over and stays due. Chats never wait for a run.
- **Once after downtime:** a loop whose time passed while the server was off, however often, runs once, and its next time lies after now.
- **Cut off by a stop of the server:** a run whose reply had begun ends there and is not repeated, since it can have done a part of its task. One that had not begun runs once after the start.
- **10 minutes:** a reply of a run that takes longer is stopped, and the run counts as failed. After 3 failed runs in a row the loop pauses. A run without the agent's [key](#agent) fails as well, before the model is called.
- **The last day:** when that day is over in the time zone of the loop, the loop ends. A run that is under way goes to its end, and one whose command waits is closed.
- **Deleted:** 7 days after its delete a loop is removed with its runs, their chats and the agent's files of them, at most 50 chats every 15 seconds. That cannot be undone.

#### What a loop tells you

The server sends these notifications every 15 seconds, right after it looked for loops whose time has come, to each [device](#devices-that-get-notifications) that is on. They have no buttons, and a command that waits is in none of them.

| What happened | Title | Body | [Address](#page) |
|---|---|---|---|
| a run said something, or ended without a result | `Loop: Free disk space` | its words, or `Ended without a result. Read the run.` | `/loops/<id>/<run id>` |
| a command waits for your answer | `Loop waits: Free disk space` | `A command needs your answer. Open Gengar to see it.` | `/loops/<id>/<run id>` |
| the loop is at a limit | `Loop at its limit: Free disk space` | its `stateLine`, which names the limit, such as `At its limit of $5.00. Goes on Mon 1 Feb 2027.` | `/loops/<id>` |
| its last day is over | `Loop ended: Free disk space` | `Its last day was Sun 31 Jan 2027.` | `/loops/<id>` |
| it paused after 3 failed runs in a row | `Loop paused: Free disk space` | `3 runs in a row failed.` | `/loops/<id>` |

While `hideWords` is true the titles name no loop, such as `A loop has something to say`, and the bodies hold neither words nor a limit. So it is also for a loop that was made beside text that is not yours, until you save or resume it on the page. A run with nothing to say, a single failed run, a run that you stopped and a loop that you paused send nothing.

- **Told once:** a loop tells only the newest of these, and its notification takes the place of the one before. The send is noted before the first request and [tried again](#the-schedule) as that of a reminder, so after a crash it can be missing, but it never comes twice. Without a device that is on, it counts as told. The page shows it in every case.
- **Quiet hours:** in the [quiet hours](#devices-that-get-notifications) loops run but send nothing, not even a further try. At the first look after them each loop that still has something to tell sends one notification. What you read, answered, resumed, deleted or set again meanwhile sends none, as the page shows it.
- **A limit once a month:** each loop tells of a limit once in each cycle of the credit, when it was due or was cut off there. A loop that only waits for money that is held back tells nothing. Before the send the limit is checked again: when the page no longer shows the loop at a limit, as after you raised it or paused the loop, the limit is not told, and the next one it reaches is. What a run said before that limit is told then, unless you have read it or it was told already.

#### What loops may spend

Three limits hold at once: that of the loop, $5 for each month unless it is set otherwise; that of all loops together, $50 unless it is set otherwise; and the [credit](#agent), which they share with the chats. The month of all three is the cycle of the credit. Before each reply of a run the server holds back all that is left under them, and the agent ends the reply when it has spent that. So two runs never spend the same dollar.

A run can still pass its limit by one answer of the model, by the checks of its commands and by their [explanations](#explaining). A reply that ends without a result of the agent, as after a crash, counts with an estimate, at least 1 cent. At a limit no run starts until the next month, or until the limit is raised.

What a run cost still counts in the credit and in the limit for all loops after the run is removed.

#### After a restore

A restore brings back the loops and runs as they stood at the backup. Runs that came later are gone from the list, and what they cost is missing from the limits and the credit, so more can be spent in that month than they say. A loop that was deleted after the backup is there again and goes on, and one that was changed is as it was before. A loop that was due since then runs once. So look through the loops after a restore.

### Compacting

Compacting replaces what the model holds of a chat with a summary, and deletes nothing here. It is a paid model call that runs as a reply with no message before it: it has events, can be stopped and has a cost. It uses the model and effort of the chat's last reply, because another model would read the whole chat again at full price.

The reply has an empty `text` and, once the chat is compacted, one [step](#steps) with the name `compact`. The input of that step is `{ "trigger": "manual", "tokensBefore": 120000, "tokensAfter": 8000 }`. The Agent SDK also compacts a long chat by itself, and then the same step, with `"trigger": "auto"`, stands in the reply where it happened. `tokensAfter` is missing when the SDK does not tell it.

A chat with nothing to compact is refused with 409: one that has no session, or that got no reply since it was last compacted on request.

### Messages

A reply is a message too, and its `id` is the `replyId` of the event and stop routes:

```
{
  "id": "2",
  "role": "assistant",
  "text": "You could make ",
  "status": "running",
  "error": null,
  "model": "sonnet",
  "effort": "medium",
  "costUsd": null,
  "usage": null,
  "contextUse": null,
  "lastEventNumber": 1,
  "sendId": null,
  "createdAt": "2026-01-05T09:30:00.000Z",
  "toolCalls": [],
  "commands": [],
  "files": []
}
```

| Field | Holds |
|---|---|
| `role` | `user`, `assistant`, or `clear` for the place where the chat was cleared, with an empty `text` and null in the fields of a reply |
| `text` | the message, or what is saved of the reply so far |
| `status` | `running`, `done`, `stopped`, `failed` or `interrupted` (cut off by a restart) |
| `error` | why a `failed` reply failed, as a sentence |
| `model`, `effort` | what the reply was asked of, or null on the message that a [meeting](#first-meeting) begins with |
| `costUsd` | the reply's own cost, an [estimate](#agent) when it ended without telling it, or null while it runs and when it is not known. The message that a [meeting](#first-meeting) begins with cost nothing: it has null here and in `model`, `usage` and `contextUse` |
| `usage` | `{ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }` of the reply, null when `costUsd` is null or an estimate. The three input counts add up to the whole input, so the share read from the cache is `cacheReadTokens` of their sum |
| `contextUse` | what the model held of the chat when the reply ended, or null when it is not known; see [Context use](#context-use) |
| `lastEventNumber` | the reply's last saved event; `text`, `toolCalls` and `commands` hold everything up to it |
| `sendId` | the id the page sent with a user message, or null on a reply and on a message stored without one |
| `toolCalls` | the reply's [steps](#steps), in the order they were saved |
| `commands` | the [commands](#commands) the reply asked for that the server itself decided on, oldest first |
| `files` | the files sent with a user message, in the order they were saved, each such as `{ "id": "1", "name": "leeks.pdf", "mediaType": "application/pdf", "sizeBytes": 48213 }`, with one of the six types in [Files](#files). Empty on every other message |

On a user message every field from `status` to `lastEventNumber` is null, and `toolCalls` and `commands` are empty.

To reopen a reply whose `status` is `running`, a page shows its `text`, `toolCalls` and `commands` and opens `/api/replies/<id>/events?after=<lastEventNumber>`. It then gets the rest with no gap or repeat.

#### Commands

An entry of `commands` is one [command of the agent](#running-commands) that waited for the user, or that did not have to wait because the user always allows it. Any other command is only a [step](#steps). The [page](#page) shows them as cards in the reply and sends each decision to [its route](#deciding).

```
{
  "id": "1",
  "replyId": "2",
  "askedByToolCallId": "4",
  "command": "rm old.txt",
  "timeout": null,
  "status": "waiting",
  "isSudo": false,
  "protectedService": null,
  "waitsBecause": "delete",
  "warning": null,
  "cannotRunMessage": null,
  "canAlwaysAllow": true,
  "isAlwaysAllowed": false,
  "explanation": null,
  "usedByToolCallId": null,
  "loopClosed": null,
  "createdAt": "2026-01-05T09:30:00.000Z",
  "decidedAt": null
}
```

| Field | Holds |
|---|---|
| `id` | the command's id |
| `replyId` | the reply that asked for it |
| `askedByToolCallId` | the `id` of the [step](#steps) that asked for the command, which gives its place in the reply, or null when that step was not saved |
| `command` | the whole text of the command |
| `timeout` | the time limit the agent asked for, in milliseconds, or null when it named none |
| `status` | `waiting`, `allowed`, `denied`, `used` (allowed, and then taken by a step), or `always_allowed` (it did not wait, because the user always allows this text) |
| `isSudo` | true when the command uses sudo or a program like it |
| `protectedService` | the name of the protected service the command touches, or null |
| `waitsBecause` | `sudo`, `protected_service`, `code_was_read`, `delete`, `send` or `asked_by_agent`; null when `status` is `always_allowed` |
| `warning` | a sentence that names the protected service, or null when there is none |
| `cannotRunMessage` | why the command cannot be allowed, as a sentence, or null. Every sudo command has `Gengar has no sudo helper yet` |
| `canAlwaysAllow` | false for a sudo command, for one that touches a protected service, for one asked for in a chat that counted as one that [read code](#which-commands-wait), and for every command while its chat counts as one |
| `isAlwaysAllowed` | true when `canAlwaysAllow` is true and exactly this text is [always allowed](#always-allow) at the moment of the read, whatever the `status`; a removal makes it false again, and so does code that the chat reads |
| `explanation` | what the command does, in plain words, or null until it was [asked for](#explaining) |
| `usedByToolCallId` | the `id` of the [step](#steps) that used the command, or null when it is not used or that step was not saved |
| `loopClosed` | why a `waiting` command in the [run of a loop](#the-chat-of-a-run) can no longer be allowed: `deleted` when its loop was deleted, `ended` when its loop has ended, `run_ended` when only the run has ended, as after its loop was set again. A command that uses sudo has it too once its run has ended; its `cannotRunMessage` is then the reason to show. Null for every other command |
| `createdAt` | when the command was saved |
| `decidedAt` | when the user allowed or denied it, or null |

The same call asked for again while it waits adds no entry: the command stays with the reply that asked first. So a page looks for waiting commands in all messages of the chat.

##### Which commands wait

The server goes by the text of a command and by whether its chat has read code, and never runs the command to find out. The first row that fits gives `waitsBecause`:

| `waitsBecause` | The command |
|---|---|
| `sudo` | has the word `sudo`, `sudoedit`, `su`, `doas`, `pkexec` or `run0` |
| `protected_service` | names `cloudflared`, `tailscale`, `n8n`, `whatsapp-connect-mcp`, `mac-alert-receiver` or `docker` anywhere, also inside a longer word |
| `code_was_read` | is any other command, in a chat that has read code since its last [clear](#clearing) |
| `delete` | has the word `rm`, `rmdir`, `unlink`, `shred`, `truncate` or `rimraf`, an option such as `-delete`, `--del` or `--remove-files`, or a git call that can lose work, such as `git clean` or `git reset --hard` |
| `send` | has the word `mail`, `mailx`, `sendmail`, `msmtp` or `mutt` |
| `asked_by_agent` | fits none of these, but the Agent SDK's own check asks for permission |

A chat counts as one that has read code from the moment the agent begins to read, also when nothing could be read. Text in the code can ask the agent for a command, so from then on each command of the chat waits, also a harmless or an [always allowed](#always-allow) one. An approval still covers one run. Compacting the chat or a restart of the server changes nothing about it; only a clear ends it. Allowing a command that was asked for before the clear, in the chat that had read code, makes the chat count as one again, because the agent is told the command's text. A command that came only after its reply had ended and the chat was cleared counts as asked for in such a chat. When the server cannot find out whether the chat has read code, the command is refused.

Upper and lower case count the same, except in the options of git, and a word is also found in quotes, after a slash or in a file name such as `rm-old.txt`. So some harmless commands wait. The rules can be evaded; [Running commands](#running-commands) says how, and what holds then.

The input of a command may have three members: `command`, up to 10,000 characters; `description`, up to 1,000 characters; and `timeout`, a finite number. An input with anything else is refused, and does not wait. So is an empty or blank `command`, and a `command` or `description` with a character that a page does not show clearly: a control character other than newline and tab, an invisible, a private-use or an unassigned one, or a blank other than the plain space. The same goes for a mark that stands on no letter or digit, for 5 or more stacking marks or 17 of any kind in a row, and for more than 16 characters drawn as one letter: they are overlooked, cover other text, or run past the edge.

##### Explaining

`POST /api/commands/<id>/explanation` answers with what a command does, what it changes and whether that can be undone, in a few plain sentences of at most 1,000 characters. `POST /api/tool-calls/<id>/explanation` does the same for the command of a `Bash` step, such as one that ran by itself. A page asks for it when it shows a card or opens such a step.

The first request for a text makes a paid call to Haiku, and takes some seconds. The answer is stored for this exact text, so every later request gets it at once, from any chat, also while the agent cannot reply. The call sees only the command: not the chat, not the agent's `description`, and not the `timeout`. One explanation is made at a time.

A page offers Allow only once the explanation has come, so that a person can read it first. When none came, it offers to ask again, and Deny. After a 502 it asks again only when the person wants it to, because each try is paid. The body `{ "skipIfFailed": true }` is for a request that no person asked for, as after a reload or in another tab: when the last call for this text gave no explanation, it gets the 502 at once and pays nothing. A request without a body makes the call again. The server remembers the last 1,000 failed texts, as hashes and until it restarts. A stored explanation stays: after a change of the instructions, a migration has to empty the table `explanations`.

An explanation can be wrong, because the command itself can try to mislead the model. So a page always shows the exact command with it, shows the explanation as text and not as Markdown, and says so when there is none. In development mode the explanation is the invented reply.

##### Deciding

`POST /api/commands/<id>/decision` takes one of these:

- `{ "decision": "allow" }` allows the command once. It answers with the `replyId` of a new reply, in which the agent runs the command, unless [auto mode's check](#running-commands) refuses it. That reply is a paid model call with the model and effort of the reply that asked, and has no message before it. So the step that uses the command is in a later reply than the command's own `replyId`.
- `{ "decision": "allow", "alwaysAllow": true }` does the same, and [always allows](#always-allow) the text from then on.
- `{ "decision": "deny" }` denies the command. It covers this request only: the agent can ask again, and an always allowed text stays allowed. It calls no model, and also works while the chat has a reply running, the credit is used up or the agent cannot reply.

The reply that asked does not pause for the decision: it goes on without the command and ends. A command can be allowed only while no reply of the chat runs, so a page offers Allow after [`finished`](#events), and offers the next one after the reply of the last has ended.

In the [chat of a run](#the-chat-of-a-run) a command can be allowed only while the run waits for it. The reply that follows belongs to the run: it has the tools of a run, and may spend what the limit of its loop, the limit for all loops and the credit still leave. When they leave nothing, or another run or reply holds it, the answer is 409 and the command goes on waiting. When the new reply does not start, the command goes on waiting as well, and the answer is that of the failure. A command of a loop that was paused can be allowed. Once the last waiting command of a run is denied, the run ends.

This allows a command, lists the always allowed ones and takes one off the list. The first call needs a waiting command, which no chat gets in development mode:

```
curl -X POST -H 'Origin: http://localhost' -H 'Content-Type: application/json' \
  -d '{"decision":"allow","alwaysAllow":true}' http://127.0.0.1:4310/api/commands/1/decision
# {"replyId":"3"}
curl http://127.0.0.1:4310/api/always-allowed-commands
# {"alwaysAllowedCommands":[{"id":"1","command":"rm old.txt","createdAt":"2026-01-05T09:30:00.000Z"}]}
curl -X DELETE -H 'Origin: http://localhost' http://127.0.0.1:4310/api/always-allowed-commands/1
```

A page that gets no answer reads the chat again, which shows the command's `status` and the new reply. The same decision sent again is refused with 409 when the first one was stored, or with 503 while the agent cannot reply or the server is shutting down. A refused decision leaves the command as it was; the sentences are in [Refusals](#refusals).

An approval covers the exact input the agent asked with, apart from its `description`, in the same chat, for one run within 5 minutes of `decidedAt`. After that the command no longer runs, its `status` stays `allowed`, and it cannot be allowed again. When the agent makes the call again, it is a new command with its own `id`, unless it no longer has to wait.

A `used` or `always_allowed` command may not have run when it has no finished step: `usedByToolCallId` is null, or that step is not `done` or `failed`. One that [auto mode's check](#running-commands) refused did not run either, and its step is `failed`. The same goes for an `always_allowed` one when the agent began to read code while the server checked it: it then waits as a command of its own.

##### Always allow

An always allowed command runs without asking only in a chat that has [read no code](#which-commands-wait) since its last clear. In one that has, it waits like any other command, and no command there can be set to always. This holds for calls made from then on: a command that already waits with the same text still needs its own decision. The whole text has to be the same, character for character: `rm old.txt` does not cover `rm  old.txt`. The rest of the input, such as `timeout`, can differ. Only the text is compared, not the files it names: a script that is always allowed also runs after the agent has changed it. A sudo command and one that touches a protected service can never be always allowed.

`GET /api/always-allowed-commands` lists them, and `DELETE /api/always-allowed-commands/<id>` takes one off the list, by its `id` there and not the id of the command that was decided. The same text is then checked like any other command: it waits again when a [rule](#which-commands-wait) fits it, and otherwise when the Agent SDK's own check asks. An approval already given still counts.

### Context use

```
{
  "tokens": 11000,
  "limitTokens": 200000,
  "compactsAtTokens": 167000,
  "parts": [{ "name": "System prompt", "tokens": 1000 }, { "name": "Messages", "tokens": 10000 }]
}
```

These are the Agent SDK's own estimates, and asking for them makes no API call. `limitTokens` is the size the SDK measures against, which can be less than the model takes. At `compactsAtTokens` it [compacts](#compacting) by itself; the field is missing when it does not. The names of the parts are the SDK's. The chat's last known use is in the newest reply after the last `clear` whose `contextUse` is not null: it is null while a reply runs, and stays null when the reply ended without one.

### Steps

A step is one tool call of a reply. The API calls it a tool call: it is an entry of `toolCalls`, and the data of the two step events:

```
{
  "id": "1",
  "parentToolCallId": null,
  "name": "Read",
  "status": "done",
  "textPosition": 5,
  "inputText": "{\"file_path\": \"/srv/notes/groceries.md\"}",
  "isInputCut": false,
  "result": "Bread, apples and tea",
  "isResultCut": false
}
```

| Field | Holds |
|---|---|
| `id` | the step's id |
| `parentToolCallId` | the `id` of the step this one runs under, or null |
| `name` | the tool's name, or `compact` for a [compaction](#compacting). A tool that the agent itself calls `compact` is stored as `tool:compact` |
| `status` | `running`, `done`, `failed`, `interrupted` (the reply ended first) or `taken_back` (the Agent SDK withdrew the step, also after it had finished) |
| `textPosition` | an index into the reply's `text` as a JavaScript string: `text.slice(0, textPosition)` came before the step |
| `inputText` | the first 2,000 characters of the input's JSON text, so not always whole JSON |
| `isInputCut` | true when `inputText` is not all of the stored input |
| `result` | the first 2,000 characters of the result, or null when there is none |
| `isResultCut` | true when `result` is not all of the stored result |

Five rules hold for what is stored of a step:

- A name is cut to 200 characters.
- An input nested deeper than 20 levels is stored as `{ "notStored": "too_deeply_nested" }`, and one whose JSON text is over 100,000 characters as `{ "notStored": "too_large" }`.
- The input of `mcp__memory__propose_points` is stored as `{ "notStored": "points" }`, because a list that is refused for a secret holds it. When such a call fails without an answer of the server's own, a fixed sentence stands in place of the result, which can repeat the points. That also holds for a call that was stopped, whose list can have been made all the same.
- The input of `mcp__memory__remember` is stored as `{ "notStored": "fact" }`, because a fact that is refused for a secret holds it. What was saved stands in the result. When such a call fails without an answer of the server's own, a fixed sentence stands in place of the result here too.
- A result is cut to its first 130,000 characters, and a last line then says how many were left out: `[70000 characters left out]`.

`isInputCut` and `isResultCut` compare with what is stored, not with what the tool was given or gave. So an input that was left out has `isInputCut` false, and is known by its `notStored` field.

A step that is `taken_back` may have run, in part or in full, and its effects are not undone. It keeps the result it had. One taken back before it had a result has none, even when it ran.

`GET /api/tool-calls/<id>` gives all that is stored of one step: `{ id, replyId, parentToolCallId, name, status, input, result }`. Here `input` is the value itself, not its JSON text, and `result` is all of the stored text, or null while the step runs, when it was `interrupted` and when it was `taken_back` before it had a result. The answer is the step as it is now.

With `GENGAR_DEV_NO_LOGIN=1 GENGAR_DEV_REPLY_STEPS=1 npm start` running and one message sent, the first step of a new database is read so. The ids depend on the database:

```
curl http://127.0.0.1:4310/api/tool-calls/1
# {"id":"1","replyId":"2","parentToolCallId":null,"name":"Read","status":"done","input":{"file_path":"/srv/notes/groceries.md"},"result":"Bread, apples and tea"}
```

### Events

The stream is server-sent events. Each stored event has a number, counted from 1 for each reply:

```
id: 1
event: text
data: {"text":"This "}

id: 2
event: tool_call_started
data: {"id":"1","name":"Read","result":null,"status":"running","inputText":"{\"file_path\": \"/srv/notes/groceries.md\"}","isInputCut":false,"isResultCut":false,"textPosition":5,"parentToolCallId":null}

id: 15
event: finished
data: {"status":"done"}
```

This is from the reply with `GENGAR_DEV_REPLY_STEPS=1`, with events 3 to 14 left out. The ids of steps depend on the database.

- `text` holds the next piece of the reply.
- `tool_call_started` holds a [step](#steps) that has begun, with `status` `running`.
- `tool_call_finished` holds the same step again, now `done`, `failed` or `taken_back`, with its result if it has one. It comes a second time for a step that is `taken_back` after it was `done` or `failed`.
- `command_waiting` holds `{ commandId }`: the id of a [command](#commands) that now waits for the user to allow or deny it. It comes once, in the reply that first asked. The same call asked for again while it waits, with nothing or only its `description` changed, a command stored after its reply ended, and a decision give no event, so the command may no longer wait when a page reads the event again. When the event comes, the command is already in the `commands` of `GET /api/chats/:id`. A page reads the chat again to show it, and to see a later `status`. An `always_allowed` command comes with no event of its own, so a page finds it only by reading the chat again.
- `finished` is the last event, and the stream ends after it. Its `status` is `done`, `stopped`, `failed` or `interrupted`. A failed reply also has an `error` sentence.
- Lines that start with `:` are comments. One opens the stream, and one follows every 15 seconds while nothing else is sent.

A page keeps the steps by `id`: each step event adds its step, or replaces the one with that `id`. A step still `running` when `finished` comes is `interrupted`, and gets no event of its own.

A page closes the connection when it gets `finished`; an `EventSource` left open would connect again and again. A stream that ends without `finished` was cut off: the login expired, the server is closing, or the events could not be read. The page then connects again and gives the last number it has, in the `Last-Event-ID` header or as `?after=<number>`, and gets the events after it. After an expired login the new connection is refused until the user logs in again, so the page reloads to log in and then continues from its last number. A reply runs on whether or not a page is connected.

A `finished` event with no `id` means the reply's end could not be saved. Its chat keeps showing the reply as `running` until the next message is sent there, a command of it is allowed, or the chat is compacted or cleared: the server then saves the end first. While that still fails, each of these is refused with 409.

### Refusals

These routes and the login check refuse with `{ "error": "<a sentence>" }`:

| Code | Cause |
|---|---|
| 400 | an id, event number or body that is not as described here, or an empty file |
| 401 | no login, or one that is not valid |
| 402 | sending a new message, compacting, allowing a [command](#commands) in a chat that is no [run](#the-chat-of-a-run), or explaining one, once this cycle's [credit](#agent) is used up |
| 403 | another account, a request from another site, or in development mode one that is not local |
| 404 | the chat, reply, step, command, always allowed command, file, [memory](#memories), [reminder](#reminders), [loop, run of a loop](#reading-and-setting-loops), save to undo or list of a [meeting](#first-meeting) does not exist, or the memory to pin was replaced |
| 409 | sending, compacting, clearing, allowing a command or [saving the list](#saving-what-a-meeting-understood) of a meeting while the chat has a reply running, saving a list when there is a newer one, deleting a chat whose reply cannot be saved or whose [memories](#the-memories-of-a-deleted-chat) are not those that were confirmed, deciding a command that no longer waits, allowing one that cannot run, allowing one of a [run](#the-chat-of-a-run) that has ended, or whose loop is over, at a limit or without free money, always allowing one that touches a protected service or is in a chat that read code, compacting a chat with nothing to compact, sending to the [chat of a run](#the-chat-of-a-run) or compacting, clearing, archiving, taking out of the archive or deleting it, sending another text or other files with a `sendId` the chat already has, sending a file that does not exist or already belongs to a message, stopping a reply that is not running, asking for the [first meeting](#first-meeting) to open by itself when that is not due, undoing a save of a [memory](#memories) that is undone already or cannot be taken back, [deleting](#deleting-a-memory) or [correcting](#correcting-a-memory) a memory that was changed since it was read, correcting one to a text that is refused, an act on a [reminder](#reminders) that cannot be done now, such as Done for a time that is no longer due, an act on a [loop](#reading-and-setting-loops) or its run that cannot be done now, or a change of one that was changed meanwhile, or turning on a [device](#devices-that-get-notifications) that was turned off from another one, or an eleventh |
| 413 | a message body over 2 MiB, any other JSON body over 1 MiB, a [file](#files) over a limit, files that are too large [together](#sending), or memories that do not fit into one [export](#exporting-the-memories) |
| 415 | a body whose `Content-Type` the server does not take, or a [file](#files) that is not sent as one, is of another type or cannot be read |
| 422 | saving a list of a [meeting](#saving-what-a-meeting-understood) with a point that cannot be a memory |
| 428 | deleting a chat without a body when [memories](#the-memories-of-a-deleted-chat) would go with it |
| 500 | a failure on the server |
| 502 | no explanation came; asking again tries again |
| 503 | the agent cannot reply, the server is shutting down, the login cannot be checked, a read of the [loops](#reading-and-setting-loops), or a read or an [export](#exporting-the-memories) of the [memories](#all-memories-and-one-memory), took too long, or another export is being made |

The [command](#commands) routes refuse with these sentences:

| Code | `error` |
|---|---|
| 400 | `An id must be a number of 1 to 18 digits` |
| 400 | `A decision must be { decision, alwaysAllow? }: a decision of allow or deny, and an alwaysAllow of true or false, which only goes with allow` |
| 404 | `This command does not exist` |
| 404 | `This always allowed command does not exist` |
| 409 | `This command no longer waits for a decision` |
| 409 | `Gengar has no sudo helper yet, so this command cannot run` |
| 409 | `A command that touches a protected service cannot always be allowed` |
| 409 | `A command in a chat that read code cannot always be allowed` |
| 409 | `This chat already has a reply running` |
| 409 | `This loop is at its limit of $5.00. Raise it under Edit, then press Allow again` |
| 409 | `All loops are at their limit of $50.00. Raise it under Loops, then press Allow again` |
| 409 | `The credit of this month is used up. Press Allow again from Mon 1 Feb 2027, 05:30` |
| 409 | `A run or a reply under way holds the money that is left. Press Allow again when it has ended` |
| 409 | `The loop has ended, so this command cannot be allowed` |
| 409 | `The loop was deleted, so this command cannot be allowed` |
| 409 | `This run has ended, so this command cannot be allowed` |
| 409 | `This server runs no loops, so this command cannot be decided`, for every command of a run |
| 409 | `This step has no command to explain` |
| 409 | `This command is too long to explain`, for a step of more than 10,000 characters |
| 502 | `This command was not explained` |

Allowing and explaining a command are also refused with 402 and 503, with the same sentences as sending a message. Allowing a command in a run answers 409 instead of 402 when the credit is used up; explaining one answers 402 there too.

A path that is neither a route, nor an address or file of the [page](#page), gets Fastify's own 404, `{ message, error, statusCode }`.
