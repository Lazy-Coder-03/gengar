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
| `/var/lib/gengar/claude`, the agent's config folder, with its sessions | with `--delete-data` |
| `/var/lib/gengar/work`, the work folder, where the agent's commands run and write | with `--delete-data` |
| Postgres role `gengar`, and database `gengar` with the vector extension | with `--delete-data` |
| `/etc/gengar/settings.env` | yes |
| `/opt/gengar`, the installed releases | yes |
| `/etc/systemd/system/gengar.service`, on at boot | yes |
| Packages `bubblewrap` and `socat`, when `bwrap` or `socat` is missing | no |
| `/etc/apparmor.d/bwrap`, loaded at once, when the kernel restricts user namespaces and there is no such file | no |

It changes no other service, database or user.

## The AppArmor profile for bwrap

The agent's commands run in a sandbox that `bwrap` makes, and `bwrap` needs a user namespace for it. Ubuntu's kernel setting `kernel.apparmor_restrict_unprivileged_userns` prevents that, and the profile lifts it for `bwrap` alone. The cost: any local user can then make a user namespace through `bwrap`. A profile that is there already is left as it is.

`undo.sh` leaves the profile and the two packages in place and says so, because another program may rely on them by then. Only when nothing else on the machine uses `bwrap`, unload and delete it by hand:

```
sudo apparmor_parser --remove /etc/apparmor.d/bwrap
sudo rm /etc/apparmor.d/bwrap
```

## The API key

Save it by hand in `/etc/gengar/api-key`, owned by root with mode 600. systemd hands it to the service. The script checks only the file's owner and mode, and starts the service once both are right. Neither script reads, changes or deletes it.

## Before the first run

The dry run must list the user, the role and the database as new. The script stops when it finds another user or database with the name `gengar`.

## Updating

Pull, then run the same command again. A second run on the same commit changes nothing. The release before the current one is kept, older ones are deleted.
