#!/usr/bin/env bash
# Runs setup.sh and undo.sh for real. It creates a user, a database and a service, so it
# runs only on a throwaway GitHub Actions machine.
set -euo pipefail

if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ]]; then
  echo "This runs on GitHub Actions only." >&2
  exit 1
fi

directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
output=$(mktemp)
dummy_key=not-a-real-key-only-for-this-test
options=(
  --public-url https://gengar.example.com
  --access-team-url https://example.cloudflareaccess.com
  --access-audience audience-1
  --allowed-email owner@example.com
)

check() {
  local description=$1
  shift
  if "$@"; then
    echo "ok: $description"
  else
    echo "FAILED: $description" >&2
    exit 1
  fi
}
refuses() { ! "$@" >/dev/null 2>&1; }
says() { grep --quiet --fixed-strings -- "$1" "$output"; }
setup() { sudo "$directory/setup.sh" "${options[@]}" "$@" 2>&1 | tee "$output"; }
undo() { sudo "$directory/undo.sh" "$@" 2>&1 | tee "$output"; }
query() { sudo -u gengar psql -At -d gengar -c "$1"; }
status() { curl --silent --output /dev/null --write-out '%{http_code}' http://127.0.0.1:4310/healthz; }
databases() { sudo -u postgres psql -At -c 'select datname from pg_database order by 1'; }

nothing_installed() {
  refuses id gengar && [[ ! -e /etc/gengar && ! -e /opt/gengar && ! -e /var/lib/gengar ]] &&
    [[ ! -e /etc/systemd/system/gengar.service ]] && ! databases | grep --quiet gengar
}

echo "== dry run"
setup --dry-run
check "a dry run changes nothing" nothing_installed
check "a dry run says so" says "Nothing was changed."
check "a dry run lists the service" says "would: write the service file"

echo "== a database of the same name, made by hand"
sudo -u postgres createdb gengar
check "setup stops" refuses setup
check "it says why" says "which this script did not make"
check "undo does not delete it" refuses undo --delete-data
check "it is still there" sudo -u postgres psql -d gengar -c 'select 1' -o /dev/null
sudo -u postgres dropdb gengar

echo "== first run, no key yet"
setup
check "it says the key file is missing" says "/etc/gengar/api-key does not exist"
check "the service is not started" refuses systemctl is-active gengar

echo "== a key file others can read"
echo "$dummy_key" | sudo tee /etc/gengar/api-key >/dev/null
sudo chmod 644 /etc/gengar/api-key
setup
check "it says the mode is wrong" says "must belong to root with mode 600"
check "it leaves the file as it is" [ "$(stat -c %a /etc/gengar/api-key)" = 644 ]
check "the service is still not started" refuses systemctl is-active gengar

echo "== with the key"
sudo chmod 600 /etc/gengar/api-key
setup
check "the service runs" systemctl is-active --quiet gengar
check "a request with no login is refused" [ "$(status)" = 401 ]
check "the server made its tables" [ "$(query 'select count(*) from messages')" = 0 ]
check "no output shows the key" refuses says "$dummy_key"

pid=$(systemctl show gengar --property MainPID --value)
check "the service runs as gengar" [ "$(stat -c %U "/proc/$pid")" = gengar ]
check "the key is not in its environment" refuses sudo grep --quiet --text "$dummy_key" "/proc/$pid/environ"
check "the key is not on its command line" refuses sudo grep --quiet --text "$dummy_key" "/proc/$pid/cmdline"
check "the service received the key" sudo grep --quiet "$dummy_key" /run/credentials/gengar.service/api-key
check "another user cannot read the received key" refuses cat /run/credentials/gengar.service/api-key
check "gengar cannot read the saved key file" refuses sudo -u gengar cat /etc/gengar/api-key
check "gengar has no sudo rights" refuses sudo -u gengar sudo --non-interactive true
check "gengar cannot change its own code" refuses sudo -u gengar touch /opt/gengar/current/server/src/main.ts
check "the memory limit is on" [ "$(systemctl show gengar --property MemoryMax --value)" = 1610612736 ]
check "other roles cannot connect to the database" [ "$(sudo -u postgres psql -At -c "select has_database_privilege('public', 'gengar', 'connect')")" = f ]
check "gengar owns its database" [ "$(query "select pg_get_userbyid(datdba) from pg_database where datname = 'gengar'")" = gengar ]
check "the vector extension is there" [ "$(query "select count(*) from pg_extension where extname = 'vector'")" = 1 ]
check "there is no temporary folder left" [ -z "$(sudo find /opt/gengar/releases /etc/gengar -maxdepth 1 -name '.[us]*')" ]

echo "== second run"
setup
check "a second run changes nothing" says "Nothing to change."
check "it did not restart the service" [ "$(systemctl show gengar --property MainPID --value)" = "$pid" ]

echo "== a run that stops before the restart"
sudo chmod 644 /etc/gengar/api-key
options[7]=someone@example.com
setup
check "the service still runs as before" [ "$(systemctl show gengar --property MainPID --value)" = "$pid" ]
sudo chmod 600 /etc/gengar/api-key
setup
check "the next run restarts it" [ "$(systemctl show gengar --property MainPID --value)" != "$pid" ]
pid=$(systemctl show gengar --property MainPID --value)
check "with the new setting" sudo grep --quiet --text someone@example.com "/proc/$pid/environ"

echo "== a link planted by the service user"
sudo mkdir --mode 755 /srv/protected
sudo -u gengar rmdir /var/lib/gengar/claude
sudo -u gengar ln -s /srv/protected /var/lib/gengar/claude
setup
check "root does not follow it" [ "$(stat -c %U:%a /srv/protected)" = root:755 ]
sudo -u gengar rm /var/lib/gengar/claude

echo "== it comes back after a crash"
sudo kill -KILL "$pid"
for _ in {1..30}; do
  [[ $(status) != 401 ]] || break
  sleep 1
done
check "the service answers again" [ "$(status)" = 401 ]
check "as a new process" [ "$(systemctl show gengar --property MainPID --value)" != "$pid" ]

echo "== undo, keeping the data"
query 'insert into chats default values' >/dev/null
undo --dry-run
check "a dry run leaves the service running" systemctl is-active --quiet gengar
undo
check "the service is gone" refuses systemctl cat gengar
check "the releases are gone" [ ! -e /opt/gengar ]
check "the chats are still there" [ "$(query 'select count(*) from chats')" = 1 ]
check "the key file is still there" sudo test -f /etc/gengar/api-key

echo "== undo with the data"
check "a wrong answer deletes nothing" refuses undo --delete-data < <(echo yes)
check "the chats are still there" [ "$(query 'select count(*) from chats')" = 1 ]
undo --delete-data < <(echo 'delete all chats')
check "the user is gone" refuses id gengar
check "the database is gone" refuses sudo -u postgres psql -d gengar -c 'select 1'
check "it says the key file is kept" says "Kept: the API key"
sudo rm /etc/gengar/api-key
undo --delete-data < <(echo 'delete all chats')
check "nothing is left" nothing_installed
