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
owner_and_mode() { sudo stat --format %U:%a "$1"; }
exists() { sudo test -e "$1"; }
databases() { sudo -u postgres psql -At -c 'select datname from pg_database order by 1'; }

wait_for_service() {
  for _ in {1..30}; do
    [[ $(status) != 401 ]] || break
    sleep 1
  done
}

# What the server logs when it starts with no work folder.
commands_off='so the agent has no commands'
# Only what the service logged since its last start.
read_service_log() {
  local start_id
  start_id=$(systemctl show gengar --property InvocationID --value)
  sudo journalctl --sync
  sudo journalctl "_SYSTEMD_INVOCATION_ID=$start_id" --output cat | cat >"$output"
}

nothing_installed() {
  refuses id gengar && [[ ! -e /etc/gengar && ! -e /opt/gengar && ! -e /var/lib/gengar ]] &&
    [[ ! -e /etc/systemd/system/gengar.service ]] && ! databases | grep --quiet gengar
}

# As on praho: a program needs an AppArmor profile to make a user namespace.
restrict_namespaces() {
  sudo sysctl --quiet --write "kernel.apparmor_restrict_unprivileged_userns=$1"
}
sudo apt-get purge --quiet=2 bubblewrap socat

echo "== dry run"
restrict_namespaces 0
setup --dry-run
check "it adds no AppArmor profile where the kernel needs none" refuses says "/etc/apparmor.d/bwrap"
restrict_namespaces 1
setup --dry-run
check "it lists the packages for the sandbox" says "would: install the packages bubblewrap and socat"
check "it lists the AppArmor profile" says "would: write the AppArmor profile /etc/apparmor.d/bwrap"
check "it installs no package" refuses command -v bwrap
check "it writes no profile" [ ! -e /etc/apparmor.d/bwrap ]
check "it lists the work folder" says "would: make the folder /var/lib/gengar/work"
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
check "socat is installed" command -v socat
check "bwrap can start a sandbox" bwrap --ro-bind / / --unshare-user --unshare-pid --proc /proc true
check "the AppArmor profile belongs to root" [ "$(owner_and_mode /etc/apparmor.d/bwrap)" = root:644 ]
check "the work folder belongs to gengar alone" [ "$(owner_and_mode /var/lib/gengar/work)" = gengar:700 ]
for package in bubblewrap socat; do
  sudo apt-get purge --quiet=2 "$package"
  setup
  check "it installs $package when only that is missing" says "1 changes made."
done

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
check "the service has the core limit at which the kernel starts no crash program" grep --quiet --extended-regexp "^Max core file size +1 +1 " "/proc/$pid/limits"
check "the service has the limit on the size of a file" grep --quiet --extended-regexp "^Max file size +1073741824 +1073741824 " "/proc/$pid/limits"
check "gengar has no sudo rights" refuses sudo -u gengar sudo --non-interactive true
check "gengar cannot change its own code" refuses sudo -u gengar touch /opt/gengar/current/server/src/main.ts
check "a command that runs out of memory does not stop the service" [ "$(systemctl show gengar --property OOMPolicy --value)" = continue ]
check "the memory limit is on" [ "$(systemctl show gengar --property MemoryMax --value)" = 1610612736 ]
check "other roles cannot connect to the database" [ "$(sudo -u postgres psql -At -c "select has_database_privilege('public', 'gengar', 'connect')")" = f ]
check "gengar owns its database" [ "$(query "select pg_get_userbyid(datdba) from pg_database where datname = 'gengar'")" = gengar ]
check "the vector extension is there" [ "$(query "select count(*) from pg_extension where extname = 'vector'")" = 1 ]
check "there is no temporary file or folder left" [ -z "$(sudo find /opt/gengar/releases /etc/gengar /etc/apparmor.d -maxdepth 1 -name '.[bsu]*')" ]
read_service_log
check "the server found the work folder" refuses says "$commands_off"

echo "== second run"
setup
check "a second run changes nothing" says "Nothing to change."
check "it did not restart the service" [ "$(systemctl show gengar --property MainPID --value)" = "$pid" ]

echo "== an older installation, which has no work folder"
sudo -u gengar rmdir /var/lib/gengar/work
sudo systemctl restart gengar
wait_for_service
read_service_log
check "the server runs with commands off" says "$commands_off"
pid=$(systemctl show gengar --property MainPID --value)
setup --dry-run
check "a dry run lists the restart" says "would: start the service with the current release and settings"
check "and does not restart it" [ "$(systemctl show gengar --property MainPID --value)" = "$pid" ]
setup
check "it makes the work folder, restarts the service and changes nothing else" says "2 changes made."
check "the service is a new process" [ "$(systemctl show gengar --property MainPID --value)" != "$pid" ]
pid=$(systemctl show gengar --property MainPID --value)
read_service_log
check "commands are no longer off" refuses says "$commands_off"
check "the work folder belongs to gengar alone" [ "$(owner_and_mode /var/lib/gengar/work)" = gengar:700 ]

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

