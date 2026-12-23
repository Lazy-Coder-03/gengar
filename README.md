# Gengar

A private personal agent for one user: a web chat with saved memory, tools, and coding sessions it runs in tmux.

The approved design is in [docs/design.md](docs/design.md).

## Working on it

Needs Node 24 or newer. CI and the services on praho use 26.

```
npm ci
npm run check    # lint, types, tests, page build
npm run format   # fix formatting
GENGAR_DEV_NO_LOGIN=1 npm start    # the server, on 127.0.0.1:4310
```

## Login

Cloudflare Access is the login. The server checks its token on every request and does not start without these settings:

| Setting | Example |
|---|---|
| `GENGAR_PUBLIC_URL` | `https://gengar.example.com` |
| `GENGAR_ACCESS_TEAM_URL` | `https://example.cloudflareaccess.com` |
| `GENGAR_ACCESS_AUDIENCE` | the Access application's audience tag |
| `GENGAR_ALLOWED_EMAIL` | `owner@example.com` |

`GENGAR_DEV_NO_LOGIN=1` turns the login off for development. It answers local requests only, and is refused in production or beside any setting above.
