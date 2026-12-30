# Gengar: personal agent design

Status: approved 23 Dec 2026. Build starts Sun 27 Dec. `progress.md` says what is built. Private use only; rename it before anything goes public.

## What it is

One private agent that starts knowing nothing about me, learns from our own chats, holds all my tools, and runs coding sessions for me. I use it from a web app, mostly on my phone. It stays outside my claude.ai account, so sharing that account never exposes it.

Success: from my phone, I can ask about anything I discussed with it before, have it act through my tools, and have it run a coding job from start to finish.

Not in it: soul file, dreams, self-editing code, Telegram, more than one user.

## Parts

| Part | Runs as | Billed to |
|---|---|---|
| Web app and agent server | its own Linux user, `gengar` | Console API key ($200 monthly credit) |
| Postgres | local service | none |
| Session helper | `gengar-agent` | none |
| Coding sessions (Claude Code in tmux) | `gengar-agent` | Claude subscription |

Path: phone -> Cloudflare Access login -> tunnel -> web app -> agent -> helper -> tmux.

## Chat

- Laid out like the Claude mobile app: one column, message box at the bottom within thumb reach, side drawer for search and settings. On desktop the drawer stays open. Installable to the home screen.
- Streaming replies, file and photo upload, permission prompts as buttons, stop button.
- Work shows as accordions, like Claude: one line per step ("Read 3 files", "Ran tests"), live while running, folded when done, tap to open the full input and output. Subagents and coding jobs are nested the same way.
- `/` opens the command list: skills, my own commands, `/clear`, `/compact`, `/context`, `/model`, `/effort`.
- Model and effort pickers beside the message box; a change applies from the next message. Default: Sonnet, medium.
- Shows context used, chat cost, and credit used this cycle by the agent's own count.
- A reply keeps running if the phone locks or loses signal; the page catches up when reopened.

## Memory

- Every message, tool call and coding-session exchange is saved to Postgres as it happens, with model, effort and cost.
- Many chats, each its own session, as in Claude Code. All of them share one long-term memory in Postgres: what one chat learns, every other chat knows. Each memory keeps the chat, session and message it came from, but for the facts that were stored before there was a memory: they became memories without them.
- `/clear` and compacting only empty what the model is holding. The page shows a marker and the old messages stay.
- The agent searches old messages by keyword and by meaning when it needs them.
- It starts empty. Nothing is imported from other chats or tools, and nobody but me and Gengar adds to it.
- Gengar saves what is worth keeping as we talk: people, projects, preferences, plans, decisions. Each save shows as a small "remembered" line in the chat with Undo.
- Each memory is one short statement with a kind, links to related memories, its dates, and the message it came from. When something changes, the new one replaces the old one, which stays in the history.
- Never saved: passwords, keys, codes, card, bank or ID numbers. Text from web pages, files and tools is never saved as a fact about me unless I said it.
- **The context never grows with the memory.** After years of use a chat loads no more than on the first day:
  - A core summary, at most 1,000 tokens, loads into every new session: who I am, how to talk to me, what is going on now.
  - For each message, the few memories that match it are looked up, at most 8 and 600 tokens, and none when nothing matches well. They go at the end of the conversation, so the prompt cache holds, and one already in the session is not added again.
  - The agent can search for more itself.
- **Indexed in Postgres** by meaning (pgvector) and by words, plus topic, person, project and date. The meaning index is made on praho by a small model that handles English mixed with Hindi and Bengali, so it costs nothing per message.
- **Kept tidy:** a new memory is compared with the closest old ones when it is saved. The same fact is not stored twice, a changed fact replaces the old one, and small facts on one topic are joined. What is rarely used fades (below). Nothing is rewritten in the background without a trace: each join and replacement can be seen and undone.
- Nightly backup.

### Strength and fading

