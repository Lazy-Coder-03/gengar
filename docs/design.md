# Gengar: personal agent design

Status: approved 23 Dec 2026. Build starts Sun 27 Dec. Nothing is built yet. Private use only; rename it before anything goes public.

## What it is

One private agent that knows all my past chats, holds all my tools, and runs coding sessions for me. I use it from a web app, mostly on my phone. It stays outside my claude.ai account, so sharing that account never exposes it.

Success: from my phone, I can ask about anything I discussed before, have it act through my tools, and have it run a coding job from start to finish.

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
- `/clear` and compacting only empty what the model is holding. The page shows a marker and the old messages stay.
- The agent searches old messages by keyword and by meaning when it needs them.
- A short list of lasting facts and decisions loads into every new session.
- First import: Claude Code history on praho and the axonova database dump. Secrets are stripped on import.
- Nightly backup.

## Keeping cost low

- Prompt caching, auto-compact and on-demand tool loading come with the Agent SDK. We use its versions and don't write our own.
- Cache lifetime is set to 1 hour. An API key gets 5 minutes by default, too short for phone chat with gaps between messages. One-hour cache writes cost more, so step 1 compares both on real use.
- Nothing that changes (time, credit left, recalled messages) goes in the system prompt, since any change there throws away the whole cache. It is added at the end of the conversation.
- Connector tools load only when needed, so adding a connector doesn't grow every message or break the cache.
- Switching model re-reads the whole chat once at full price. The page warns first when the chat is long. Changing effort keeps the cache on current models.
- Long tool results are cut short in the chat, with the full text kept in Postgres.
- Small side jobs (titles, tags, summaries for search) run on Haiku.
- The page shows the share of input read from cache, so a caching bug is visible.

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
- "Always allow this" can be set for a non-sudo command from its card, and undone in settings. It is never offered for sudo.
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

1. Sun 27 Dec: Postgres, agent server, plain chat page, Cloudflare login and tunnel route. The login comes first because I'll be away from praho's network. It changes cloudflared, so it needs a yes first.
2. Mon 28: auto mode with command explanations and approval cards, accordions, commands, model and effort, clear, compact, 1-hour cache.
3. Tue 29: root helper for sudo, session helper, key-separation tests, coding sessions.
4. Wed 30: sessions panel with chat view, typing into sessions.
5. Thu 31: history import, search, nightly backup.
6. After: terminal view, connectors page, skills page.

Steps 1 to 5 are the first release.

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
