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
npm start        # the server, on 127.0.0.1:4310
```

The server and the database tests each read a database URL. For the development database:

```
export GENGAR_DATABASE_URL=postgres://gengar@127.0.0.1:55432/gengar
export TEST_DATABASE_URL=postgres://gengar@127.0.0.1:55432/gengar_test
```

`npm start` stops with an error when `GENGAR_DATABASE_URL` is missing. Without `TEST_DATABASE_URL`, `npm test` skips the database tests; on CI they fail instead.
