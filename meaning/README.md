# Meaning model

A process of its own that turns texts into numbers. Texts with a similar meaning get similar numbers,
also across languages. The server uses them to find memories that share no word with a message.

The model is the quantised `cidcodes/indic-e5-small`, run by `@huggingface/transformers` on two
threads of the processor. The process never opens a network connection: it reads the files of the model
from a folder and fails when one is missing.

## Life

1. **Start.** It reads its settings, loads the model and listens. When a setting is wrong or the model
   cannot be loaded, it prints one sentence and ends with status 1.
2. **Serving.** It answers requests on a Unix socket.
3. **End.** After 600 seconds without a request it ends with status 0. It does not end while a request
   runs, and each request, also a refused one, starts the count again. `SIGTERM` and `SIGINT` end it at
   once, also with status 0.

When systemd holds the socket, the next connection starts the process again. That client waits until
the model is loaded.

Measured with the real model on x64 and Node 24: 0.8 seconds from start to first answer, on a machine with
little else to do. Beside other work it can take 2 seconds. The memory it takes was 271 to 276 MiB at the first
answer, up to 293 MiB after a text of 2,000 characters, and up to 375 MiB with batches of 32 such texts, a line
over the limit and 20 clients that left. A limit on its memory has to leave room above that. Such a long text
takes about 1 second.

## Protocol

One JSON object a line, in both directions, as UTF-8. A client keeps its side of the connection open until
its answer has come. When it closes or ends it earlier, the process stops before the next text and sends
no answer. It sends the next request only after the answer to the last one: with a second one already sent,
the process does not notice that the client has left, and finishes the first.

```
{"id": 1, "as": "query", "texts": ["Where is my bicycle?"]}
{"id": 1, "vectors": [[0.0123, -0.0456, ...]]}
```

- `id`: a number, or a text of at most 100 characters. The answer repeats it.
- `as`: `query` for what is looked up, `passage` for what is stored. The process puts `query: ` or
  `passage: ` in front of each text, as the model expects.
- `texts`: at most 32 texts of at most 2,000 characters. The model reads the first 512 tokens of a text.
- `vectors`: for each text, in the same order, 384 numbers that form a vector of length 1.

A request that cannot be answered gets `{"id": 1, "error": "..."}`, with `null` as its `id` when the line
has none that can be repeated. The connection and the process go on.

The requests of one connection are answered in turn. Those of different connections take turns text by
text, so a short question waits for a text or two of a long request and not for all of them.

| Limit | What happens beyond it |
|---|---|
| 1,000,000 bytes a line | an `error`, and the line is dropped |
| 16 connections at once | one more is closed without an answer |
| 30 seconds from the connection, or from the last answer, to the end of the next line | the connection is closed |
| 10 seconds to take an answer | the connection is closed |

## Settings

| Variable | Meaning |
|---|---|
| `GENGAR_MEANING_MODEL_DIRECTORY` | The absolute path of the folder with the files of the model. Required |
| `GENGAR_MEANING_SOCKET` | The absolute path of the socket to listen on, at most 100 bytes. Only the user that runs the process can connect. Not used when systemd hands a socket over |
| `GENGAR_MEANING_IDLE_SECONDS` | Seconds without a request after which the process ends, from 1 to 86,400. 600 when not set |
| `LISTEN_FDS`, `LISTEN_PID` | Set by systemd when it hands its socket over. Exactly one socket is taken |

systemd has to start `node src/main.ts` itself, since `LISTEN_PID` names the process it started. A process
that was killed leaves its socket file behind, and the next start at that path fails until the file is
removed.

## Files of the model

`deploy/praho/meaning-model-files.txt` names the revision and the SHA-256 hash of each file. This
downloads them into a new or empty folder outside the repo, about 58 MB, and checks every hash:

```
scripts/fetch-meaning-model.sh ~/meaning-model
```

It prints the line that sets `GENGAR_MEANING_MODEL_DIRECTORY`. When a download fails or a hash is wrong,
it names the file and leaves the folder empty. It refuses a folder that belongs to another user.

## Tests

`npx vitest run --project meaning` uses a stand-in for the model. The test `real model` runs only when
`GENGAR_MEANING_MODEL_DIRECTORY` is set, and prints the time to the first answer and the memory.