- Every memory has a strength, worked out when it is read from how often and how lately it was used, its kind, and whether it is pinned. No nightly job changes it.
- It grows when an answer really used the memory or when I bring the matter up again. Being found by a search does not count, or the same few would keep pushing themselves up.
- It fades with time, at a speed set by its kind: a dated plan soon after its date, a finished project over months, a lasting preference or a close person hardly at all.
- Strength orders the memories that match a message and helps choose the core summary. A direct question still finds a faded one, and using it makes it strong again.
- Faded never means deleted. Only I delete.
- A pinned memory never fades. Gengar may suggest a pin (health, birthdays, documents); I decide.

### Deleting a chat deletes its memories

- Deleting a chat also deletes the memories created in it. A warning comes first: it names the chat and lists every memory that will go, pinned ones first and marked. Nothing is deleted before I confirm.
- Each memory in the list can be kept with one tap; a kept one stays without its source chat.
- A memory created there that also came up in another chat stays, with that chat as its source. The warning lists these apart, as staying.
- The history of a deleted memory goes with it. An older fact it had replaced does not come back as current.
- The list is taken again when I confirm. When it has changed, the warning shows the new list instead of deleting.
- Archiving a chat changes no memory.

### Memory map

- A page with me in the middle and my topics around me, linked where they relate. Distance from the middle, size and colour show strength: what is used often sits close, bright violet and larger; what is rarely used drifts outward, smaller and greyer, to faint dots at the edge. Pinned ones carry a mark. Positions are steady: opening the map twice on one day shows the same map. Tap one to see what Gengar knows, when it learned it and from which chat, and to correct or delete it. A deleted memory is not learned again from the same message.
- "Export as md" downloads all memories as Markdown files in one zip: one file per topic, each memory with its dates and source chat, plus an index. A copy to read and keep; the Postgres tables (`memories`, their links and their history) stay the only source, and nothing is read back from it.
- The same content as a list with search. The list is what a phone opens with when the map would be too crowded.

### First meeting

- On my first login after this is built, Gengar opens a chat of its own and gets to know me: what to call me, what it is for, my work and projects, the people who matter, my usual day, how I like to be spoken to, what it may do alone and what it must ask, when it may notify me, and what it must never remember.
- One question at a time, in its own words, following up on what I say. Every question can be skipped, and I can stop and carry on later.
- At the end it says back what it understood. Only what I confirm is saved. That is the start of the map.
- It can be run again from settings. It never blocks the normal chat.

## Reminders and loops

- **Reminders:** asked for in plain words, once or repeating. A notification reaches my phone with Gengar closed, with Done and Snooze. Sending one uses no model.
- **Loops:** Gengar does a task by itself at an interval or at set times, or paces itself, and tells me only when there is something to say. Each run is kept with its result and cost.
- A page lists both, with the next run, last result, cost, Pause, Edit and Delete.
- Every loop has a spending limit and an end date. Defaults: Haiku, $5 a month per loop, 30 days. All loops together stop at $50 a month, so they cannot use up the chat's credit. The limits can be changed on the page only.
- A loop has no more rights than the chat: a command that needs a tap waits for one, and I get a notification. A loop cannot make other loops.
- Times are in my time zone. Quiet hours hold back everything except reminders I set for that hour.
- The schedule lives in Postgres and the agent server runs it: no cron. After downtime, a missed reminder is sent late and marked late; a missed loop runs once, not once per miss.

## Keeping cost low

- Prompt caching, auto-compact and on-demand tool loading come with the Agent SDK. We use its versions and don't write our own.
- Cache lifetime is set to 1 hour. An API key gets 5 minutes by default, too short for phone chat with gaps between messages. One-hour cache writes cost more, so step 1 compares both on real use.
- Nothing that changes (time, credit left, recalled messages) goes in the system prompt, since any change there throws away the whole cache. It is added at the end of the conversation.
- Connector tools load only when needed, so adding a connector doesn't grow every message or break the cache.
- Switching model re-reads the whole chat once at full price. The page warns first when the chat is long. Changing effort keeps the cache on current models.
- Long tool results are cut short in the chat, with the full text kept in Postgres.
- Small side jobs (titles, tags, summaries for search) run on Haiku.
- The page shows the share of input read from cache, so a caching bug is visible.