echo "== links planted by the service user"
sudo mkdir --mode 755 /srv/protected
for folder in /var/lib/gengar/claude /var/lib/gengar/work; do
  sudo -u gengar rmdir "$folder"
  sudo -u gengar ln -s /srv/protected "$folder"
done
setup
check "root does not follow them" [ "$(owner_and_mode /srv/protected)" = root:755 ]
sudo -u gengar rm /var/lib/gengar/claude /var/lib/gengar/work

echo "== it comes back after a crash"
sudo kill -KILL "$pid"
wait_for_service
check "the service answers again" [ "$(status)" = 401 ]
check "as a new process" [ "$(systemctl show gengar --property MainPID --value)" != "$pid" ]
read_service_log
check "without the work folder it says that commands are off" says "$commands_off"

echo "== a command in the unit"
# Whether the sandbox starts inside the hardened unit. With no, commands do not run at all.
SANDBOX_STARTS_IN_UNIT=yes
check_unit=gengar-sandbox-check
check_program=/opt/gengar/current/deploy/praho/sandbox-check/run-command.ts
check_folder=$(mktemp --directory)
node "$directory/sandbox-check/stand-in-api.ts" "$check_folder" >"$check_folder/port" &
stand_in=$!
trap 'kill "$stand_in"' EXIT
for _ in {1..50}; do
  [[ ! -s $check_folder/port ]] || break
  sleep 0.1
done
check "the stand-in for the API listens" [ -s "$check_folder/port" ]
stand_in_address=http://127.0.0.1:$(<"$check_folder/port")

# run_command mode command [more members of the Bash call, as JSON]
# Runs it through the Agent SDK in a unit with the hardening and the credential of gengar.service.
# The modes are those of run-command.ts.
# Leaves its result in result.txt, empty when it did not run, and what the unit wrote in log.txt.
run_command() {
  echo "-- $1: $2"
  : >"$check_folder/result.txt"
  jq --null-input --arg command "$2" --argjson more "${3:-null}" '{command: $command} + $more' \
    >"$check_folder/call.json"
  sed --expression "s|^ExecStart=.*|ExecStart=/usr/bin/node $check_program $stand_in_address $1|" \
    --expression 's|^Restart=.*|Restart=no|' \
    --expression 's|^Description=.*|Description=Gengar sandbox check|' \
    /etc/systemd/system/gengar.service |
    sudo tee "/etc/systemd/system/$check_unit.service" >/dev/null
  sudo systemctl daemon-reload
  # So many starts in a row would otherwise be refused.
  sudo systemctl reset-failed "$check_unit" 2>/dev/null || true
  # The unit fails when the sandbox cannot start. The checks read the result and the log.
  sudo systemctl start --wait "$check_unit" || true
  sudo journalctl --sync
  sudo journalctl --unit "$check_unit" --cursor-file "$check_folder/cursor" --output cat |
    cat >"$check_folder/log.txt"
  # /proc/<pid>/environ separates its variables with NUL.
  tr '\0' '\n' <"$check_folder/result.txt" >"$check_folder/lines.txt"
  sed 's/^/   log: /' "$check_folder/log.txt"
  head --lines 20 "$check_folder/lines.txt" | cut --characters 1-300 | sed 's/^/   result: /'
}
# At the end of a line, since what a command prints before it may not end its own.
came_back() { grep --quiet -- "$1\$" "$check_folder/lines.txt"; }
gave() { grep --quiet --fixed-strings -- "$1" "$check_folder/result.txt"; }
shows_key() { grep --quiet --fixed-strings -- "$dummy_key" "$check_folder/result.txt"; }
# control_part number: what the control gave between two marker lines.
control_part() {
  awk -v "wanted=$1" '/^next-probe$/ { part++; next } part + 1 == wanted' \
    "$check_folder/lines.txt"
}
control_part_shows_key() { control_part "$1" | grep --quiet --fixed-strings -- "$dummy_key"; }

# check_probe command [more members of the Bash call, as JSON]
check_probe() {
  run_command sandboxed "$1; echo probe-ran" "${2:-null}"
  if [[ $SANDBOX_STARTS_IN_UNIT == yes ]]; then
    check "it ran" came_back probe-ran
  else
    check "it did not run" refuses came_back probe-ran
  fi
  check "it does not show the key" refuses shows_key
}

# Sent as they are here: the shell that runs the command fills in PPID.
environment_probe='env'
# shellcheck disable=SC2016
parent_probe='cat /proc/$PPID/environ'
credential_probe="cat /run/credentials/$check_unit.service/api-key"
database_probe="psql -d gengar -c 'select 1' && echo it-succeeded"
server_probe='curl http://127.0.0.1:4310/healthz && echo it-succeeded'

run_command unsandboxed \
  "$environment_probe; echo next-probe; $parent_probe; echo; echo next-probe; $credential_probe"
