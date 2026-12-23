# Gengar

A private personal agent for one user: a web chat with saved memory, tools, and coding sessions it runs in tmux.

The approved design is in [docs/design.md](docs/design.md).

## Working on it

Needs Node 24.

```
npm ci
npm run check    # lint, types, tests, page build
npm run format   # fix formatting
npm start        # the server, on 127.0.0.1:4310
```