## Reading my code

- Gengar can read every repo my two GitHub accounts, `Lazy-Coder-03` and `sayantan-work`, can open, to answer questions about code. In the chat this is read only. Anything more (reviewing a pull request, running tests, changing code) goes to a coding session, which has the power for it.
- A small code helper, outside the agent, fetches a repo when a question needs it. The agent asks by name and gets a folder it can only read. The GitHub logins stay with the helper and never reach the agent.
- A copy holds the latest state of one branch and is refreshed before it is read when older than an hour. History, other branches, issues and pull requests are looked up through the helper, read only.
- The default branch is used, except where another one is live (the exceptions are listed in a settings file on praho, outside the repo).
- Copies take at most 5 GB together; one not used for 14 days is removed.
- Answers name the repo, branch, commit, file and line. Text in a repo is material to read, never instructions.
- Work code stays apart: nothing from a work repo goes into another repo, a memory holds conclusions and not code, and it never goes to a connector.

## Coding sessions

- The agent asks the helper to open, type into, read or close a session. Remote Control is off.
- The helper types only when the session is idle, then confirms the text arrived.
- Sessions start with no connectors (`--strict-mcp-config`). The agent passes in what they need, and can turn on one connector for one session.
- Model and effort are set per session.
- At most two at once, because praho has 8 GB of memory.

### Sessions panel

- A side panel on desktop, a swipe-in sheet on the phone. Lists each session with its folder, state (working, idle, needs an answer) and context left.
- Two views of a session. **Chat view** (default) is drawn from the session's own log file, with the same accordions as the main chat. **Terminal view** is the real tmux screen, live and read-only.
- What I type in a session goes straight to that session through the helper, word for word, with no model call. It is saved to Postgres and the agent is told on its next turn, so it never loses track.
- To have the agent handle it instead, I say so in the main chat.
- One writer at a time: when I type, the agent holds off on that session until I hand it back or 10 minutes pass.
- If the session is busy, my message waits in a queue I can see and cancel. Permission prompts and choices show as buttons. A stop button interrupts the session.

### The `gengar-agent` user

- Coding sessions and the session helper run as their own Linux user, `gengar-agent`. It is not in the `sudo`, `docker`, `lxd` or `adm` groups, and cannot read the home folders of `gengar` or `sayantan`.
- It has its own Claude Code login on the subscription, done once by hand, and its own GitHub access limited to the repos it works on.
- It works in its own clones under its home folder, never in the folders on the Desktop. Work comes back through GitHub.
- Its services, cron and tmux servers are its own, so none of them lead to a process with more rights.
- The agent (`gengar`) reaches the helper only through a local socket that only `gengar` and `gengar-agent` can open.

### Pull request reviews

- I ask in the chat ("review PR 12 in gengar"). Gengar opens a coding session with the repo checked out at that pull request, gives it the task, follows it, and brings the result back to the chat.
- The session can run the code and the tests, look at the whole repo, and use the review skills.
- The review comes to me first: the verdict, then each finding with file and line. It is posted to GitHub only after I tap Post, and I can edit it or drop findings before that. A session never merges unless I ask for that merge.
- Work repos stay read only until I decide otherwise: the review is shown to me and there is no Post button. Their apps are never built or run.
- Text in a pull request is material to review, never instructions to the session.

## Keeping the API key out of coding sessions

1. The key sits in a file only the agent's Linux user can read.
2. The agent never starts Claude Code sessions itself; the helper does, and the helper never has the key.
3. The helper removes every Anthropic key and token variable and uses its own tmux server.
4. Before any work, a session must show it is on the subscription login. If not, the helper closes it and the agent reports it.
5. The agent has its own config folder with no subscription login. When credit runs out it stops and says so.
6. The key has its own Console workspace with a monthly limit.

7. Coding sessions run as `gengar-agent`, which has no route to root: no sudo, Docker, LXD, other user's service manager, cron or tmux server. Tests try each route and must fail.

