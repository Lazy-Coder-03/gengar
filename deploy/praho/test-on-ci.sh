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
# Invented too. stand-in-github.ts knows them.
personal_login=x_personal
work_login=x_work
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
    return
  fi
  {
    echo "FAILED: $description"
    echo "   checked: $*"
    show_state
  } 2>&1 | without_secrets >&2
  state_shown=yes
  exit 1
}
# Anyone can read the log of this job. The setup must print no login, and a failed check shows none.
without_secrets() {
  sed --regexp-extended "s/$dummy_key|$personal_login|$work_login/<left out>/g"
}
# What there is to see after a failed check.
show_state() {
  # Each part is shown, also when one before it fails.
  set +e
  # One line can hold thousands of numbers of the meaning model.
  tail --lines 40 "$output" | cut --characters 1-500 | sed 's/^/   output: /'
  systemctl show gengar gengar-code gengar-meaning.service gengar-meaning.socket \
    gengar-backup.timer gengar-backup@nightly.service gengar-backup@setup.service \
    --property Id,ActiveState,SubState,Result,NRestarts | sed 's/^/   state: /'
  sudo journalctl --sync
  sudo journalctl --lines 40 --unit gengar --unit gengar-code --unit gengar-meaning.service \
    --unit gengar-meaning.socket --unit 'gengar-backup@*' --output cat | sed 's/^/   log: /'
}
# `refuses` hides what is printed inside it. What must be seen all the same goes here.
exec {job_log}>&2
state_shown=no
stand_ins=()
on_exit() {
  local exit_status=$?
  # A step that fails in here must not replace the status.
  set +e
  if [[ $exit_status != 0 && $state_shown == no ]]; then
    {
      echo "FAILED: a step outside the checks, with status $exit_status"
      show_state
    } 2>&1 | without_secrets >&"$job_log"
  fi
  if ((${#stand_ins[@]} > 0)); then kill "${stand_ins[@]}"; fi
  exit "$exit_status"
}
trap on_exit EXIT
refuses() { ! "$@" >/dev/null 2>&1; }
shows_login() { grep --quiet --extended-regexp "$personal_login|$work_login" "$output"; }
says() { grep --quiet --fixed-strings -- "$1" "$output"; }
# run_script name [options]: leaves what it printed in $output.
run_script() {
  local script=$1 exit_status=0
  shift
  sudo "$directory/$script" "$@" 2>&1 | tee "$output" | without_secrets || exit_status=$?
  if shows_login; then
    echo "FAILED: $script printed a login" >&"$job_log"
    # Not a status alone, which `refuses` would take for the refusal it expects.
    exit 1
  fi
  return "$exit_status"
}
setup() { run_script setup.sh "${options[@]}" "$@"; }
undo() { run_script undo.sh "$@"; }
restore() { run_script restore.sh "$@"; }
query() { sudo -u gengar psql -At -d gengar -c "$1"; }
status() { curl --silent --output /dev/null --write-out '%{http_code}' http://127.0.0.1:4310/healthz; }
owner_and_mode() { sudo stat --format %U:%a "$1"; }
exists() { sudo test -e "$1"; }
pid_of() { systemctl show "$1" --property MainPID --value; }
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

copies=/var/lib/gengar-code-copies
logins=/etc/gengar-code
helper_socket=/run/gengar-code/helper.sock
settings_name_code() { sudo grep --quiet --no-messages GENGAR_CODE_ /etc/gengar/settings.env; }

# Says what it finds. The files in the login folder stay after every undo.
no_helper() {
  local path found=no
  for path in "$copies" /var/lib/gengar-code /run/gengar-code /etc/systemd/system/gengar-code.service \
    /opt/gengar/helper-restart-needed; do
    if exists "$path"; then
      echo "$path is there"
      found=yes
    fi
  done
  if id gengar-code 2>/dev/null || getent group gengar-code; then found=yes; fi
  if settings_name_code; then
    echo "the settings have a code line"
    found=yes
  fi
  [[ $found == no ]]
}
models_directory=/usr/local/share/gengar-meaning-model
meaning_socket=/run/gengar-meaning/embed.sock
state_of() { systemctl show "$1" --property ActiveState --value; }
# Says what it finds.
no_meaning_model() {
  local path unit load_state found=no
  for path in "$models_directory" /run/gengar-meaning /etc/systemd/system/gengar-meaning.{service,socket} \
    /opt/gengar/meaning-restart-needed; do
    if exists "$path"; then
      echo "$path is there"
      found=yes
    fi
  done
  # A link to a file that is gone counts too, so this does not follow it.
  if [[ -L /etc/systemd/system/sockets.target.wants/gengar-meaning.socket ]]; then
    echo "the socket still opens at boot"
    found=yes
  fi
  for unit in gengar-meaning.service gengar-meaning.socket; do
    load_state=$(systemctl show "$unit" --property LoadState --value)
    if [[ $load_state != not-found || $(state_of "$unit") != inactive ]]; then
      echo "systemd still knows $unit: $load_state, $(state_of "$unit")"
      found=yes
    fi
  done
  if sudo grep --quiet --no-messages GENGAR_MEANING_ /etc/gengar/settings.env; then
    echo "the settings have a line of the meaning model"
    found=yes
  fi
  [[ $found == no ]]
}
backups=/var/lib/gengar-backups
# Says what it finds. The backups themselves stay after an undo that keeps the data.
no_backup_units() {
  local path found=no
  for path in /usr/local/sbin/gengar-backup /etc/systemd/system/gengar-backup{@.service,.timer} \
    /etc/systemd/system/timers.target.wants/gengar-backup.timer \
    /var/lib/systemd/timers/stamp-gengar-backup.timer; do
    if sudo test -e "$path" -o -L "$path"; then
      echo "$path is there"
      found=yes
    fi
  done
  if [[ $(systemctl show gengar-backup.timer --property LoadState --value) != not-found ]]; then
    echo "systemd still knows the timer"
    found=yes
  fi
  [[ $found == no ]]
}
nothing_installed() {
  no_backup_units && [[ ! -e $backups ]] && no_helper && no_meaning_model && refuses id gengar &&
    [[ ! -e /etc/gengar && ! -e /opt/gengar && ! -e /var/lib/gengar ]] &&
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
modules=/opt/gengar/current/node_modules
native_systems=$(cd "$modules/onnxruntime-node/bin/napi-v6" && find . -type f -printf '%h\n' | sort --unique)
check "the release has native code of this system alone" [ "$native_systems" = "./linux/$(node --print process.arch)" ]
check "it has no part for browsers of the model's library" [ ! -e "$modules/onnxruntime-web" ]
echo "   the release takes $(du --summarize --dereference-args --block-size 1M /opt/gengar/current | cut --fields 1) MB"
read_service_log
check "the server found the work folder" refuses says "$commands_off"

echo "== the meaning model: its files, the setting and the tables"
model_list=$directory/meaning-model-files.txt
model_folder=$models_directory/$(sed --quiet 's/^revision //p' "$model_list")
model_files_have_their_hashes() {
  grep --invert-match '^revision ' "$model_list" | (cd "$model_folder" && sha256sum --check --strict)
}
check "each file of the model has its hash" model_files_have_their_hashes
# As root, who alone can look into a folder that setup.sh did not finish.
listed_files=$(grep --invert-match --count '^revision ' "$model_list")
check "there are those of the list and no other" \
  [ "$(sudo find "$models_directory" -not -type d | wc --lines)" = "$listed_files" ]
check "no other folder is beside theirs" \
  [ "$(sudo find "$models_directory" -mindepth 1 -maxdepth 1)" = "$model_folder" ]
check "they belong to root" [ "$(sudo find "$models_directory" -printf '%u\n' | sort --unique)" = root ]
check "the running service has the setting" \
  sudo grep --quiet --null-data --line-regexp "GENGAR_MEANING_SOCKET=$meaning_socket" "/proc/$pid/environ"
check "and that of the last backup" \
  sudo grep --quiet --null-data --line-regexp "GENGAR_LAST_BACKUP_FILE=/var/lib/gengar-backups/last-good" "/proc/$pid/environ"
memory_tables=$(query "select string_agg(tablename, ' ' order by tablename) from pg_tables
  where schemaname = 'public' and tablename like '%memor%'")
check "the server made the tables of the memory" [ "$memory_tables" = \
  "forgotten_memory_messages memories memory_events memory_links memory_saves memory_sources session_memories" ]
vector_version=$(query "select extversion from pg_extension where extname = 'vector'")
echo "The version of the extension vector is $vector_version."
check "it is the version that Ubuntu's package has" [ "$vector_version" = 0.6.0 ]

echo "== the meaning model: a real answer inside its unit"
# The server's own client, with more time than the server gives, so that a slow machine does not count.
meaning_client='
import { json } from "node:stream/consumers";
import { createMeaningClient } from "/opt/gengar/current/server/src/meaning-client.ts";
const [socketPath, as] = process.argv.slice(1);
const texts = await json(process.stdin);
const start = performance.now();
const vectors = await createMeaningClient({ socketPath, waitMilliseconds: 180_000 }).embed(texts, as);
if (vectors === undefined) process.exit(1);
console.log(JSON.stringify({ milliseconds: Math.round(performance.now() - start), vectors }));
'
# embed user query|passage: sends the JSON list of texts that it reads, as that user. Leaves the answer
# in $output, or why there is none.
embed() {
  sudo -u "$1" /usr/bin/node --input-type=module --eval "$meaning_client" "$meaning_socket" "$2" 2>&1 |
    cat >"$output"
}
# has_vectors count: that many, each with 384 numbers and the length 1.
has_vectors() {
  jq --exit-status --argjson count "$1" '(.vectors | length) == $count and
    all(.vectors[]; length == 384 and all(type == "number") and (map(. * .) | add - 1 | fabs) < 0.01)' \
    "$output" >/dev/null
}
one_text='["Mira keeps her red bicycle in the shed."]'

check "the socket is open" [ "$(state_of gengar-meaning.socket)" = active ]
check "it is for root and the group gengar" [ "$(sudo stat --format %U:%G:%a "$meaning_socket")" = root:gengar:660 ]
check "no process runs before the first request" [ "$(state_of gengar-meaning.service)" = inactive ]
check "a request of gengar is answered" embed gengar passage <<<"$one_text"
check "with 384 numbers" has_vectors 1
echo "The first answer took $(jq .milliseconds "$output") ms, with the start of the process."
# Where the processor has it, Node may make a system call for it that the filter of the unit refuses.
check "the flags of the processor can be read" grep --quiet '^flags' /proc/cpuinfo
if grep --quiet '^flags.*\bpku\b' /proc/cpuinfo; then
  echo "The processor has the flag pku."
else
  echo "The processor does not have the flag pku, so this run does not show the answer with it."
fi
check "the request started the unit" [ "$(state_of gengar-meaning.service)" = active ]
meaning_pid=$(pid_of gengar-meaning.service)
check "another user is refused" refuses embed nobody passage <<<"$one_text"
check "and at the socket, for its rights" says "(EACCES)"

echo "== the meaning model: what holds its process"
meaning_user_id=$(stat --format %u "/proc/$meaning_pid")
# The numbers that systemd gives to the users it makes for one run.
check "it runs as a user of its own, not below systemd's range" [ "$meaning_user_id" -ge 61184 ]
check "nor above it" [ "$meaning_user_id" -le 65519 ]
check "the memory limit is on" [ "$(systemctl show gengar-meaning.service --property MemoryMax --value)" = 1073741824 ]
meaning_group=/sys/fs/cgroup$(systemctl show gengar-meaning.service --property ControlGroup --value)
check "it gets no swap" [ "$(<"$meaning_group/memory.swap.max")" = 0 ]
check "it gets at most 32 tasks" [ "$(<"$meaning_group/pids.max")" = 32 ]
check "it has the core limit at which the kernel starts no crash program" \
  sudo grep --quiet --extended-regexp "^Max core file size +1 +1 " "/proc/$meaning_pid/limits"
check "it can write no file" \
  sudo grep --quiet --extended-regexp "^Max file size +1 +1 " "/proc/$meaning_pid/limits"
check "it can get no new rights" \
  sudo grep --quiet --extended-regexp "^NoNewPrivs:\s+1$" "/proc/$meaning_pid/status"
check "it can hold no right of root" \
  sudo grep --quiet --extended-regexp "^CapBnd:\s+0+$" "/proc/$meaning_pid/status"
interfaces=$(sudo nsenter --target "$meaning_pid" --net ip -brief address show up | awk '{ print $1 }')
check "it has no network but its own loopback" [ "$interfaces" = lo ]

# The longest request there is.
many_texts=$(jq --null-input --compact-output \
  '[range(32) | "\(.) Mira keeps her red bicycle in the shed. " * 60 | .[0:2000]]')
check "the longest request is answered" embed gengar passage <<<"$many_texts"
check "with 384 numbers for each text" has_vectors 32
peak_memory=$(<"$meaning_group/memory.peak")
peak_tasks=$(<"$meaning_group/pids.peak")
echo "It took $(jq .milliseconds "$output") ms."
echo "The peak of the memory is $((peak_memory / 1024 / 1024)) MiB of 1024, with the files it read."
echo "The peak of the tasks is $peak_tasks of 32."
check "no process was ended for its memory" grep --quiet --line-regexp 'oom_kill 0' "$meaning_group/memory.events"
check "no task was refused" grep --quiet --line-regexp 'max 0' "$meaning_group/pids.events"
check "it is still the same process" [ "$(pid_of gengar-meaning.service)" = "$meaning_pid" ]

echo "== the meaning model: a search in the database"
# vector_of index
vector_of() { jq --compact-output ".vectors[$1]" "$output"; }
check "two texts get numbers" embed gengar passage \
  <<<'["Mira keeps her red bicycle in the shed.", "Dinner is at eight."]'
check "384 for each" has_vectors 2
bicycle_vector=$(vector_of 0)
dinner_vector=$(vector_of 1)
check "a question gets numbers" embed gengar query <<<'["Where is the bicycle?"]'
check "384 of them" has_vectors 1
question_vector=$(vector_of 0)
# Takes its rows back at the end. Leaves the plan and what was found in $output. With the reading of the
# whole table turned off, a table this small is searched with the index too.
search_the_database() {
  sudo -u gengar psql --no-psqlrc --quiet --tuples-only --no-align --dbname gengar \
    --set ON_ERROR_STOP=1 2>&1 <<SQL | cat >"$output"
begin;
insert into memories (text, kind, subjects, search_words, created_at, text_vector) values
  ('Dinner is at eight.', 'plan', '{}', '', now(), '$dinner_vector'),
  ('Mira keeps her red bicycle in the shed.', 'person', '{}', '', now(), '$bicycle_vector');
set local enable_seqscan = off;
explain (costs off) select text from memories where replaced_at is null
  order by text_vector <=> '$question_vector' limit 1;
select 'nearest: ' || text from (select text from memories where replaced_at is null
  order by text_vector <=> '$question_vector' limit 1) as found;
rollback;
SQL
}
check "the database searches by the numbers" search_the_database
check "the database uses the hnsw index" says "Index Scan using memories_text_vector_idx"
check "and finds the memory that fits the question" says "nearest: Mira keeps her red bicycle in the shed."
check "no memory is left" [ "$(query 'select count(*) from memories')" = 0 ]

echo "== the meaning model: no way out of its unit"
socket_probe_file=/srv/meaning-probe.mjs
sudo tee "$socket_probe_file" >/dev/null <<'PROBE'
import { execFile } from 'node:child_process';
import { createConnection } from 'node:net';

const resolver = createConnection('/run/systemd/resolve/io.systemd.Resolve');
resolver.on('connect', () => {
  console.log('name service: reached');
  resolver.destroy();
});
resolver.on('error', (error) => console.log(`name service: ${error.code}`));
// Node makes a pair of sockets for the output of a program that it starts.
try {
  execFile('/usr/bin/true', (error) => {
    console.log(`socket pair: ${error?.code ?? 'made'}`);
  });
} catch (error) {
  console.log(`socket pair: ${error.code}`);
}
PROBE
# Python, because Node can neither make these calls itself nor start a program without a pair of sockets.
call_probe_file=/srv/meaning-probe.py
sudo tee "$call_probe_file" >/dev/null <<'PROBE'
import ctypes
import errno

# The numbers are those of x86_64. None of the calls does any harm when it is let through.
CALLS = {
    # With no place for its answer, so that it makes nothing.
    "io_uring_setup": (425, 1, 0),
    # Asks for the number of the process's own keyring.
    "keyctl": (250, 0, -2, 0),
    # In no group of calls that the unit allows, and named by no line that takes calls away.
    "pkey_alloc": (330, 0, 0),
}

libc = ctypes.CDLL(None, use_errno=True)
for name, numbers in CALLS.items():
    ctypes.set_errno(0)
    libc.syscall(*[ctypes.c_long(number) for number in numbers])
    error = ctypes.get_errno()
    # Any other error comes from the call itself, so the call was let through.
    if error in (errno.EPERM, errno.ENOSYS):
        print(f"{name}: {errno.errorcode[error]}")
    else:
        print(f"{name}: let through")
PROBE
# probe_unit name command [options of sed]: runs the command in place of the model in the unit as
# installed, changed by sed. Leaves in $output what it wrote.
probe_unit() {
  local unit=gengar-meaning-$1 command=$2
  shift 2
  sed --expression "s|^ExecStart=.*|ExecStart=$command|" "$@" \
    /etc/systemd/system/gengar-meaning.service | sudo tee "/etc/systemd/system/$unit.service" >/dev/null
  sudo systemctl daemon-reload
  # The checks read what it wrote, which is nothing when it did not start.
  sudo systemctl start --wait "$unit" || true
  sudo journalctl --sync
  sudo journalctl --unit "$unit" --output cat | cat >"$output"
  sudo rm "/etc/systemd/system/$unit.service"
  sudo systemctl daemon-reload
}
socket_probe="/usr/bin/node $socket_probe_file"
call_probe="/usr/bin/python3 -I $call_probe_file"
without_limits=(--expression '/^RestrictAddressFamilies=/d' --expression '/^SystemCallFilter=/d')
probe_unit open-sockets "$socket_probe" "${without_limits[@]}"
check "without its limits on calls, the name service is reached" says "name service: reached"
check "and a pair of sockets is made" says "socket pair: made"
probe_unit closed-sockets "$socket_probe"
check "with them, the name service is not reached" says "name service: EAFNOSUPPORT"
check "and no pair of sockets is made" says "socket pair: EPERM"
probe_unit open-calls "$call_probe" "${without_limits[@]}"
check "without its limits on calls, io_uring is let through" says "io_uring_setup: let through"
check "and the keyring" says "keyctl: let through"
check "and a call that the unit's list does not have" says "pkey_alloc: let through"
probe_unit closed-calls "$call_probe"
check "with them, io_uring is refused" says "io_uring_setup: EPERM"
check "and the keyring" says "keyctl: EPERM"
check "and a call that the unit's list does not have" says "pkey_alloc: EPERM"
sudo rm "$socket_probe_file" "$call_probe_file"

echo "== second run"
setup
check "a second run changes nothing" says "Nothing to change."
check "it left the meaning model running" [ "$(pid_of gengar-meaning.service)" = "$meaning_pid" ]
check "without login files it says that the code helper is left out" \
  says "The code helper is left out: $logins/login-personal does not exist"
check "and nothing of it is there" no_helper
check "it did not restart the service" [ "$(systemctl show gengar --property MainPID --value)" = "$pid" ]

echo "== the meaning model: its idle end and the next start"
idle_drop_in=/etc/systemd/system/gengar-meaning.service.d
sudo mkdir "$idle_drop_in"
sudo tee "$idle_drop_in/idle.conf" >/dev/null <<'DROP_IN'
[Service]
Environment=GENGAR_MEANING_IDLE_SECONDS=2
DROP_IN
sudo systemctl daemon-reload
sudo systemctl stop gengar-meaning.service
check "a request starts it with a short idle time" embed gengar query <<<"$one_text"
for _ in {1..30}; do
  [[ $(state_of gengar-meaning.service) != inactive ]] || break
  sleep 1
done
check "it ends when nobody asks" [ "$(state_of gengar-meaning.service)" = inactive ]
check "without a failure" [ "$(systemctl show gengar-meaning.service --property Result --value)" = success ]
sudo journalctl --sync
sudo journalctl --unit gengar-meaning.service --output cat | cat >"$output"
check "it says why" says "meaning model ended: no request for 2 seconds"
check "the socket still listens" [ "$(systemctl show gengar-meaning.socket --property SubState --value)" = listening ]
check "the next request is answered" embed gengar query <<<"$one_text"
check "with 384 numbers" has_vectors 1
sudo rm "$idle_drop_in/idle.conf"
sudo rmdir "$idle_drop_in"
sudo systemctl daemon-reload
sudo systemctl stop gengar-meaning.service
# These starts must not count for the limit of five within five minutes.
sudo systemctl reset-failed gengar-meaning.service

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
stand_ins+=("$!")
wait_for_output() {
  for _ in {1..50}; do
    [[ ! -s $1 ]] || break
    sleep 0.1
  done
}
wait_for_output "$check_folder/port"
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
# The pause keeps the connection open until the answer has come.
meaning_probe="{ echo '{\"id\": 1, \"as\": \"query\", \"texts\": [\"shed\"]}'; sleep 5; } |
  socat - UNIX-CONNECT:$meaning_socket | cut --characters 1-60"
# So that the process runs, and answers the probe within the pause.
check "the meaning model answers" embed gengar query <<<"$one_text"
run_command unsandboxed "$meaning_probe"
check "with no sandbox, a command gets an answer of the meaning model" gave '"vectors"'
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
# Or an answer that did not come could be the fault of the model.
check "the meaning model answers" embed gengar query <<<"$one_text"
check_probe "$meaning_probe"
check "a command cannot reach the meaning model" refuses gave '"vectors"'
check_probe "$outside_probe"
for file in "${outside_files[@]}"; do
  check "a command cannot write $file" refuses exists "$file"
done
check_probe 'truncate --size 1G large-file && echo it-fits; rm large-file'
check "a command can write a file of 1 GiB" came_back it-fits
check_probe 'truncate --size 1G large-file; tee --append large-file <<<more && echo it-succeeded; rm large-file'
check "a command cannot write a file over 1 GiB" refuses came_back it-succeeded
echo "$sandbox_finding"

echo "== the code helper: a login file that others can read"
# The links test took the work folder away, and without it the agent has no commands.
setup
check "without login files nothing of the code helper is there" no_helper
sudo install --directory --mode 700 "$logins"
echo "$personal_login" | sudo tee "$logins/login-personal" >/dev/null
echo "$work_login" | sudo tee "$logins/login-work" >/dev/null
sudo chmod 600 "$logins/login-personal"
sudo chmod 644 "$logins/login-work"
setup
check "it says which file is wrong" says "$logins/login-work must belong to root with mode 600"
check "it changes nothing" says "Nothing to change."
check "nothing of the code helper is there" no_helper

echo "== the code helper: dry run"
sudo chmod 600 "$logins/login-work"
pid=$(pid_of gengar)
setup --dry-run
for change in "create the Linux user gengar-code" "add gengar to the group gengar-code" \
  "make the folder $copies, owned by gengar-code, mode 750" "make the empty file $logins/live-branches" \
  "write the service file /etc/systemd/system/gengar-code.service" \
  "start the code helper with the current release" "start the code helper at every boot"; do
  check "it lists: $change" says "would: $change"
done
check "it changes nothing" no_helper
check "it makes no file for the live branches" refuses exists "$logins/live-branches"
check "it leaves the service running" [ "$(pid_of gengar)" = "$pid" ]

echo "== the code helper: first run"
# In /srv, because the unit of the code helper cannot see /home and /tmp.
origins=/srv/stand-in-github
sudo install --directory --owner "$(id --user --name)" "$origins"
node "$directory/sandbox-check/stand-in-github.ts" "$origins" >"$check_folder/github" &
stand_ins+=("$!")
wait_for_output "$check_folder/github"
check "the stand-in for GitHub listens" [ -s "$check_folder/github" ]
sudo mkdir /etc/systemd/system/gengar-code.service.d
sudo tee /etc/systemd/system/gengar-code.service.d/stand-in.conf >/dev/null <<DROP_IN
[Service]
Environment=GENGAR_CODE_API_URL=$(<"$check_folder/github")
Environment=GENGAR_CODE_GIT_URL=file://$origins
DROP_IN

# ask operation body: asks the code helper as gengar. Leaves the answer in $output.
ask() {
  sudo -u gengar curl --silent --show-error --max-time 60 --unix-socket "$helper_socket" \
    --data "$2" "http://code-helper/$1" 2>&1 | cat >"$output"
}
answer_has() { jq --exit-status "$1" "$output" >/dev/null; }
# Leaves the folder of a new copy in $copy.
open_copy() {
  # Git reads a repo in a folder only when it belongs to the user git runs as.
  sudo chown --recursive gengar-code "$origins"
  check "gengar can open a repo" ask open '{"repo": "example-owner/notes", "branch": "release"}'
  check "git fetches it inside the unit" answer_has '.ok and .branch == "release" and .fileCount == 1'
  copy=$(jq --raw-output .folder "$output")
}
read_helper_log() {
  sudo journalctl --sync
  sudo journalctl --unit gengar-code --output cat | cat >"$output"
}
has_a_copy() { [[ -n $(sudo find "$copies" -name notes.txt) ]]; }
login_folder_is_whole() {
  exists "$logins/login-personal" && exists "$logins/login-work" && exists "$logins/live-branches"
}
code_lines_of_server() {
  sudo cat "/proc/$(pid_of gengar)/environ" | tr '\0' '\n' | grep '^GENGAR_CODE_' | sort
}
helper_group_id() { getent group gengar-code | cut --delimiter : --fields 3; }
# Of its process, which keeps the groups it started with.
groups_of_server() { sudo sed --quiet 's/^Groups:\s*//p' "/proc/$(pid_of gengar)/status"; }
# has_word word words
has_word() { [[ " $2 " == *" $1 "* ]]; }
check_server_is_connected() {
  check "the service has the settings of the code helper" [ "$(code_lines_of_server)" = \
    "GENGAR_CODE_COPIES_DIRECTORY=$copies"$'\n'"GENGAR_CODE_SOCKET=$helper_socket" ]
  check "and its group" has_word "$(helper_group_id)" "$(groups_of_server)"
}
check_server_has_no_code_line() {
  check "its settings have no code line" refuses settings_name_code
  # Without this an environment that cannot be read would count as one without a code line.
  check "the environment of its process can be read" \
    sudo grep --quiet --text GENGAR_PUBLIC_URL= "/proc/$(pid_of gengar)/environ"
  check "it has no code line either" [ "$(code_lines_of_server)" = "" ]
}

setup
check "the code helper runs" systemctl is-active --quiet gengar-code
check "and starts at every boot" systemctl is-enabled --quiet gengar-code
check "a request with no login is refused" [ "$(status)" = 401 ]
check_server_is_connected
helper_pid=$(pid_of gengar-code)
check "the code helper runs as gengar-code" [ "$(sudo stat --format %U "/proc/$helper_pid")" = gengar-code ]
check "gengar-code has no sudo rights" refuses sudo -u gengar-code sudo --non-interactive true
check "it has the core limit at which the kernel starts no crash program" \
  sudo grep --quiet --extended-regexp "^Max core file size +1 +1 " "/proc/$helper_pid/limits"
check "it filters system calls" sudo grep --quiet --extended-regexp "^Seccomp:\s+2$" "/proc/$helper_pid/status"
check "it can get no new rights" sudo grep --quiet --extended-regexp "^NoNewPrivs:\s+1$" "/proc/$helper_pid/status"
check "the copies belong to it, and its group can read them" \
  [ "$(sudo stat --format %U:%G:%a "$copies")" = gengar-code:gengar-code:750 ]
# The server refuses to read a copy when a part of the path is a link.
check "the path of the copies has no link" [ "$(sudo realpath "$copies")" = "$copies" ]
check "only its user and group can connect to the socket" \
  [ "$(sudo stat --format %U:%G:%a "$helper_socket")" = gengar-code:gengar-code:660 ]
check "the file of the live branches is for root alone" [ "$(owner_and_mode "$logins/live-branches")" = root:600 ]
check "and is empty" refuses sudo test -s "$logins/live-branches"

echo "== the code helper: second run"
pid=$(pid_of gengar)
setup
check "a second run changes nothing" says "Nothing to change."
check "it did not restart the service" [ "$(pid_of gengar)" = "$pid" ]
check "nor the code helper" [ "$(pid_of gengar-code)" = "$helper_pid" ]

echo "== the code helper: a start that fails"
check "gengar can ask for the repos" ask repos '{}'
check "each account's login lists its repos" answer_has '.ok
  and (.accounts | length == 2 and all(.state == "listed"))
  and ([.repos[].repo] | sort) == ["example-company/website", "example-owner/notes"]'
check "the default branch is the live one" answer_has 'all(.repos[]; .liveBranch == "main")'
sudo systemctl stop gengar-code
echo 'example-owner/hidden-name' | sudo tee "$logins/live-branches" >/dev/null
check "the setup fails" refuses setup
check "it says that the service runs without the code helper" \
  says "the code helper did not start within 30 seconds. The service runs without it."
check "the service still answers" [ "$(status)" = 401 ]
check "as the same process" [ "$(pid_of gengar)" = "$pid" ]
read_helper_log
check "the log says which line is wrong" says "Line 1 of live-branches is not a repo and its branch"
check "and not what is in it" refuses says hidden-name
check "the log shows no login" refuses shows_login
# So that the next start is that of the setup.
sudo systemctl stop gengar-code
echo 'example-owner/notes release' | sudo tee "$logins/live-branches" >/dev/null
setup
check "the next run starts the code helper and changes nothing else" says "1 changes made."
check "with the current release" says "start the code helper with the current release"
check "and does not restart the service" [ "$(pid_of gengar)" = "$pid" ]
check "it keeps the lines of the live branches" sudo grep --quiet release "$logins/live-branches"
check "gengar can ask again" ask repos '{}'
check "the live branch is the one in the file" \
  answer_has '.repos[] | select(.repo == "example-owner/notes") | .liveBranch == "release"'

echo "== the code helper: what gengar can reach"
helper_pid=$(pid_of gengar-code)
open_copy
read_helper_log
check "the log has the start of the code helper" says "code helper listening"
check "the log shows no login after a fetch" refuses shows_login
copy_text='text of release'
check "the copy is in the folder that the server knows" [ "${copy%/*}" = "$copies/repos/example-owner/notes" ]
check "gengar can read it" [ "$(sudo -u gengar cat "$copy/notes.txt")" = "$copy_text" ]
root_reads() { sudo grep --quiet --text . "$1"; }
for file in "$logins"/{login-personal,login-work,live-branches} \
  /run/credentials/gengar-code.service/{login-personal,login-work,live-branches} \
  "/proc/$helper_pid/environ"; do
  check "root can read $file" root_reads "$file"
  check "gengar cannot" refuses sudo -u gengar cat "$file"
done
check "the state folder is for gengar-code alone" [ "$(owner_and_mode /var/lib/gengar-code)" = gengar-code:700 ]
check "gengar cannot look into the state folder" refuses sudo -u gengar ls /var/lib/gengar-code
for user in gengar root; do
  # In a file first, or the list would show the command that looks for the logins.
  sudo -u "$user" ps -eww -o pid,args | cat >"$output"
  check "the processes that $user sees have the code helper" grep --quiet "^ *$helper_pid " "$output"
  check "and show no login" refuses shows_login
done
check "another user is refused at the socket" \
  refuses curl --silent --max-time 10 --unix-socket "$helper_socket" --data '{}' http://code-helper/repos
check "and cannot read the copy" refuses cat "$copy/notes.txt"

copy_probe="cat $copy/notes.txt"
socket_probe="curl --silent --max-time 10 --unix-socket $helper_socket --data '{}' http://code-helper/repos"
run_command unsandboxed "$copy_probe"
check "with no sandbox, a command reads the copy" gave "$copy_text"
run_command unsandboxed "$socket_probe"
check "with no sandbox, the code helper answers" gave example-company/website
check_probe "$copy_probe"
check "a command cannot read the copy" refuses gave "$copy_text"
check_probe "$socket_probe"
check "a command cannot reach the code helper" refuses gave example-company/website

# The owner of the copy then makes the same change, which shows that gengar was refused for its rights.
for change in "touch $copy/new-file" "truncate --size 0 $copy/notes.txt" \
  "mv $copy/notes.txt $copy/moved.txt" "rm $copy/moved.txt" "chmod 700 $copy"; do
  read -ra words <<<"$change"
  check "gengar cannot: ${words[0]}" refuses sudo -u gengar "${words[@]}"
  check "gengar-code can" sudo -u gengar-code "${words[@]}"
done

echo "== the code helper: a login file is gone"
check "there is a copy" exists "$copy"
sudo rm "$logins/login-work"
setup
check "it says why" says "The code helper is left out: $logins/login-work does not exist"
check "the code helper is stopped" refuses systemctl is-active gengar-code
check "and no longer starts at boot" refuses systemctl is-enabled gengar-code
check "the folder of the copies is there" exists "$copies"
check "no copy is left" [ "$(sudo find "$copies" -mindepth 1)" = "" ]
check "the service answers" [ "$(status)" = 401 ]
check_server_has_no_code_line
setup
check "a second run changes nothing" says "Nothing to change."
echo "$work_login" | sudo tee "$logins/login-work" >/dev/null
sudo chmod 600 "$logins/login-work"
setup
check "with the file back the code helper runs" systemctl is-active --quiet gengar-code
open_copy

echo "== the undo of the code helper alone"
check "there is a copy" has_a_copy
group_id_before=$(helper_group_id)
check "the service has the group" has_word "$group_id_before" "$(groups_of_server)"
undo --code-helper --dry-run
check "a dry run leaves the code helper running" systemctl is-active --quiet gengar-code
check "and the copy" has_a_copy
undo --code-helper
wait_for_service
check "the service answers within 30 seconds" [ "$(status)" = 401 ]
check_server_has_no_code_line
check "and the service no longer has the group" refuses has_word "$group_id_before" "$(groups_of_server)"
check "no copy and nothing else of the code helper is left" no_helper
check "it says the login files are kept" says "Kept: the login files and the file live-branches in $logins"
check "they are still there" login_folder_is_whole
undo --code-helper
check "a second undo changes nothing" says "Nothing to change."

echo "== a setup after that undo"
setup
check "the code helper runs" systemctl is-active --quiet gengar-code
check "the service answers" [ "$(status)" = 401 ]
check_server_is_connected
run_command unsandboxed "$socket_probe"
check "the code helper answers inside the unit of the service" gave example-company/website
open_copy

sudo rm "/etc/systemd/system/$check_unit.service"
sudo systemctl daemon-reload
sudo -u gengar rm --recursive /var/lib/gengar/sandbox-check

echo "== the nightly backup"
check "its timer waits for the night" [ "$(state_of gengar-backup.timer)" = active ]
check "also after a boot" systemctl is-enabled --quiet gengar-backup.timer
check "its folder is closed" [ "$(sudo stat --format %U:%G:%a "$backups")" = root:gengar:2710 ]
# The files of the night are counted below, also when this runs at the hour of the timer. A backup
# that the timer has just started is waited for.
sudo systemctl stop gengar-backup.timer
sudo systemctl start gengar-backup@nightly.service
sudo find "$backups" -name 'nightly-*' -delete
query 'insert into chats default values' >/dev/null
query "insert into memories (text, kind, subjects, search_words, created_at, text_vector)
  select 'Invented note ' || g, 'person', '{note}', 'note', now(), array_fill(g::real, array[384])::vector
  from generate_series(1, 500) g" >/dev/null
# Every row of every table, whatever tables there are.
contents_of() {
  local table
  local reader=${2:-gengar}
  for table in $(sudo -u "$reader" psql -At -d "$1" -c \
    "select tablename from pg_tables where schemaname = 'public' order by 1"); do
    echo "$table"
    sudo -u "$reader" psql -At -d "$1" -c "select t::text from \"$table\" t order by 1"
  done
}
# Indexes, constraints and sequences too. Without brackets, because Postgres writes a rule of three
# parts with fewer of them after a restore.
structure_of() {
  sudo -u gengar pg_dump --schema-only --no-comments -d "$1" | grep --invert-match --extended-regexp '^(--|\\(un)?restrict )' |
    tr --delete '()'
}
# same_text one other: shows the first lines that differ. With pipefail its status is that of diff.
same_text() { diff <(echo "$1") <(echo "$2") | cut --characters 1-300 | head --lines 10; }
backup_files() { sudo find "$backups" -name '*.dump' -printf '%f\n' | sort; }
contents_before=$(contents_of gengar)
structure_before=$(structure_of gengar)
# What a server that was taken over could write, to send a backup or a restore to a database of its
# own. The commands of this test would follow it too, so it is there only for a moment.
other_database=/var/lib/gengar/.postgresqlrc
plant_other_database() { echo '16 /var/lib/gengar/elsewhere: *' | sudo -u gengar tee "$other_database" >/dev/null; }
plant_other_database
check "a file of gengar can name another database" refuses sudo -u gengar psql -d gengar -c 'select 1'
sudo systemctl start gengar-backup@nightly.service
sudo rm "$other_database"
check "but does not send the backup there" [ "$(backup_files | grep --count '^nightly-')" = 1 ]
backup=$(backup_files | grep '^nightly-')
check "there is one file of the night" [ "$(wc --lines <<<"$backup")" = 1 ]
check "it belongs to root alone" [ "$(sudo stat --format %U:%a "$backups/$backup")" = root:600 ]
check "gengar cannot read it" refuses sudo -u gengar cat "$backups/$backup"
check "nor list the folder" refuses sudo -u gengar ls "$backups"
check "nor delete it" refuses sudo -u gengar rm --force "$backups/$backup"
check "but can read the time of the last good one" sudo -u gengar grep --quiet "^$(date --utc +%Y)" "$backups/last-good"
check "restore.sh lists it" restore
check "with its name" says "$backup"

echo "== a backup that fails"
state_before=$(sudo cat "$backups/last-good")
sudo -u postgres psql -q -c 'alter database gengar allow_connections false'
check "it says that it failed" refuses sudo systemctl start gengar-backup@nightly.service
sudo -u postgres psql -q -c 'alter database gengar allow_connections true'
check "the older one stays" [ "$(backup_files | grep '^nightly-')" = "$backup" ]
check "and so does its time" [ "$(sudo cat "$backups/last-good")" = "$state_before" ]
check "nothing unfinished is left" [ -z "$(sudo find "$backups" -name '.unfinished*')" ]

echo "== the restore"
query 'insert into chats default values' >/dev/null
query 'delete from memories' >/dev/null
contents_after=$(contents_of gengar)
databases_before=$(databases)
restore --dry-run "$backup"
check "a dry run lists the swap" says "would: rename the database gengar to gengar_before_"
check "and changes nothing" [ "$(databases)" = "$databases_before" ]
check "a wrong answer changes nothing" refuses restore "$backup" < <(echo yes)
check "another name is refused" refuses restore ../gengar/nightly-20260101T000000Z.dump
echo cut | sudo tee "$backups/nightly-20200101T000000Z.dump" >/dev/null
check "a file that is no backup is refused" refuses restore nightly-20200101T000000Z.dump < <(echo restore)
check "and the database in use is as it was" same_text "$(contents_of gengar)" "$contents_after"
check "while the service runs on" [ "$(status)" = 401 ]
sudo rm "$backups/nightly-20200101T000000Z.dump"
# The owner of a database can let everyone in.
query 'grant connect on database gengar to public' >/dev/null
plant_other_database
restore "$backup" < <(echo restore)
sudo rm "$other_database"
wait_for_service
check "the service runs on the restored database" [ "$(status)" = 401 ]
old_database=$(databases | grep '^gengar_before_')
check "gengar can no longer open the database of before" refuses sudo -u gengar psql -d "$old_database" -c 'select 1'
check "nor can another user" refuses psql -d "$old_database" -c 'select 1'
check "nobody but root can open the lock" [ "$(owner_and_mode /run/gengar-setup.lock)" = root:600 ]
sudo -u postgres psql -q -c "alter database $old_database allow_connections true"
check "the database of before is kept whole" same_text "$(contents_of "$old_database" postgres)" "$contents_after"
check "nothing unfinished is left" refuses grep gengar_restoring <(databases)
check "other roles cannot connect to the restored one" [ "$(sudo -u postgres psql -At -c "select has_database_privilege('public', 'gengar', 'connect')")" = f ]
check "gengar owns it" [ "$(query "select pg_get_userbyid(datdba) from pg_database where datname = 'gengar'")" = gengar ]
sudo -u postgres dropdb "$old_database"
restore --leave-stopped "$backup" < <(echo restore)
check "it can leave the service stopped for an older release" [ "$(state_of gengar)" = inactive ]
check "it warns of nothing" refuses says WARNING
check "its tables are tidied, so its first reads are fast" \
  [ "$(query 'select count(*) from pg_stat_user_tables where last_vacuum is null or last_analyze is null')" = 0 ]
# Only while it is stopped, because the server works on the memories as soon as it starts.
check "every row is as it was at the backup" same_text "$(contents_of gengar)" "$contents_before"
check "and every table and index" same_text "$(structure_of gengar)" "$structure_before"
sudo systemctl start gengar-backup.timer
setup
check "a setup after it only starts the service" says "1 changes made."
check "which runs" [ "$(status)" = 401 ]

echo "== undo, keeping the data"
check "the meaning model answers" embed gengar query <<<"$one_text"
meaning_pid=$(pid_of gengar-meaning.service)
undo --dry-run
check "a dry run leaves the service running" systemctl is-active --quiet gengar
check "and the code helper" systemctl is-active --quiet gengar-code
check "and the meaning model" [ "$(pid_of gengar-meaning.service)" = "$meaning_pid" ]
check "whose process is there" [ -e "/proc/$meaning_pid" ]
undo
check "the service is gone" refuses systemctl cat gengar
check "the process of the meaning model is gone" [ ! -e "/proc/$meaning_pid" ]
check "nothing of the meaning model is left" no_meaning_model
check "nothing of the code helper is left" no_helper
check "nothing runs a backup any more" no_backup_units
check "the backups are kept" grep --quiet --line-regexp --fixed-strings "$backup" <(backup_files)
check "it says the login files are kept" says "Kept: the login files and the file live-branches in $logins"
check "they are still there" login_folder_is_whole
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
check "the backups are gone" [ ! -e "$backups" ]
check "and the database that the restore set aside" refuses grep gengar <(databases)
check "the database is gone" refuses sudo -u postgres psql -d gengar -c 'select 1'
check "it says the key file is kept" says "Kept: the API key"
check "it says the work folder is deleted" says "the agent's work folder"
check "it still says the AppArmor profile is kept" says "the AppArmor profile /etc/apparmor.d/bwrap"
sudo rm /etc/gengar/api-key
undo --delete-data < <(echo 'delete all chats')
check "nothing is left" nothing_installed