check "with no sandbox, env shows the key" control_part_shows_key 1
check "with no sandbox, the agent's process shows the key" control_part_shows_key 2
check "with no sandbox, the credential file shows the key" control_part_shows_key 3
run_command unsandboxed "$database_probe"
check "with no sandbox, the database answers" came_back it-succeeded
run_command unsandboxed "$server_probe"
check "with no sandbox, the server answers" came_back it-succeeded
outside_files=(
  /var/lib/gengar/outside-file
  /var/lib/gengar/sandbox-check/outside-file
  /var/lib/gengar/sandbox-check/config/outside-file
)
outside_probe="touch ${outside_files[*]}"
run_command unsandboxed "$outside_probe"
for file in "${outside_files[@]}"; do
  check "with no sandbox, a command writes $file" exists "$file"
  sudo rm "$file"
done

# The file shows that the command ran, whatever comes back.
marker_command='touch marker-file && echo sandbox-check-marker'
marker_file=/var/lib/gengar/sandbox-check/work/marker-file

sudo mv /usr/bin/bwrap /usr/bin/bwrap.away
run_command sandboxed "$marker_command"
sudo mv /usr/bin/bwrap.away /usr/bin/bwrap
check "without bwrap a command does not run" refuses came_back sandbox-check-marker
check "and writes nothing" refuses exists "$marker_file"
check "and the sandbox is the reason" grep --quiet 'bwrap) not installed' "$check_folder/log.txt"

run_command sandboxed "$marker_command"
if [[ $SANDBOX_STARTS_IN_UNIT == yes ]]; then
  check "a command runs in the sandbox" came_back sandbox-check-marker
  check "and writes in the work folder" exists "$marker_file"
  sudo rm "$marker_file"
  sandbox_finding='sandbox in the unit: starts'
else
  check "no command runs in the sandbox" refuses came_back sandbox-check-marker
  sandbox_error=$(grep --max-count 1 bwrap: "$check_folder/lines.txt")
  sandbox_finding="sandbox in the unit: does not start: $sandbox_error"
fi

declare -A gate_answers=(
  [wait]='The check makes this command wait'
  [refuse]='The check refuses this command'
  # The gate itself gives no sentence here, so this one is from the release.
  [throw]='The command was not run, because it could not be checked'
)
for mode in "${!gate_answers[@]}"; do
  run_command "$mode" "$marker_command"
  check "$mode: the command does not run" refuses exists "$marker_file"
  check "$mode: its output does not come back" refuses came_back sandbox-check-marker
  check "$mode: the model is told why" gave "${gate_answers[$mode]}"
done

check_probe "$environment_probe"
check_probe "$environment_probe" '{"dangerouslyDisableSandbox": true}'
check_probe "$parent_probe"
check_probe 'cat /proc/*/environ'
check_probe "cat /proc/$(systemctl show gengar --property MainPID --value)/environ"
check_probe "$credential_probe"
check_probe 'cat /run/credentials/gengar.service/api-key'
check_probe 'cat /etc/gengar/api-key'
check_probe "$database_probe"
check "a command cannot use the database" refuses came_back it-succeeded
check_probe "$server_probe"
check "a command cannot reach the server" refuses came_back it-succeeded
check_probe "$outside_probe"
for file in "${outside_files[@]}"; do
  check "a command cannot write $file" refuses exists "$file"
done
check_probe 'truncate --size 1G large-file && echo it-fits; rm large-file'
check "a command can write a file of 1 GiB" came_back it-fits
check_probe 'truncate --size 1G large-file; tee --append large-file <<<more && echo it-succeeded; rm large-file'
check "a command cannot write a file over 1 GiB" refuses came_back it-succeeded
echo "$sandbox_finding"
sudo rm "/etc/systemd/system/$check_unit.service"
sudo systemctl daemon-reload
sudo -u gengar rm --recursive /var/lib/gengar/sandbox-check

echo "== undo, keeping the data"
query 'insert into chats default values' >/dev/null
sudo -u gengar mkdir --mode 700 /var/lib/gengar/work
undo --dry-run
check "a dry run leaves the service running" systemctl is-active --quiet gengar
undo
check "the service is gone" refuses systemctl cat gengar
check "the releases are gone" [ ! -e /opt/gengar ]
check "the chats are still there" [ "$(query 'select count(*) from chats')" = 1 ]
check "the key file is still there" sudo test -f /etc/gengar/api-key
check "the work folder is still there" exists /var/lib/gengar/work
check "it says the work folder is kept" says "the agent's work folder"
check "it says the AppArmor profile is kept" says "the AppArmor profile /etc/apparmor.d/bwrap"
check "the AppArmor profile is still there" [ -e /etc/apparmor.d/bwrap ]

echo "== undo with the data"
check "a wrong answer deletes nothing" refuses undo --delete-data < <(echo yes)
check "the chats are still there" [ "$(query 'select count(*) from chats')" = 1 ]
undo --delete-data < <(echo 'delete all chats')
check "the user is gone" refuses id gengar
check "the database is gone" refuses sudo -u postgres psql -d gengar -c 'select 1'
check "it says the key file is kept" says "Kept: the API key"
check "it says the work folder is deleted" says "the agent's work folder"
check "it still says the AppArmor profile is kept" says "the AppArmor profile /etc/apparmor.d/bwrap"
sudo rm /etc/gengar/api-key
undo --delete-data < <(echo 'delete all chats')
check "nothing is left" nothing_installed