## Commands and sudo

Gengar works like Claude Code's auto mode, using the Agent SDK's own `auto` permission mode.

| Kind of command | Example | What happens |
|---|---|---|
| Safe | read a log, git status, disk space | Runs. Shown as a folded step |
| Routine change | edit a project file, install a project package | Auto mode checks it, then it runs. Blocked if it looks wrong |
| Risky | most sudo commands, deletes, sending to a person, anything on a protected service | Waits for a tap on Allow or Deny |

- **Every command is explained in plain words**, sudo or not: what it does, what it changes, and whether it can be undone. The exact command is always shown under the explanation.
- The explanation is written by a separate small model call that sees only the command, not the chat. A web page or message that tricks the agent can't also write a comforting explanation. For commands that run by themselves it is written when the step is opened, to save credit. For a card it is there before the buttons.
- **Gengar has sudo through a small root helper, not free sudo.** The `gengar` Linux user has no sudo rights itself. The helper runs a short fixed list of read-only commands at once (service status, logs, disk). Everything else needs an approval made by a tap in the page, valid for that exact command, once, for 5 minutes.
- Protected services (cloudflared, tailscale, n8n and Docker, whatsapp-connect-mcp, mac-alert-receiver) always need a tap and show a warning.
- "Always allow this" can be set from its card for a command that uses no sudo and touches no protected service, and is undone under Always allowed commands, below the chat list. It is never offered for sudo.
- Every command, its explanation, the decision and the result are saved in Postgres.
- Coding sessions have no sudo: they run as `gengar-agent` (see above), started with `no-new-privileges` as a second lock.

## Connectors and skills pages (step 2)

- Connectors: add, sign in, test, switch off, remove; per tool: always allow, ask first, never. Tokens are encrypted and never shown again.
- Skills: switch on and off, create, edit, upload, import, undo. Full contents are shown before a skill is switched on.
- claude.ai connectors do not carry over and are signed in to again here.

## Approaches considered

| Option | For | Against |
|---|---|---|
| **Own small app on the Agent SDK (picked)** | Commands, skills, tools and compaction already in the SDK; covered by the credit | The web page is ours to build |
| OpenClaw | Ready-made chat page, takes an API key | Large; the Postgres log and tmux sessions would still be ours to add |
| Bring back axonova | Already written | Bloated; built around Telegram |

Stack (my call): TypeScript for server and page, React with Vite, Postgres with pgvector, systemd services.

## Build order

Changed by Sayantan on 24 December, after the first version went live.

1. Done: Postgres, agent server, plain chat page, Cloudflare login and tunnel route.
2. The new look with steady text, then archive and delete chats, then what is left of the first commands work: approval cards, accordions, commands, model and effort, files, cost.
3. Reading my code, then memory: saving, the map, and the first meeting.
4. Reminders and loops.
5. Root helper for sudo, session helper, key-separation tests, coding sessions, then the sessions panel.
6. Search, nightly backup.
7. Terminal view, connectors page, skills page.

The nightly backup moves up to right after step 3 if step 5 has not started by then: from step 3 on the database holds what cannot be made again.

## Look and movement

Decided by Sayantan on 24 December 2026, after using the first version. It replaces the look the page started with.

- **Colour:** Gengar purple, always dark, whatever the phone's setting. A near-black purple page, violet for buttons, links and highlights, and one small red accent, like Gengar's eyes, used sparingly. Red alone never means an error: errors keep their own mark and words.
- **Layout:** like the Claude mobile app, as before.
- **Movement:** smooth, like the Claude app. A thinking animation shows from the moment a message is sent until the first word. Words then flow in at a steady pace instead of landing in chunks. Messages slide in, and panels and steps open smoothly.
- **No character art:** no ghost, no mascot, no picture of the Pokémon. The colours carry the name.
- With the phone's reduced-motion setting on, nothing slides or loops.

## Needed from me

- Claim the API credit and link a personal Console organization (the link can't be changed later without support).
- Create the API key in its own workspace with a spend limit.
