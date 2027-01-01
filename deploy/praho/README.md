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
| `/usr/local/share/gengar-meaning-model`, the files of the [meaning model](#the-meaning-model), about 58 MB for each revision | yes |
| `/etc/systemd/system/gengar-meaning.socket`, on at boot, with its socket in `/run/gengar-meaning` | yes, with that folder |
| `/etc/systemd/system/gengar-meaning.service`, which the first connection to the socket starts | yes |
| the line `GENGAR_MEANING_SOCKET` in `/etc/gengar/settings.env`, which names the socket to `gengar` | yes |
| `/usr/local/sbin/gengar-backup`, the program of the [backup](#the-nightly-backup) | yes |
| `/etc/systemd/system/gengar-backup@.service` and `gengar-backup.timer`, on at boot | yes |
| `/var/lib/gengar-backups`, the backups | with `--delete-data` |
| Packages `bubblewrap` and `socat`, when `bwrap` or `socat` is missing | no |
| `/etc/apparmor.d/bwrap`, loaded at once, when the kernel restricts user namespaces and there is no such file | no |

With both [login files](#the-code-helper) it also sets up the code helper. `undo.sh --code-helper` undoes these alone, and `undo.sh` undoes them with everything else:

| Change | Undone by either undo |
|---|---|
| Linux user and group `gengar-code`, with no login shell and no sudo, docker, lxd or adm group | yes |
| `gengar` in the group `gengar-code`, so it may ask the code helper and read its copies | yes |
| `/var/lib/gengar-code-copies`, the copies of the repos | yes, with every copy |
| `/var/lib/gengar-code`, the code helper's state folder, which systemd makes | yes |
| `/etc/systemd/system/gengar-code.service`, on at boot, with its socket in `/run/gengar-code` | yes |
| two lines `GENGAR_CODE_` in `/etc/gengar/settings.env`, which turn the agent's code tools on | yes, and `gengar` restarts |
| `/etc/gengar-code/live-branches`, empty, when it is missing | no |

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

## The code helper

The [code helper](../../code-helper/README.md) reads GitHub repos for the agent and holds the logins. Two files turn it on, one for each account, with the token that `gh` holds for it. Put the names of the two accounts into these commands. No token is shown or stands in a command:

```
sudo install -d -m 700 -o root -g root /etc/gengar-code
gh auth token --user <personal account> | sudo install -m 600 -o root -g root /dev/stdin /etc/gengar-code/login-personal
gh auth token --user <work account> | sudo install -m 600 -o root -g root /dev/stdin /etc/gengar-code/login-work
```

These tokens can also write. The code helper only reads with them, and only root and the code helper can read the files. When one gets out, revoke it on GitHub at once. [Login files](../../code-helper/README.md#login-files) has the details, also on tokens that can only read.

The file `live-branches` beside them names the repos whose default branch is not the live one, with the branch, or with `*` when the newest branch is live:

```
example-owner/shop release
example-owner/app *
```

`setup.sh` makes it empty when it is missing and never writes over it. All three files belong to root with mode 600. The scripts check only owner and mode, and never open, change or delete one. Delete them by hand when they are no longer needed, and a token on GitHub too when it was made for the code helper alone.

The code helper reads the files when it starts. After a change in one of them:

```
sudo systemctl restart gengar-code
```

When a login file is missing, or one of the three has another owner or mode, `setup.sh` leaves the code helper out and says why. If it ran before, `setup.sh` stops it, deletes every copy and restarts `gengar` without the code tools. A code helper that does not start ends `setup.sh` with an error, and `gengar` goes on running.

`undo.sh --code-helper` removes the code helper alone. No copy is left after it, and `gengar` restarts without the code tools. The login files and `live-branches` stay, so the next `setup.sh` sets the code helper up again. An older `setup.sh` knows nothing of the code helper and would leave it and its copies in place: before you install a commit without the code helper, run `undo.sh --code-helper` from the newer one.

The path of the copies, `GENGAR_CODE_COPIES_DIRECTORY` in the unit and in the settings, must have no link in any part, or the server refuses every read. So `/var/lib` must not be a link.

A chat that began before the code helper was set up can use the code tools at once, but its session keeps the instructions it began with. Clear it to give the agent the ones on reading code. Commands wait there after code was read in either case.

## The meaning model

The [meaning model](../../meaning/README.md) is a process of its own that helps the server find memories that share no word with a message. `gengar` alone can connect to its socket. The first connection starts it, and after 600 seconds without a request it ends and gives its memory back. It runs without a network and can open no socket of its own, not even to another service of the machine. It runs as a user that systemd makes for each run, and with at most 1 GB of memory.

`setup.sh` downloads the files of the model from huggingface.co as the owner of the checkout, at the first run and at each new revision in `meaning-model-files.txt`. Root checks the hash of every file before it installs them. During that the machine needs about 120 MB of free disk. When the download fails or a hash is wrong, `setup.sh` stops before it changes the release, the settings, the unit of `gengar` or the units of the model, so `gengar` runs on as before: without the model, or with the older revision.

Once the units use the new files, `setup.sh` deletes the folders of other revisions, and those that a killed run left unfinished, when they have not changed for a day. A younger one could belong to another run of `setup.sh`, so a later run deletes it. Going back to a commit with an older revision of the model therefore downloads its files again, and `setup.sh` stops when that fails.

The database needs the extension `vector` 0.6.0 or newer in the schema `public`. `setup.sh` adds it to the database it creates. In one that is there already it only checks: when it does not fit, it stops before the release, names the package `postgresql-16-pgvector` and prints the command for you to run.

To turn the model off alone:

```
sudo systemctl disable --now gengar-meaning.socket gengar-meaning.service
```

`gengar` goes on and finds memories by shared words. The next `setup.sh` turns the model on again. An older `setup.sh` knows nothing of the model and would leave its units on: turn it off before you install a commit without these units.

After five failed starts within five minutes systemd closes the socket, and `gengar` goes on without the model. One request to a process that cannot start is enough, because the connection that waits starts it again at once. `journalctl -u gengar-meaning` says why. The next boot or the next `setup.sh` opens the socket again, or these two commands:

```
sudo systemctl reset-failed gengar-meaning.service gengar-meaning.socket
sudo systemctl start gengar-meaning.socket
```

## The nightly backup

Every night at 02:40, or at the next boot when the machine was off, the database `gengar` is saved in a file in `/var/lib/gengar-backups`: the chats with their files, the memories and the settings made on the page. The newest 14 are kept. `setup.sh` makes one more before it switches the release, and the newest 3 of those are kept. When that backup fails, `setup.sh` stops and switches nothing.

- Each file is read back in full before it counts, and one without the chats does not count when the one before has them. A backup that fails deletes no older one.
- A failed backup is in the journal. When the last good one of the night is older than 48 hours, the page says so in the chat list, and `setup.sh` warns.
- It needs as much free disk as the database takes, and 1 GB more. With less it makes none, deletes none and says so. Then it stays so until there is room, and `setup.sh` stops too. If the backups take the room, `sudo ls -l /var/lib/gengar-backups` shows them: delete the oldest with `sudo rm`, and keep the newest of the night.
- The files belong to root. Neither the server nor a command of the agent can list, read or delete one.
- **They are on the same disk as the database**, so they do not help when the disk or the machine is lost.
- **A deleted chat or memory is still in the backups made before**, for up to 14 nights, and in those of the setup until 3 newer ones are there.
- They hold neither the API key and the logins, nor the agent's folder `/var/lib/gengar`, with its sessions and what its commands wrote.

```
systemctl list-timers gengar-backup.timer
journalctl -u 'gengar-backup@*'
sudo systemctl start gengar-backup@nightly.service
```

The first says when the next one is due, the second how the last ones ended, and the third makes one now. `/var/lib/gengar-backups/last-good` holds the time of the last good one of the night, and `gengar` can read it. Until there is one it holds the time of the first one that the setup made.

A backup made while the clock was ahead stops the later ones, and the journal names its file. When the clock is right again, move that file out of the folder.

### Putting one back

`restore.sh` without a name lists the backups. With a name it puts that one back, after you typed `restore`:

```
sudo deploy/praho/restore.sh
sudo deploy/praho/restore.sh nightly-20260110T024000Z.dump
```

It fills a second database first. Only when that worked does it stop `gengar`, swap the names of the two in one step and start `gengar` again. When anything fails, the database in use is as it was. The one of before stays as `gengar_before_<time>` and takes no connection, so that nothing can change it. The last line says how to delete it. To take it back instead:

```
sudo systemctl stop gengar
sudo -u postgres psql --single-transaction --set ON_ERROR_STOP=1 \
  --command 'alter database gengar rename to gengar_before_20260111090000' \
  --command 'alter database gengar_before_20260110090000 rename to gengar' \
  --command 'alter database gengar owner to gengar' \
  --command 'alter database gengar allow_connections true'
sudo systemctl start gengar
```

When one of the names is wrong, nothing changes. Give the restored one a name of this form, so that `undo.sh --delete-data` finds it. Look at the page, and once you no longer need the restored one, delete it:

```
sudo -u postgres dropdb gengar_before_20260111090000
```

- The server brings the tables of an older backup up to date when it starts.
- To go back to an older release, restore the backup that the setup made before it switched, with `--leave-stopped`, then run the `setup.sh` of the older commit, which starts the service. Without that option the newer release would start at once and change the restored tables, and the older one cannot run on those. A restart of the machine in between starts the newer one too: then restore again.
- Reminders go back to how they were at the backup. What was due by then or came due since, and is unsent in the backup, is sent again after the start, marked late, also when it was sent or done in the meantime. A repeating one is sent for its last time only.
- A device that was turned off after the backup is on again, and words that were hidden after it are shown again, both from the first moment. When that must not happen, as with a lost phone, restore with `--leave-stopped`, hide the words and turn every device off, and only then start the service, as the commands below do.

  For a lost phone, end its login first. A device that the backup does not know turns itself on again at its next visit, as long as its login holds, also when it was turned off from another device and has not been opened since. That is one that was turned on after the backup, and every one when the backup is from before there were devices. Open this address in a browser where you are logged in to Gengar, with the name of your Gengar in it:

  ```
  https://gengar.example.com/cdn-cgi/access/logout
  ```

  It revokes your session across all applications behind Cloudflare Access, on every device, and tokens that were issued before stop being accepted in 20 to 30 seconds ([Session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)). A user whose identity is still active can start a new session, so make sure that the phone cannot sign in to the account that you log in with.

  Without such a browser, end the sessions in the Cloudflare dashboard: **Zero Trust** > **Team & Resources** > **Users**, select the user, then **Action** > **Revoke** ([the same page](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/#per-user)).

  Then restore, hide the words, turn every device off and start the service:

  ```
  sudo deploy/praho/restore.sh nightly-20260110T024000Z.dump --leave-stopped
  sudo -u gengar psql --no-psqlrc --dbname gengar --single-transaction --set ON_ERROR_STOP=1 \
    --command 'update push_settings set hide_words = true' \
    --command 'update push_devices set stopped_at = now() where stopped_at is null' \
    && sudo systemctl start gengar
  ```

  After the first command the script speaks of the `setup.sh` of an older commit, which does not apply here, and the machine must not restart before the second command is done, since a restart starts the service.

  A push service can still give a phone what it took before, once the phone has power or a connection again: for up to 28 days for a reminder that does not repeat.

  Then turn on each device that you want again, as a new one, and show the words again if you like. A backup from before there were devices has neither table, so it needs none of these commands.
- The agent's sessions are not in the backup. A chat that was deleted after the backup comes back without its session, so its next reply fails: clear the chat, and it goes on with a new one.

## Before the first run

The dry run must list the user, the role and the database as new. The script stops when it finds another user or database with the name `gengar`.

## Updating

Pull, then run the same command again. A second run on the same commit changes nothing. The release before the current one is kept, older ones are deleted.

A release takes about 520 MB, most of it the Agent SDK's program. Only what this machine runs is installed: of the meaning model's library, the native code for its system, and not the part for browsers. While a release is built, it needs about 1.2 GB of free disk in `/tmp`.

## Checks

`bash deploy/praho/test-here.sh` runs on any machine without root, and in the CI job `praho-scripts`. It checks the units of the code helper, of the meaning model and of the backup, runs the program of the backup with stand-ins for the database and the disk, and plays the steps of both scripts for all three with stand-ins for the system's commands, in a temp folder: which changes they make and in what order, a run that stops after any change, a code helper or a socket that fails, a database without the right `vector`, and files of the model that are missing, wrong or not to be had. It has no real user, service, login file, database or download.

`test-on-ci.sh` runs both scripts for real and refuses to run anywhere but on GitHub's machines, in the CI job `praho-setup`. Only there is it checked that:

- the service, its database, the sandbox of the agent's commands and both undos work;
- the code helper starts, answers and fetches a repo inside its unit, with invented logins and a stand-in for GitHub;
- `gengar` can read a copy and not change it, and can read no login;
- another user is refused at the socket, and a command of the agent reads no copy and reaches no socket;
- no copy is left when a login file is gone, nor after the undo of the code helper alone;
- `setup.sh` downloads the four files of the meaning model from huggingface.co, and each has its hash;
- the real model starts inside its unit at the first request of `gengar` and answers with 384 numbers, within its limits on memory and tasks, also for the longest request;
- another user is refused at its socket, and a command of the agent gets no answer from it;
- a program in the same unit reaches no name service, makes no pair of sockets and may use neither `io_uring`, nor the kernel's keyring, nor a system call outside the unit's list;
- the model ends when nobody asks, the next request starts it again, and a second setup leaves a running one alone;
- the running service has the setting of the socket, the tables of the memory are there under the `vector` 0.6.0 of Ubuntu's package, and a search by the model's numbers uses their index;
- `undo.sh` leaves no process, unit, socket, file or setting of the model;
- a backup is made inside its unit, and `gengar` can neither list, read nor delete it;
- one that fails leaves the older ones and says that it failed;
- `restore.sh` gives back every row of every table and the same tables and indexes, keeps the database of before, and changes nothing with a file that is no backup.

The job prints how long the first answer took, the peaks of memory and tasks, the version of `vector`, and whether the processor has memory protection keys (`pku`). With them Node may make a system call that the unit refuses, so only a run on such a processor shows that the model answers there too.

The job downloads the files of the model in every run and keeps no copy between runs, because the download is a part of what it checks.

No check uses a real login or asks the real GitHub. The job fetches from a folder, and git gets no login for that. So it does not cover how git gets the login for a fetch over https, nor that this login shows in no list of processes and no log.
