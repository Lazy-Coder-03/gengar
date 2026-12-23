# Installing on praho

`setup.sh` installs the web app and agent server as a systemd service, or updates it to this checkout's commit. Run it with `--dry-run` first: it lists every change and makes none.

```
sudo deploy/praho/setup.sh --dry-run \
  --public-url https://gengar.example.com \
  --access-team-url https://example.cloudflareaccess.com \
  --access-audience <the Access application's audience tag> \
  --allowed-email owner@example.com
```

Then the same command without `--dry-run`.

## What it changes

| Change | Undone by `undo.sh` |
|---|---|
| Linux user `gengar`, with no login shell and no sudo, docker, lxd or adm group | with `--delete-data` |
| `/var/lib/gengar`, the agent's own folder | with `--delete-data` |
| Postgres role `gengar`, and database `gengar` with the vector extension | with `--delete-data` |
| `/etc/gengar/settings.env` | yes |
| `/opt/gengar`, the installed releases | yes |
| `/etc/systemd/system/gengar.service`, on at boot | yes |

It changes no other service, database or user.

## The API key

Save it by hand in `/etc/gengar/api-key`, owned by root with mode 600. systemd hands it to the service. The script checks only the file's owner and mode, and starts the service once both are right. Neither script reads, changes or deletes it.

## Before the first run

The dry run must list the user, the role and the database as new. The script stops when it finds another user or database with the name `gengar`.

## Updating

Pull, then run the same command again. A second run on the same commit changes nothing. The release before the current one is kept, older ones are deleted.
