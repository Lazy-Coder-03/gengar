# Gengar

A private personal agent for one user: a web chat with saved memory, tools, and coding sessions it runs in tmux.

The approved design is in [docs/design.md](docs/design.md).

## Working on it

Needs Node 24 or newer. CI and the services on praho use 26.

```
npm ci
npm run check    # lint, types, tests, page build
npm run format   # fix formatting
npm run db:start # the development Postgres, in Docker on 127.0.0.1:55432
npm run db:stop  # stops it and keeps its data
GENGAR_DEV_NO_LOGIN=1 npm start    # the server, on 127.0.0.1:4310
```

The server and the database tests each read a database URL. For the development database:

```
export GENGAR_DATABASE_URL=postgres://gengar@127.0.0.1:55432/gengar
export TEST_DATABASE_URL=postgres://gengar@127.0.0.1:55432/gengar_test
```

`npm start` stops with an error when `GENGAR_DATABASE_URL` is missing. Without `TEST_DATABASE_URL`, `npm test` skips the database tests; on CI they fail instead.

## Login

Cloudflare Access is the login. The server checks its token on every request and does not start without these settings:

| Setting | Example |
|---|---|
| `GENGAR_PUBLIC_URL` | `https://gengar.example.com` |
| `GENGAR_ACCESS_TEAM_URL` | `https://example.cloudflareaccess.com` |
| `GENGAR_ACCESS_AUDIENCE` | the Access application's audience tag |
| `GENGAR_ALLOWED_EMAIL` | `owner@example.com` |

`GENGAR_DEV_NO_LOGIN=1` turns the login off for development. It answers local requests only, and is refused in production or beside any setting above.

## Agent

Outside development mode the server needs one more setting and one file:

- `GENGAR_CONFIG_DIRECTORY` — the absolute path of the folder where the agent keeps its settings and sessions. The server does not start without it.
- `api-key` — a file with the Anthropic API key, in the folder systemd names in `CREDENTIALS_DIRECTORY`. The server reads it once, when it starts.

The server starts without a key, but then refuses every message with the reason. It also refuses messages while the config folder holds a subscription login (`.credentials.json`). It does not start while `DEBUG`, `DEBUG_SDK` or `DEBUG_CLAUDE_AGENT_SDK` is set, because the Agent SDK would write a debug log.

In development mode every reply is a fixed sentence, and neither the key nor the Agent SDK is used.

## Routes

Bodies are JSON. A refusal is `{ "error": "<a sentence>" }`. A request that changes something needs the page's own `Origin` header.

| Route | Answer |
|---|---|
| `POST /api/chats` | 201 `{ id }` |
| `GET /api/chats` | 200 `{ chats }`, newest first, each `{ id, firstWords, createdAt }` |
| `GET /api/chats/:id` | 200 `{ messages }`, oldest first |
| `POST /api/chats/:id/messages` | takes `{ text }` of 1 to 100,000 characters with no NUL character; 202 `{ replyId }` |
| `GET /api/replies/:id/events` | 200 and the reply's events as a stream |
| `POST /api/replies/:id/stop` | 204 once the reply has stopped and is saved |

An unknown chat or reply gives 404. Sending gives 409 while the chat has a reply running, and 503 when the agent cannot reply. Stopping gives 409 when the reply is not running.

### Events

The stream is server-sent events. Each stored event has a number, counted from 1 for each reply:

```
id: 1
event: text
data: {"text":"This is "}

id: 2
event: finished
data: {"status":"done"}
```

- `text` holds the next piece of the reply.
- `finished` is the last event, and the stream ends after it. Its `status` is `done`, `stopped`, `failed` or `interrupted` (cut off by a restart). A failed reply also has an `error` sentence.
- A `finished` event with no `id` means the reply's end could not be saved.
- Lines that start with `:` are comments. One opens the stream, and one follows every 15 seconds while nothing else is sent.

A page that reconnects gives the last number it has, in the `Last-Event-ID` header or as `?after=<number>`, and gets the events after it. A stream also ends when the login that opened it expires. A reply runs to its end whether or not a page is connected.
