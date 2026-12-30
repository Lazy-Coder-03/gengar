#!/usr/bin/env bash
# Checks the units of the code helper and of the meaning model and plays the steps of setup.sh and
# undo.sh for them, for the check of vector and for the files of the model. It changes nothing
# outside a temp folder and runs on any machine without root:
#   - Every path of the scripts is moved below the temp folder, and a play stops when one is not.
#   - A play finds only the stand-in commands below. Those that change something refuse any path
#     outside the temp folder, and any other command is reported as missing.
# It cannot show a real user, credential, service, database or download.
# shellcheck disable=SC2317,SC2329 # it cannot see the functions called through check
set -euo pipefail

directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

if [[ ${1:-} == --play ]]; then
  # In a process of its own, started by play below: setup.sh or undo.sh and its options follow.
  script=$2
  shift 2
  # Reading a script defines its functions and runs none of its steps.
  # shellcheck source=deploy/praho/setup.sh
  source "$directory/$script" "$@"

  # Every variable of the scripts that holds a path, so that a new one cannot be forgotten.
  for name in $(compgen -v | grep '^[a-z]'); do
    [[ ${!name:-} != /* ]] || printf -v "$name" '%s' "$TEST_ROOT${!name}"
  done
  repository=$TEST_ROOT/checkout
  if [[ -e $TEST_STATE/largest-hand-over ]]; then largest_hand_over=$(<"$TEST_STATE/largest-hand-over"); fi

  # What the steps played here do not need: root, a new database, packages and a build.
  need_root() { :; }
  check_node() { :; }
  set_up_role() { :; }
  set_up_database() { :; }
  set_up_sandbox_packages() { :; }
  set_up_sandbox_profile() { :; }
  unset -f ask_postgres role_exists database_state finish_database
  unset -f install_sandbox_packages write_sandbox_profile
  install_release() { mkdir --parents "$release"; }
  as_owner() {
    if [[ $1 == tar || $1 == "$repository/scripts/fetch-meaning-model.sh" ]]; then
      "$@"
      return
    fi
    case "$4 ${5:-}" in
      'rev-parse HEAD') cat "$TEST_STATE/commit" ;;
      "show $commit:deploy/praho/"*) cat "$TEST_STATE/${5##*/}" ;;
      'status --porcelain') ;;
      *) command_not_found_handle "$@" ;;
    esac
  }
  # A step can hide a command that fails, so the test reads this file after each play.
  command_not_found_handle() {
    echo "not a stand-in: $*" >>"$TEST_STATE/refused"
    return 127
  }

  for name in $(compgen -v | grep '^[a-z]'); do
    if [[ ${!name:-} == /* && ${!name:-} != "$TEST_ROOT"/* ]] || [[ ${!name:-} == *..* ]]; then
      echo "$name is outside the temp folder" >>"$TEST_STATE/refused"
      exit 99
    fi
  done
  # A path written out in a function would not be moved. These change nothing.
  written_out=$(declare -f | grep --only-matching --extended-regexp \
    '(^|[^A-Za-z0-9_}/.])/(bin|boot|dev|etc|home|lib|opt|root|run|srv|sys|tmp|usr|var)\b[^ ;"'"'"')]*' |
    grep --invert-match --extended-regexp \
      '^.(/var/lib/gengar-code(-copies)?|/dev/null|/usr/sbin/nologin|/var/run/postgresql|/usr/bin:/bin)$' || true)
  if [[ -n $written_out ]]; then
    echo "a function names a path itself: $written_out" >>"$TEST_STATE/refused"
    exit 99
  fi
  echo "$$" >"$TEST_STATE/play-pid"
  main
  exit
fi

if ((EUID == 0)); then
  echo "Run this without root." >&2
  exit 1
fi
# Nothing of the caller may change a result: its umask, locale, exported variables or functions.
umask 022
if [[ -z ${TEST_HERE_IS_CLEAN:-} ]]; then
  exec env --ignore-environment TEST_HERE_IS_CLEAN=yes PATH=/usr/bin:/bin \
    TMPDIR="${IDLEFLOW_TMP:-${TMPDIR:-/tmp}}" bash "${BASH_SOURCE[0]}"
fi
if [[ ! $TMPDIR =~ ^/[A-Za-z0-9/._+-]*$ || $TMPDIR == *..* ]]; then
  echo "TMPDIR must be an absolute path of plain characters." >&2
  exit 1
fi
# With a terminal there, rm asks before it deletes a file of mode 000.
exec </dev/null

test_folder=$(mktemp --directory "$TMPDIR/test-here.XXXXXX")
# A parent can hand this bit down, and it would show in every mode.
chmod g-s "$test_folder"
# Some checks take the right to write away.
trap 'chmod --recursive u+rwX "$test_folder"; rm --recursive "$test_folder"' EXIT
stand_ins=$test_folder/commands
# use_folder path: the machine of the plays and what they leave are below it.
use_folder() {
  test_folder=$1
  root=$test_folder/root
  state=$test_folder/state
  output=$test_folder/output
  log=$state/log
}
use_folder "$test_folder"

check() {
  local description=$1
  shift
  if "$@"; then
    echo "ok: $description"
    return
  fi
  echo "FAILED: $description" >&2
  if [[ -f $output ]]; then sed 's/^/   output: /' "$output" >&2; fi
  if [[ -f $log ]]; then sed 's/^/   ran: /' "$log" >&2; fi
  exit 1
}
refuses() { ! "$@" >/dev/null 2>&1; }

echo "== the unit of the code helper"
unit=$directory/gengar-code.service
settings_of() { grep --invert-match --extended-regexp '^(#|$|\[)' "$1"; }
# has line [line]: these are all the lines of that key.
has() { [[ $(settings_of "$unit" | grep "^${1%%=*}=") == "$(printf '%s\n' "$@")" ]]; }
check "it has its own user" has User=gengar-code
check "and group" has Group=gengar-code
check "it runs the helper's code" has WorkingDirectory=/opt/gengar/current/code-helper
check "with Node" has 'ExecStart=/usr/bin/node src/main.ts'
check "its runtime folder has its name" has RuntimeDirectory=gengar-code
check "and is closed to others" has RuntimeDirectoryMode=0750
check "its state folder has its name" has StateDirectory=gengar-code
check "and is closed to all others" has StateDirectoryMode=0700
check "it can write to the copies folder alone" has ReadWritePaths=/var/lib/gengar-code-copies
check "it is given both login files and the live branches" has \
  LoadCredential=login-personal:/etc/gengar-code/login-personal \
  LoadCredential=login-work:/etc/gengar-code/login-work \
  LoadCredential=live-branches:/etc/gengar-code/live-branches
# CREDENTIALS_DIRECTORY, the fourth setting it needs, comes from systemd.
check "it has the helper's settings" has \
  Environment=GENGAR_CODE_LISTEN_PATH=/run/gengar-code/helper.sock \
  Environment=GENGAR_CODE_STATE_DIRECTORY=/var/lib/gengar-code \
  Environment=GENGAR_CODE_COPIES_DIRECTORY=/var/lib/gengar-code-copies
check "its files are closed to others" has UMask=0027
check "a crash writes no login to a file" has LimitCORE=1
check "one file is at most just over one copy" has LimitFSIZE=1100M
check "its memory is limited" has MemoryMax=1536M
check "its processes are limited" has TasksMax=128
check "a git that runs out of memory does not stop it" has OOMPolicy=continue
check "it comes back after a failure" has Restart=on-failure
check "it takes over no setting that changes Node's connections" has \
  'UnsetEnvironment=NODE_OPTIONS NODE_USE_ENV_PROXY NODE_TLS_REJECT_UNAUTHORIZED NODE_EXTRA_CA_CERTS NODE_DEBUG'
names_proxy() { settings_of "$unit" | grep --invert-match '^UnsetEnvironment=' | grep --ignore-case proxy; }
check "it names no proxy" refuses names_proxy
check "it reads no settings file" refuses grep '^EnvironmentFile=' "$unit"
names_other_unit() { settings_of "$unit" | grep --extended-regexp 'gengar\.service|\.socket|^Sockets='; }
check "it is tied to neither the server's unit nor a socket unit" refuses names_other_unit
check "there is no socket unit" [ ! -e "$directory/gengar-code.socket" ]
# missing_protections keys: every line of the server's service but those of the keys, which are its own,
# so that a new protection counts.
missing_protections() {
  settings_of "$directory/gengar.service" |
    grep --invert-match --extended-regexp "^($1)=" |
    grep --invert-match --line-regexp --fixed-strings --file "$unit"
}
check "it has every protection of the server's unit" [ -z "$(missing_protections \
  'Description|After|User|Group|WorkingDirectory|Environment|EnvironmentFile|LoadCredential|StateDirectory|MemoryHigh|TasksMax|LimitFSIZE|UMask')" ]
for line in ProtectKernelTunables=yes ProtectKernelLogs=yes ProtectHostname=yes RestrictNamespaces=yes \
  SystemCallArchitectures=native; do
  check "and one of its own, $line" has "$line"
done
# systemd looks for the program of ExecStart=, and Node may be elsewhere here.
mkdir "$test_folder/unit"
sed 's|^ExecStart=/usr/bin/node|ExecStart=/usr/bin/env node|' "$unit" >"$test_folder/unit/gengar-code.service"
check "systemd finds no fault in it" \
  systemd-analyze verify --recursive-errors=no "$test_folder/unit/gengar-code.service"

echo "== the units of the meaning model"
unit=$directory/gengar-meaning.socket
meaning_socket=/run/gengar-meaning/embed.sock
check "one socket is handed over, as the process demands" [ \
  "$(settings_of "$unit" | grep '^Listen')" = "ListenStream=$meaning_socket" ]
check "the server's group may connect" has SocketGroup=gengar
check "and nobody else" has SocketMode=0660
# With the default mode of its folder, 0755, gengar can reach it.
check "its folder is not closed to gengar" refuses grep '^DirectoryMode=' "$unit"
check "it opens at boot" has WantedBy=sockets.target
unit=$directory/gengar-meaning.service
real_revision=$(sed --quiet 's/^revision //p' "$directory/meaning-model-files.txt")
model_variable=GENGAR_MEANING_MODEL_DIRECTORY
check "its one setting is the folder of the revision in the list" has \
  "Environment=$model_variable=/usr/local/share/gengar-meaning-model/$real_revision"
check "which is the one that the process reads" grep --quiet --fixed-strings "process.env.$model_variable" \
  "$directory/../../meaning/src/run.ts"
for line in DynamicUser=yes WorkingDirectory=/opt/gengar/current/meaning 'ExecStart=/usr/bin/node src/main.ts' \
  MemoryMax=1G MemorySwapMax=0 TasksMax=32 LimitCORE=1 LimitFSIZE=1 PrivateNetwork=yes RestrictAddressFamilies=none \
  ProtectSystem=strict ProtectHome=yes NoNewPrivileges=yes CapabilityBoundingSet= \
  Restart=no StartLimitIntervalSec=300 StartLimitBurst=5 \
  ProtectKernelTunables=yes ProtectKernelLogs=yes ProtectHostname=yes RestrictNamespaces=yes \
  SystemCallArchitectures=native SystemCallErrorNumber=EPERM; do
  check "the service has $line" has "$line"
done
# The first line decides whether the filter allows or denies, so their order counts.
check "it allows the calls of a usual service without those that lead out another way" has \
  SystemCallFilter=@system-service 'SystemCallFilter=~@aio @keyring socketpair'
check "it runs the main file of the process" [ -f "$directory/../../meaning/src/main.ts" ]
check "it has every other protection of the server's unit" [ -z "$(missing_protections \
  'Description|After|Wants|User|Group|WorkingDirectory|Restart|RestartSec|Environment|EnvironmentFile|LoadCredential|StateDirectory|StateDirectoryMode|MemoryHigh|MemoryMax|MemorySwapMax|TasksMax|OOMPolicy|LimitFSIZE|RestrictAddressFamilies|WantedBy')" ]
# Those that have another value here, such as a limit, must be there too.
missing_keys() {
  settings_of "$directory/gengar.service" | cut --delimiter = --fields 1 | sort --unique |
    grep --invert-match --line-regexp --extended-regexp \
      'After|Wants|User|Group|RestartSec|EnvironmentFile|LoadCredential|StateDirectory|StateDirectoryMode|MemoryHigh|OOMPolicy|WantedBy' |
    grep --invert-match --line-regexp --fixed-strings --file <(settings_of "$unit" | cut --delimiter = --fields 1)
}
check "it sets every limit that the server's unit sets" [ -z "$(missing_keys)" ]
check "it is given no login and no folder to write to" refuses \
  grep --extended-regexp '^(EnvironmentFile|LoadCredential|ReadWritePaths|StateDirectory|User|Group)' "$unit"
check "only a connection starts it" refuses grep '^\[Install\]' "$unit"
cp "$directory/gengar-meaning.socket" "$test_folder/unit"
sed 's|^ExecStart=/usr/bin/node|ExecStart=/usr/bin/env node|' "$unit" >"$test_folder/unit/gengar-meaning.service"
check "systemd finds no fault in the two" systemd-analyze verify --recursive-errors=no \
  "$test_folder/unit/gengar-meaning.socket" "$test_folder/unit/gengar-meaning.service"

echo "== the units of the backup"
unit=$directory/gengar-backup.timer
check "it runs once a night" [ "$(settings_of "$unit" | grep '^On')" = 'OnCalendar=*-*-* 02:40' ]
check "and after a night when the machine was off" has Persistent=true
check "it starts the nightly backup" has Unit=gengar-backup@nightly.service
check "it runs at boot" has WantedBy=timers.target
unit=$directory/gengar-backup@.service
for line in Type=oneshot 'ExecStart=/usr/local/sbin/gengar-backup %i' LimitCORE=1 \
  'CapabilityBoundingSet=CAP_SETUID CAP_SETGID' ReadWritePaths=/var/lib/gengar-backups PrivateNetwork=yes \
  RestrictAddressFamilies=AF_UNIX NoNewPrivileges=yes ProtectSystem=strict ProtectHome=yes UMask=0077; do
  check "it has $line" has "$line"
done
check "it has every protection of the server's unit" [ -z "$(missing_protections \
  'Description|After|Wants|StartLimit.*|User|Group|WorkingDirectory|ExecStart|Restart|RestartSec|TimeoutStopSec|Environment|EnvironmentFile|LoadCredential|StateDirectory.*|Memory.*|TasksMax|OOMPolicy|LimitFSIZE|CapabilityBoundingSet|RestrictAddressFamilies|WantedBy')" ]
# systemd looks for the program of ExecStart=, which only the setup installs.
sed 's|^ExecStart=.*|ExecStart=/usr/bin/env true|' "$unit" >"$test_folder/unit/gengar-backup@nightly.service"
cp "$directory/gengar-backup.timer" "$test_folder/unit"
check "systemd finds no fault in the two" systemd-analyze verify --recursive-errors=no \
  "$test_folder/unit/gengar-backup.timer" "$test_folder/unit/gengar-backup@nightly.service"

echo "== the program of the backup"
backups=$test_folder/backups
mkdir "$backups"
# back_up why [name=value]: the program with stand-ins for the database and the disk. A name says what
# goes wrong.
back_up() {
  status=0
  (
    # shellcheck source=deploy/praho/gengar-backup.sh
    source "$directory/gengar-backup.sh"
    # shellcheck disable=SC2034 # the program reads them
    folder=$backups state_file=$backups/last-good
    stand_in_size=5000000 stand_in_free=9000000000 broken=''
    [[ $# == 1 ]] || declare "$2"
    # The size the database tells fits, and what is written passes the 4,882 bytes that may be used.
    if [[ $broken == large ]]; then stand_in_size=1000 stand_in_free=1000005000; fi
    as_gengar() {
      [[ $1 != "$broken" ]] || {
        # As much as a run writes that ends in the middle.
        echo half
        return 1
      }
      case $1 in
        psql) echo "$stand_in_size" ;;
        pg_dump)
          [[ $broken != large ]] || head --bytes 9000 /dev/zero
          echo "a dump of ${*: -1}"
          ;;
        pg_restore)
          content=$(cat)
          if [[ $2 == --list ]]; then
            [[ $content != *gengar* || $broken == chats ]] || printf '1; TABLE DATA public %s gengar\n' chats messages
            [[ $content != old ]] || printf '1; TABLE DATA public %s gengar\n' chats messages
          else
            [[ $content == 'a dump of gengar' ]]
          fi
          ;;
        *) return 127 ;;
      esac
    }
    free_bytes() { echo "$stand_in_free"; }
    main "$1"
  ) >"$output" 2>&1 || status=$?
}
backup_files() { (cd "$backups" && find . -name '*.dump' -printf '%f\n' | sort); }
hidden_files() { find "$backups" -name '.unfinished*'; }
backups_say() { grep --quiet --fixed-strings -- "$1" "$output"; }
back_up nightly
check "a backup ends well" [ "$status" = 0 ]
check "there is one file" [ "$(backup_files | wc --lines)" = 1 ]
check "named after why and when" grep --quiet --extended-regexp '^nightly-[0-9]{8}T[0-9]{6}Z\.dump$' <(backup_files)
check "with the dump in it" [ "$(cat "$backups"/nightly-*.dump)" = 'a dump of gengar' ]
check "only its owner can read it" [ "$(stat --format %a "$backups"/nightly-*.dump)" = 600 ]
check "the group can read the time of the last good one" [ "$(stat --format %a "$backups/last-good")" = 640 ]
check "which is a time" grep --quiet --extended-regexp '^[0-9]{4}(-[0-9]{2}){2}T[0-9]{2}(:[0-9]{2}){2}Z$' "$backups/last-good"
rm "$backups"/*.dump
for day in {10..24}; do echo old >"$backups/nightly-202601${day}T024000Z.dump"; done
for day in 10 11 12; do echo old >"$backups/setup-202601${day}T120000Z.dump"; done
echo earlier >"$backups/last-good"
files_before=$(backup_files)
# failed_backup what-it-says name=value
failed_backup() {
  back_up nightly "$2"
  [[ $status == 1 ]] && backups_say "$1" && [[ $(backup_files) == "$files_before" ]] &&
    [[ $(<"$backups/last-good") == earlier ]] && [[ -z $(hidden_files) ]]
}
check "a dump that fails costs no older one" failed_backup "pg_dump failed" broken=pg_dump
check "nor does one that cannot be read back" failed_backup "cannot be read back" broken=pg_restore
check "nor a database that does not answer" failed_backup "does not answer" broken=psql
check "nor a disk that is too full" failed_backup "1004 MB free, and 1005 MB are needed" stand_in_free=1004999999
check "nor a dump larger than the database said, which ends before the disk is full" \
  failed_backup "pg_dump failed" broken=large
check "nor a size that is no number" failed_backup "does not tell its size" stand_in_size=x
check "nor one without the chats, which the one before has" failed_backup "the chats or their messages are missing" broken=chats
echo old >"$backups/nightly-20990101T024000Z.dump"
files_before=$(backup_files)
check "nor one made while the clock is behind" failed_backup "nightly-20990101T024000Z.dump is from later than now" broken=none
rm "$backups/nightly-20990101T024000Z.dump"
echo half >"$backups/.unfinished.killed"
back_up nightly
check "a good one keeps the newest 14 of the night" [ "$(backup_files | grep --count nightly)" = 14 ]
check "without the oldest" refuses grep 'nightly-2026011[01]' <(backup_files)
check "and with the next" grep --quiet nightly-20260112 <(backup_files)
check "it leaves those of the setup" [ "$(backup_files | grep --count setup)" = 3 ]
check "and takes away what a killed run left" [ -z "$(hidden_files)" ]
back_up setup
check "one of the setup keeps the newest 3 of its kind" [ "$(backup_files | grep setup | head --lines 1)" = setup-20260111T120000Z.dump ]
check "and leaves the nightly ones" [ "$(backup_files | grep --count nightly)" = 14 ]
echo earlier >"$backups/last-good"
# Two of one second would have the same name.
rm "$backups"/*.dump
back_up setup
check "it does not pass for one of the night" grep --quiet earlier "$backups/last-good"
back_up nightly
check "which that one does" refuses grep --quiet earlier "$backups/last-good"
rm "$backups"/*.dump
exec {other_backup}>"$backups/.lock"
flock "$other_backup"
back_up nightly &
waiting=$!
sleep 1
check "while another backup runs, it writes nothing" [ -z "$(backup_files)$(hidden_files)" ]
flock --unlock "$other_backup"
exec {other_backup}>&-
wait "$waiting"
check "and is made after that" [ "$(backup_files | wc --lines)" = 1 ]
rm "$backups/last-good" "$backups"/*.dump
back_up setup
check "the first one of all tells its time" [ -s "$backups/last-good" ]
back_up often
check "it makes none without a known reason" [ "$status" = 1 ]

# The stand-ins of all commands, one program under many names. They keep users, groups, owners and
# services as files in $TEST_STATE.
mkdir "$stand_ins"
cat >"$stand_ins/stand-in" <<'STAND_IN'
#!/bin/bash
set -euo pipefail
PATH=/usr/bin:/bin
name=${0##*/}
last=${*: -1}

refuse() {
  echo "refused: $name: $1" >>"$TEST_STATE/refused"
  exit 99
}
need_path_below_root() {
  if [[ $1 != "$TEST_ROOT"/* || $1 == *..* ]]; then refuse "$1"; fi
}
# is_above_this pid: whether that process started this one, itself or through others. Leaves those
# others in $between.
is_above_this() {
  local pid=$$ field value
  between=()
  while ((pid > 1)); do
    while read -r field value; do
      if [[ $field == PPid: ]]; then pid=$value; fi
    done <"/proc/$pid/status"
    # With the 0: in a trap, a bare return gives the status from before the trap.
    if [[ $pid == "$1" ]]; then return 0; fi
    between+=("$pid")
  done
  return 1
}
note() {
  echo "$name $*" | sed "s|$TEST_ROOT||g" >>"$TEST_STATE/log"
  trap after_change EXIT
}
has_code_lines() { grep --quiet GENGAR_CODE_ "$TEST_ROOT/etc/gengar/settings.env" 2>/dev/null; }
# The server never runs without the code tools while a copy is on disk. A crash can restart it at any
# time, so what it would read then counts too.
after_change() {
  local copies=$TEST_ROOT/var/lib/gengar-code-copies
  if [[ $(unit_state gengar) == active && -n $(find "$copies" -mindepth 1 -print -quit 2>/dev/null) ]] &&
    { [[ ! -e $TEST_STATE/server-has-tools ]] || ! has_code_lines; }; then
    echo "after \"$(tail --lines 1 "$TEST_STATE/log")\" the server runs without the code tools beside a copy" \
      >>"$TEST_STATE/refused"
  fi
  if [[ -e $TEST_STATE/stop-after && $(wc --lines <"$TEST_STATE/log") == "$(<"$TEST_STATE/stop-after")" ]]; then
    local play
    play=$(<"$TEST_STATE/play-pid")
    is_above_this "$play" || refuse "to end $play, which did not start this command"
    # The script that downloads would go on without the play.
    kill -KILL "$play" "${between[@]}"
  fi
}
groups_of() {
  echo "$1"
  grep --files-with-matches --line-regexp --recursive "$1" "$TEST_STATE/groups" | sed 's|.*/||' || true
}
has_unit_file() {
  local file=$1
  [[ $file == *.* ]] || file=$file.service
  # A unit with a word after the @ comes from the file without it.
  if [[ $file == *@*.service ]]; then file=${file%%@*}@.service; fi
  [[ -f $TEST_ROOT/etc/systemd/system/$file ]]
}
unit_state() { cat "$TEST_STATE/services/$1" 2>/dev/null || echo inactive; }
start_unit() {
  echo active >"$TEST_STATE/services/$1"
  if [[ -e $TEST_STATE/fails-$1 ]]; then echo activating >"$TEST_STATE/services/$1"; fi
  if [[ $1 == gengar ]]; then
    rm --force "$TEST_STATE/server-has-tools" "$TEST_STATE/server-in-group"
    if has_code_lines; then : >"$TEST_STATE/server-has-tools"; fi
    if groups_of gengar | grep --quiet gengar-code; then : >"$TEST_STATE/server-in-group"; fi
    return
  fi
  stop_helper_socket
  if [[ -e $TEST_STATE/fails-gengar-code || -e $TEST_STATE/no-socket ]]; then return; fi
  mkdir "$TEST_ROOT/run/gengar-code"
  /usr/bin/python3 -c 'import os, stat, sys; os.mknod(sys.argv[1], stat.S_IFSOCK | 0o660)' \
    "$TEST_ROOT/run/gengar-code/helper.sock"
  mkdir --parents "$TEST_ROOT/var/lib/gengar-code" \
    "$TEST_ROOT/var/lib/gengar-code-copies/repos/example-owner/notes"
  echo text >"$TEST_ROOT/var/lib/gengar-code-copies/repos/example-owner/notes/file"
}
# As systemd: it opens no socket for a service that runs, and leaves the socket's file when it closes.
open_meaning_socket() {
  [[ ! -e $TEST_STATE/refuses-gengar-meaning.socket ]] || exit 1
  [[ $(unit_state gengar-meaning.service) != active ]] || exit 1
  echo active >"$TEST_STATE/services/gengar-meaning.socket"
  mkdir --parents "$TEST_ROOT/run/gengar-meaning"
  : >"$TEST_ROOT/run/gengar-meaning/embed.sock"
}
stop_helper_socket() {
  [[ ! -d $TEST_ROOT/run/gengar-code ]] || rm --recursive "$TEST_ROOT/run/gengar-code"
}

case $name in
  chmod | ln | mkdir | mktemp | mv | rm | rmdir | touch)
    if [[ "$name $*" == 'mktemp --directory' ]]; then set -- --directory "${TMPDIR:-/tmp}/tmp.XXXXXX"; fi
    [[ ${*: -1} == /* ]] || refuse "$*"
    for argument in "$@"; do
      if [[ $argument =~ ^(-.*|[0-7]{3})$ ]]; then continue; fi
      need_path_below_root "$argument"
    done
    note "$@"
    "$name" "$@"
    ;;
  find)
    need_path_below_root "$1"
    if [[ $last == -delete || $last == + ]]; then note "$@"; fi
    find "$@"
    ;;
  sed)
    if [[ " $* " == *" --in-place "* ]]; then
      need_path_below_root "$last"
      note --in-place "$last"
    fi
    sed "$@"
    ;;
  install)
    if [[ "$1 $2 $3 $4 $5 $6 $7" == '--owner root --group root --mode 600 /dev/null' && $# == 8 ]]; then
      need_path_below_root "$last"
      note "$@"
      install --mode 600 /dev/null "$last"
      exit
    fi
    [[ "$1 $2 $4 $6" == '--directory --owner --group --mode' && $# == 8 ]] || refuse "$*"
    need_path_below_root "$last"
    note "$@"
    install --directory --mode "$7" "$8"
    echo "$3:$5" >"$TEST_STATE/owners/${8//\//,}"
    ;;
  stat)
    [[ $1 == --format && $# == 3 ]] || refuse "$*"
    need_path_below_root "$3"
    mode=$(stat --format %a "$3" 2>/dev/null) || exit 1
    owner=$(cat "$TEST_STATE/owners/${3//\//,}" 2>/dev/null || echo root:root)
    format=${2//%U/${owner%:*}}
    format=${format//%G/${owner#*:}}
    echo "${format//%a/$mode}"
    ;;
  id)
    [[ -e $TEST_STATE/users/$last ]] || exit 1
    if [[ $# == 3 ]]; then groups_of "$last" | paste --serial --delimiters ' '; fi
    ;;
  getent)
    if [[ $1 == passwd ]]; then
      [[ -e $TEST_STATE/users/$2 ]] || exit 2
      echo "$2:x:999:999::$(<"$TEST_STATE/users/$2"):/usr/sbin/nologin"
    else
      [[ -e $TEST_STATE/groups/$2 ]] || exit 2
    fi
    ;;
  useradd)
    note "$@"
    [[ "$1 $2 $3 $5" == '--system --user-group --home-dir --shell' && $# == 7 ]] || refuse "$*"
    [[ ! -e $TEST_STATE/groups/$last ]] || exit 9
    echo "$4" >"$TEST_STATE/users/$last"
    : >"$TEST_STATE/groups/$last"
    ;;
  usermod)
    note "$@"
    [[ "$1 $2" == '--append --groups' && -e $TEST_STATE/groups/$3 && $# == 4 ]] || refuse "$*"
    echo "$4" >>"$TEST_STATE/groups/$3"
    ;;
  gpasswd)
    note "$@"
    [[ $1 == --delete && $# == 3 ]] || refuse "$*"
    sed --in-place "/^$2\$/d" "$TEST_STATE/groups/$3"
    ;;
  userdel)
    note "$@"
    rm "$TEST_STATE/users/$last"
    # As the real one: the user's own group goes too, unless it has another member.
    [[ -s $TEST_STATE/groups/$last ]] || rm "$TEST_STATE/groups/$last"
    ;;
  groupdel)
    note "$@"
    rm "$TEST_STATE/groups/$last"
    ;;
  chown)
    [[ $# == 2 ]] || refuse "$*"
    need_path_below_root "$2"
    note "$@"
    echo "$1:$1" >"$TEST_STATE/owners/${2//\//,}"
    ;;
  tar)
    if [[ "$1 $2 $last" == '--create --directory .' && $# == 4 ]]; then
      need_path_below_root "$3"
      tar "$@"
      exit
    fi
    [[ "${*:1:5}" == '--extract --no-same-owner --no-same-permissions --no-recursion --directory' ]] || refuse "$*"
    need_path_below_root "$6"
    # The names of files to take. Without one it takes all.
    for argument in "${@:7}"; do
      if [[ $argument != ./* || $argument == *..* ]]; then refuse "$argument"; fi
    done
    note "$@"
    tar "$@"
    # As it ends when the disk is full.
    [[ ! -e $TEST_STATE/disk-is-full ]] || exit 2
    ;;
  runuser)
    # The one question to the database, and only as gengar.
    if [[ "${*:1:10}" == '-u gengar -- psql --no-psqlrc --tuples-only --no-align --dbname gengar --command' &&
      $# == 11 && $last == 'select extversion, nspname from pg_extension '* ]]; then
      # What the owner of the database can make psql print.
      printf '\033[2Kplanted by the database\n' >&2
      cat "$TEST_STATE/vector"
      exit
    fi
    [[ $1 == -u && $3 == -- && ($4 == mkdir || $4 == test) ]] || refuse "$*"
    exec "${0%/*}/$4" "${@:5}"
    ;;
  curl)
    if [[ $last == https://huggingface.co/*/resolve/* ]]; then
      while [[ $1 != --output ]]; do shift; done
      need_path_below_root "$2"
      path=${last#*/resolve/*/}
      note "$path"
      # The name of a file here is what goes wrong, and its text the download it happens to.
      if [[ $(cat "$TEST_STATE/download-fails" 2>/dev/null) == "$path" ]]; then exit 22; fi
      if [[ $(cat "$TEST_STATE/download-is-missing" 2>/dev/null) == "$path" ]]; then exit; fi
      text="invented $path"
      if [[ $(cat "$TEST_STATE/download-is-wrong" 2>/dev/null) == "$path" ]]; then text=other; fi
      # Closed to others, so that the mode of the installed file is the work of the setup.
      umask 077
      echo "$text" >"$2"
      exit
    fi
    status=000
    if [[ $(unit_state gengar) == active ]]; then status=401; fi
    note "answered $status"
    echo "$status"
    ;;
  sleep)
    if [[ -e $TEST_STATE/ends-soon-gengar-code ]]; then echo activating >"$TEST_STATE/services/gengar-code"; fi
    ;;
  systemctl)
    # For a unit without a file it ends as systemd 255 does.
    case $1 in
      show) unit_state "$2" ;;
      list-units) cat "$TEST_STATE/running-backup" 2>/dev/null || true ;;
      is-active)
        [[ $(unit_state "$last") != active ]] || exit 0
        if has_unit_file "$last"; then exit 3; else exit 4; fi
        ;;
      is-enabled)
        has_unit_file "$last" || exit 4
        [[ -e $TEST_STATE/enabled-$last ]]
        ;;
      *)
        note "$@"
        case $1 in
          daemon-reload) ;;
          # Also for a unit that is only not loaded.
          reset-failed) [[ $(unit_state "$last") != inactive ]] ;;
          restart)
            has_unit_file "$last" || exit 5
            [[ ! -e $TEST_STATE/refuses-$last ]] || exit 1
            start_unit "$last"
            ;;
          start)
            has_unit_file "$last" || exit 5
            case $last in
              gengar-meaning.socket) open_meaning_socket ;;
              gengar-backup.timer) echo active >"$TEST_STATE/services/$last" ;;
              gengar-backup@setup.service)
                [[ -d $TEST_ROOT/var/lib/gengar-backups && -x $TEST_ROOT/usr/local/sbin/gengar-backup ]] || exit 1
                [[ ! -e $TEST_STATE/fails-gengar-backup ]] || exit 1
                ;;
              *) refuse "$*" ;;
            esac
            ;;
          try-restart)
            has_unit_file "$last" || exit 5
            [[ $last != gengar-backup.timer ]] || exit 0
            if [[ $(unit_state "$last") != inactive ]]; then start_unit "$last"; fi
            ;;
          stop)
            has_unit_file "$last" || [[ $(unit_state "$last") != inactive ]] || exit 5
            [[ ! -e $TEST_STATE/refuses-stop-$last ]] || exit 1
            [[ ! -e $TEST_STATE/goes-on-after-stop-$last ]] || exit 0
            rm --force "$TEST_STATE/services/$last"
            if [[ $last == 'gengar-backup@*.service' ]]; then rm --force "$TEST_STATE/running-backup"; fi
            if [[ $last == gengar-code ]]; then stop_helper_socket; fi
            # A client that waits at the open socket starts it again.
            if [[ $last == gengar-meaning.service && $(unit_state gengar-meaning.socket) == active ]]; then
              echo active >"$TEST_STATE/services/$last"
            fi
            ;;
          enable)
            has_unit_file "$last" || exit 1
            : >"$TEST_STATE/enabled-$last"
            ;;
          disable)
            has_unit_file "$last" || exit 1
            [[ ! -e $TEST_STATE/refuses-disable-$last ]] || exit 1
            rm "$TEST_STATE/enabled-$last"
            ;;
          *) refuse "$*" ;;
        esac
        ;;
    esac
    ;;
  *) refuse "$*" ;;
esac
STAND_IN
chmod 755 "$stand_ins/stand-in"
stand_in_names=(chmod chown curl find getent gpasswd groupdel id install ln mkdir mktemp mv rm rmdir runuser sed
  sleep stat systemctl tar touch userdel useradd usermod)
for name in "${stand_in_names[@]}"; do ln --symbolic stand-in "$stand_ins/$name"; done
# These only read.
for name in bash cat cut date dirname flock grep head ls readlink realpath sha256sum test; do
  ln --symbolic "$(type -P "$name")" "$stand_ins/$name"
done

# with_stand_ins command: it has nothing of this shell's environment.
with_stand_ins() {
  env --ignore-environment PATH="$stand_ins" TEST_ROOT="$root" TEST_STATE="$state" "$@"
}

# set_owner user:group path
set_owner() { echo "$1" >"$state/owners/${2//\//,}"; }

delete_machine() {
  if [[ -d $root ]]; then
    chmod --recursive u+rwX "$root"
    rm --recursive "$root" "$state"
  fi
}
# An invented list, with the files that the stand-in for curl gives.
model_paths=(onnx/model_quantized.onnx tokenizer.json config.json tokenizer_config.json)
model_revision=0123456789012345678901234567890123456789
model_list=$test_folder/model-list
{
  echo "revision $model_revision"
  for path in "${model_paths[@]}"; do
    hash=$(echo "invented $path" | sha256sum)
    echo "${hash%% *}  $path"
  done
} >"$model_list"
models=/usr/local/share/gengar-meaning-model
# add_model_files folder
add_model_files() {
  local path
  mkdir --parents "$1/onnx"
  for path in "${model_paths[@]}"; do echo "invented $path" >"$1/$path"; done
}
# A machine as Ubuntu leaves it, with the key file of the server, the extension vector and the files
# of the meaning model, so that only the plays about those download them.
new_machine() {
  delete_machine
  mkdir --parents "$root"/etc/{gengar,systemd/system,apparmor.d} "$root"/{opt,run,tmp,var/lib,usr/local/sbin} \
    "$root"/checkout/{scripts,deploy/praho} \
    "$state"/{users,groups,owners,services}
  install --mode 600 /dev/null "$root/etc/gengar/api-key"
  set_owner owner:owner "$root/checkout"
  echo commit-1 >"$state/commit"
  cp "$directory"/gengar{,-code,-meaning}.service "$directory/gengar-meaning.socket" "$state"
  cp "$directory"/gengar-backup{.sh,.timer,@.service} "$state"
  cp "$directory/../../scripts/fetch-meaning-model.sh" "$root/checkout/scripts"
  cp "$model_list" "$root/checkout/deploy/praho/meaning-model-files.txt"
  cp "$model_list" "$state/meaning-model-files.txt"
  add_model_files "$root$models/$model_revision"
  echo '0.6.0|public' >"$state/vector"
  : >"$state/play-pid"
  : >"$log"
}
add_logins() {
  mkdir --parents "$root/etc/gengar-code"
  for name in login-personal login-work; do
    rm --force "$root/etc/gengar-code/$name"
    echo x >"$root/etc/gengar-code/$name"
    chmod 600 "$root/etc/gengar-code/$name"
  done
}

# play script [options]: leaves what it printed in $output, the commands in $log, its exit status in
# $status.
play() {
  : >"$log"
  status=0
  with_stand_ins TMPDIR="$root/tmp" "$stand_ins/bash" "$directory/test-here.sh" --play "$@" >"$output" 2>&1 || status=$?
  if [[ -e $state/refused ]]; then
    cat "$state/refused" >&2
    check "the play of $1 reached nothing outside and left no copy beside a server without the tools" false
  fi
}
options=(--public-url https://gengar.example.com
  --access-team-url https://example.cloudflareaccess.com
  --access-audience audience-1 --allowed-email owner@example.com)
setup() { play setup.sh "${options[@]}" "$@"; }
undo() { play undo.sh "$@"; }

says() { grep --quiet --fixed-strings -- "$1" "$output"; }
ran() { grep --quiet --line-regexp --fixed-strings -- "$1" "$log"; }
ended_well() { [[ $status == 0 ]]; }
# The starts and stops of gengar and the code helper, and the health checks, in order.
services_ran() {
  [[ $(grep --extended-regexp '^(curl|systemctl (restart|try-restart|stop|enable|disable)) ' "$log" |
    grep --invert-match --extended-regexp 'gengar-(meaning|backup)' | sed 's/ --quiet//') == "$(printf '%s\n' "$@")" ]]
}
no_restart_of_gengar() { ! grep --quiet --line-regexp 'systemctl restart gengar' "$log"; }
no_service_ran() {
  ! grep --extended-regexp '^systemctl (start|restart|try-restart|stop) ' "$log" | grep --quiet --invert-match gengar-backup
}
service_is() { [[ $(cat "$state/services/$1" 2>/dev/null || echo inactive) == "$2" ]]; }
starts_at_boot() { [[ -e $state/enabled-$1 ]]; }
settings_name_code() { grep --quiet --no-messages GENGAR_CODE "$root/etc/gengar/settings.env"; }
settings_name_model() { grep --quiet --no-messages GENGAR_MEANING "$root/etc/gengar/settings.env"; }
nothing_of_model() {
  ! settings_name_model && service_is gengar-meaning.socket inactive && service_is gengar-meaning.service inactive &&
    ! starts_at_boot gengar-meaning.socket && [[ -z $(find "$root" -name '*meaning*' -not -path "$root/checkout/*") ]]
}
model_is_set_up() {
  service_is gengar-meaning.socket active && service_is gengar-meaning.service inactive &&
    starts_at_boot gengar-meaning.socket && settings_name_model && [[ -e $root$meaning_socket ]] &&
    cmp "$state/gengar-meaning.socket" "$root/etc/systemd/system/gengar-meaning.socket" &&
    cmp "$state/gengar-meaning.service" "$root/etc/systemd/system/gengar-meaning.service"
}
backup_is_set_up() {
  service_is gengar-backup.timer active && starts_at_boot gengar-backup.timer &&
    cmp "$state/gengar-backup.sh" "$root/usr/local/sbin/gengar-backup" &&
    cmp "$state/gengar-backup.timer" "$root/etc/systemd/system/gengar-backup.timer" &&
    cmp "$state/gengar-backup@.service" "$root/etc/systemd/system/gengar-backup@.service" &&
    [[ $(<"$state/owners/${root//\//,},var,lib,gengar-backups") == root:gengar ]] &&
    [[ $(stat --format %a "$root/var/lib/gengar-backups") == 2710 ]]
}
no_backup_units() {
  service_is gengar-backup.timer inactive && ! starts_at_boot gengar-backup.timer &&
    [[ -z $(find "$root/etc" "$root/usr/local/sbin" -name '*backup*') ]]
}
machine() {
  (cd "$test_folder" && find root state -not -name log -not -name play-pid -printf '%p %m %s %T@ %l\n' | sort)
}

echo "== the stand-ins refuse"
new_machine
for call in 'rm /outside/file' 'touch file' "mv $root/opt /outside" "rm $root/../state" \
  'install --directory --owner a --group a --mode 700 /outside' \
  'install --owner root --group root --mode 600 /dev/null /outside' 'sed --in-place s/a/b/ /outside' \
  'find /outside -delete' 'stat --format %U /outside' 'systemctl reboot' 'runuser -u gengar -- psql' 'mktemp --directory' \
  'chown owner /outside' 'tar --create --directory /outside .' \
  'tar --extract --no-same-owner --no-same-permissions --no-recursion --directory /outside' \
  'curl --output /outside/file https://huggingface.co/model/resolve/revision/file' \
  'runuser -u postgres -- psql --no-psqlrc --tuples-only --no-align --dbname gengar --command select'; do
  read -ra words <<<"$call"
  check "$call" refuses with_stand_ins "$stand_ins/${words[0]}" "${words[@]:1}"
  check "and it is noted" [ -s "$state/refused" ]
  rm "$state/refused"
done
while read -r verb expected; do
  status=0
  with_stand_ins "$stand_ins/systemctl" "$verb" gengar || status=$?
  check "systemctl $verb of a unit without a file ends with $expected" [ "$status" = "$expected" ]
done <<'ANSWERS'
restart 5
try-restart 5
stop 5
enable 1
disable 1
reset-failed 1
is-active 4
is-enabled 4
ANSWERS
for name in sudo node npm apt-get psql docker apparmor_parser sysctl journalctl; do
  check "there is no $name in a play" [ ! -e "$stand_ins/$name" ]
done

echo "== no login files"
new_machine
setup
check "the setup ends well" ended_well
check "it says which file is missing" says "/etc/gengar-code/login-personal does not exist"
check "it makes no file for the live branches" [ ! -e "$root/etc/gengar-code" ]
check "in one line" [ "$(grep --count gengar-code "$output")" = 1 ]
check "the service runs" service_is gengar active
check "the settings have no code line" refuses settings_name_code
nothing_of_helper() {
  [[ ! -e $state/users/gengar-code && ! -e $state/groups/gengar-code ]] &&
    [[ -z $(find "$root" -not -path "$root/etc/gengar-code*" \( -name '*gengar-code*' -o -name 'helper*' \)) ]]
}
check "nothing of the code helper is there" nothing_of_helper
check "no command names it" refuses grep gengar-code "$log"
setup
check "a second run changes nothing" says "Nothing to change."

echo "== a login file that is not right"
wrong_login() {
  setup
  check "$1: the setup ends well" ended_well
  check "$1: it says so in one line" [ "$(grep --count gengar-code "$output")" = 1 ]
  check "$1: with the reason" says "$2"
  check "$1: nothing changes" says "Nothing to change."
  check "$1: nothing of the code helper is there" nothing_of_helper
}
add_logins
rm "$root/etc/gengar-code/login-work"
wrong_login "one is missing" "login-work does not exist"
add_logins
chmod 644 "$root/etc/gengar-code/login-work"
wrong_login "mode 644" "login-work must belong to root with mode 600"
# Without root nobody can open such a file, so this also shows that no login is opened.
chmod 000 "$root/etc/gengar-code/login-work"
wrong_login "mode 000" "login-work must belong to root with mode 600"
check "mode 000: there is no error" refuses says "ermission denied"
add_logins
set_owner gengar:gengar "$root/etc/gengar-code/login-personal"
wrong_login "another owner" "login-personal must belong to root with mode 600"
add_logins
set_owner root:root "$root/etc/gengar-code/login-personal"
echo example-owner/shop release >"$root/etc/gengar-code/live-branches"
chmod 644 "$root/etc/gengar-code/live-branches"
wrong_login "live branches of mode 644" "live-branches must belong to root with mode 600"

echo "== the dry run with both login files"
new_machine
add_logins
rm --recursive "$root$models"
before=$(machine)
setup --dry-run
check "it ends well" ended_well
check "it changes nothing" [ "$(machine)" = "$before" ]
check "it runs no command that changes anything" [ ! -s "$log" ]
sed --in-place "s|$root||g" "$output"
expected=(
  "would: create the Linux user gengar, with no password and no login shell"
  "would: make the folder /var/lib/gengar, owned by gengar, mode 700"
  "would: make the folder /var/lib/gengar/claude, as gengar"
  "would: make the folder /var/lib/gengar/work, as gengar"
  "would: make the folder /opt/gengar, owned by root, mode 755"
  "would: create the Linux user gengar-code, with no password and no login shell"
  "would: add gengar to the group gengar-code, which may ask the code helper and read its copies"
  "would: make the folder /var/lib/gengar-code-copies, owned by gengar-code, mode 750"
  "would: make the empty file /etc/gengar-code/live-branches, so the default branch of every repo is its live one"
  "would: write the service file /etc/systemd/system/gengar-code.service"
  "would: check as gengar that the database gengar has the extension vector 0.6.0 or newer"
  "would: make the folder $models, owned by root, mode 755"
  "would: download the files of the meaning model as owner, about 58 MB, and install them in $models/$model_revision"
  "would: make the folder /var/lib/gengar-backups, which only root can read"
  "would: write the program /usr/local/sbin/gengar-backup"
  "would: write the service file /etc/systemd/system/gengar-backup@.service"
  "would: write the timer file /etc/systemd/system/gengar-backup.timer"
  "would: make systemd read the files of the backup"
  "would: write the settings file /etc/gengar/settings.env:"
  "would: write the service file /etc/systemd/system/gengar.service"
  "would: write the socket file /etc/systemd/system/gengar-meaning.socket"
  "would: write the service file /etc/systemd/system/gengar-meaning.service"
  "would: start the timer of the nightly backup"
  "would: start that timer at every boot"
  "would: start the service with the current release and settings"
  "would: start the service at every boot"
  "would: open the socket of the meaning model, whose first connection starts it with the current release"
  "would: open the socket of the meaning model at every boot"
  "would: start the code helper with the current release"
  "would: start the code helper at every boot"
)
listed=$(grep '^would: ' "$output" | grep --invert-match commit-1)
check "it lists every change in order" [ "$listed" = "$(printf '%s\n' "${expected[@]}")" ]
check "with the socket in the settings" says "    GENGAR_CODE_SOCKET=/run/gengar-code/helper.sock"
check "and the copies folder" says "    GENGAR_CODE_COPIES_DIRECTORY=/var/lib/gengar-code-copies"

echo "== both login files"
add_model_files "$root$models/$model_revision"
setup
check "the setup ends well" ended_well
check "the user has its home and no shell" ran \
  "useradd --system --user-group --home-dir /var/lib/gengar-code --shell /usr/sbin/nologin gengar-code"
check "gengar is in its group" [ "$(<"$state/groups/gengar-code")" = gengar ]
check "the copies folder has its owner, group and mode" ran \
  "install --directory --owner gengar-code --group gengar-code --mode 750 /var/lib/gengar-code-copies"
live_branches=$root/etc/gengar-code/live-branches
check "the file of the live branches is made, empty and for root alone" \
  ran "install --owner root --group root --mode 600 /dev/null /etc/gengar-code/live-branches"
check "and is there" [ -f "$live_branches" -a ! -s "$live_branches" ]
check "the unit is the one of the commit" cmp "$state/gengar-code.service" \
  "$root/etc/systemd/system/gengar-code.service"
check "the settings have the two lines" [ "$(grep GENGAR_CODE "$root/etc/gengar/settings.env")" = \
  "GENGAR_CODE_SOCKET=$root/run/gengar-code/helper.sock"$'\n'"GENGAR_CODE_COPIES_DIRECTORY=$root/var/lib/gengar-code-copies" ]
check "the code helper starts after gengar answered" services_ran "systemctl restart gengar" \
  "curl answered 401" "systemctl enable gengar" "systemctl restart gengar-code" \
  "systemctl enable gengar-code"
no_marker() { [[ -z $(find "$root/opt/gengar" -name '*-needed') ]]; }
check "no marker is left" no_marker
setup
check "a second run changes nothing" says "Nothing to change."
check "and starts nothing" no_service_ran

only_helper_restarted() {
  ended_well && ran "systemctl restart gengar-code" && ! ran "systemctl restart gengar" &&
    ! ran "systemctl try-restart gengar" && ! ran "systemctl start gengar-meaning.socket" && no_marker
}

echo "== the copies folder is put right"
chmod 777 "$root/var/lib/gengar-code-copies"
setup
check "its mode" [ "$(stat --format %a "$root/var/lib/gengar-code-copies")" = 750 ]
set_owner gengar-code:gengar "$root/var/lib/gengar-code-copies"
setup
check "its group" ran \
  "install --directory --owner gengar-code --group gengar-code --mode 750 /var/lib/gengar-code-copies"
check "gengar goes on" refuses ran "systemctl restart gengar"
rm --recursive "$root/var/lib/gengar-code-copies"
setup
check "the code helper starts again when the folder was gone" only_helper_restarted

echo "== the file of the live branches"
echo example-owner/shop release >"$live_branches"
setup
check "one with lines is no change" says "Nothing to change."
check "and keeps them" [ "$(<"$live_branches")" = "example-owner/shop release" ]
rm "$live_branches"
setup
check "one that is gone is made again, and the code helper reads it" only_helper_restarted
check "empty" [ -f "$live_branches" -a ! -s "$live_branches" ]

echo "== the server stays when the helper fails"
new_machine_with_logins() {
  new_machine
  add_logins
}
# Kept after the first time and copied from then on, because each setup takes a while.
set_up_machine() {
  if [[ -d $test_folder/set-up ]]; then
    delete_machine
    cp --archive "$test_folder/set-up/." "$test_folder"
    return
  fi
  new_machine_with_logins
  setup
  check "a machine with the code helper" ended_well
  mkdir "$test_folder/set-up"
  cp --archive "$root" "$state" "$test_folder/set-up"
}
# helper_fails why
helper_fails() {
  check "$1: the setup ends with status 1" [ "$status" = 1 ]
  check "$1: it says where to look" says "journalctl -u gengar-code"
  check "$1: gengar runs" service_is gengar active
  check "$1: the marker of the server is gone" [ ! -e "$root/opt/gengar/restart-needed" ]
  check "$1: that of the code helper stays" [ -e "$root/opt/gengar/helper-restart-needed" ]
}
for failure in fails-gengar-code no-socket refuses-gengar-code ends-soon-gengar-code; do
  new_machine
  add_logins
  : >"$state/$failure"
  setup
  helper_fails "$failure"
  setup
  helper_fails "$failure, again"
  check "$failure, again: gengar is not restarted" refuses ran "systemctl restart gengar"
  rm "$state/$failure"
  setup
  check "$failure: the next run restarts only the code helper" only_helper_restarted
done

echo "== gengar does not answer"
new_machine
add_logins
: >"$state/fails-gengar"
setup
check "the setup ends with status 1" [ "$status" = 1 ]
check "the code helper is not started" refuses ran "systemctl restart gengar-code"
rm "$state/fails-gengar"
setup
check "the next run starts both" services_ran "systemctl restart gengar" "curl answered 401" \
  "systemctl enable gengar" "systemctl restart gengar-code" "systemctl enable gengar-code"

echo "== only the helper restarts"
set_up_machine
echo '# changed' >>"$state/gengar-code.service"
setup
check "after a change of its unit" only_helper_restarted
check "with the new unit" cmp "$state/gengar-code.service" "$root/etc/systemd/system/gengar-code.service"
# As a run leaves it that stopped after the restart of gengar.
touch "$root/opt/gengar/helper-restart-needed"
setup
check "after a run that stopped between the two" only_helper_restarted
echo activating >"$state/services/gengar-code"
setup
check "when it is not active" only_helper_restarted
rm "$root/run/gengar-code/helper.sock"
setup
check "when its socket is gone" only_helper_restarted

echo "== gengar is no longer in the group"
: >"$state/groups/gengar-code"
setup
check "it is added again" [ "$(<"$state/groups/gengar-code")" = gengar ]
check "and restarts, since a process keeps its groups" ran "systemctl restart gengar"

echo "== a new release"
for commit in commit-2 commit-3; do
  echo "$commit" >"$state/commit"
  setup
  check "$commit: gengar and then the code helper restart" services_ran "systemctl restart gengar" \
    "curl answered 401" "systemctl restart gengar-code"
done
line_of() { grep --line-number --line-regexp --fixed-strings -- "$1" "$log" | cut --delimiter : --fields 1; }
check "the oldest release goes after both restarts" [ \
  "$(line_of 'rm --recursive /opt/gengar/releases/commit-1')" -gt "$(line_of 'systemctl restart gengar-code')" ]
check "the one before stays" [ -d "$root/opt/gengar/releases/commit-2" ]
echo commit-4 >"$state/commit"
: >"$state/fails-gengar-code"
setup
check "no release goes when the code helper fails" [ -d "$root/opt/gengar/releases/commit-2" ]

echo "== the server's key file is not right"
set_up_machine
chmod 644 "$root/etc/gengar/api-key"
echo commit-2 >"$state/commit"
setup
check "nothing is restarted" no_service_ran
for marker in restart-needed helper-restart-needed meaning-restart-needed; do
  check "$marker stays" [ -e "$root/opt/gengar/$marker" ]
done

no_copy() { [[ -z $(find "$root/var/lib/gengar-code-copies" -mindepth 1 2>/dev/null) ]]; }
server_has_no_tools() { service_is gengar active && [[ ! -e $state/server-has-tools ]]; }
login_goes() { chmod 644 "$root/etc/gengar-code/login-work"; }

echo "== a login file goes"
for helper_state in active activating; do
  set_up_machine
  echo "$helper_state" >"$state/services/gengar-code"
  rm "$root/etc/gengar-code/login-personal"
  setup
  check "$helper_state: the setup ends well" ended_well
  check "$helper_state: it says why" says "/etc/gengar-code/login-personal does not exist"
  check "$helper_state: the code helper is stopped" service_is gengar-code inactive
  check "$helper_state: and no longer started at boot" refuses starts_at_boot gengar-code
  check "$helper_state: the settings have no code line" refuses settings_name_code
  check "$helper_state: gengar restarts with them" ran "systemctl restart gengar"
  check "$helper_state: no copy is left" no_copy
  setup
  check "$helper_state: a second run changes nothing" says "Nothing to change."
done
check "the folder of the copies is still right" [ "$(stat --format %a "$root/var/lib/gengar-code-copies")" = 750 ]
add_logins
setup
check "with the file back both start" services_ran "systemctl restart gengar" "curl answered 401" \
  "systemctl restart gengar-code" "systemctl enable gengar-code"

echo "== a user that must not be there"
new_machine
add_logins
echo /home/someone >"$state/users/gengar-code"
: >"$state/groups/gengar-code"
setup
check "another user of that name stops the setup" [ "$status" = 1 ]
check "it says why" says "there is another user named gengar-code already"
check "no service was touched" no_service_ran
undo
check "the undo leaves that user" [ -e "$state/users/gengar-code" -a -e "$state/groups/gengar-code" ]
for group in sudo docker lxd adm; do
  set_up_machine
  echo gengar-code >"$state/groups/$group"
  setup
  check "$group: the setup stops" [ "$status" = 1 ]
  check "$group: it says why" says "gengar-code is in the group $group"
done

echo "== setup, undo, setup"
set_up_machine
check "the setup restarts gengar" ran "systemctl restart gengar"
before=$(machine)
undo --code-helper --dry-run
check "a dry run of the undo changes nothing" [ "$(machine)" = "$before" ]
check "and runs no command that changes anything" [ ! -s "$log" ]
# As after a failed start.
touch "$root/opt/gengar/helper-restart-needed"
undo --code-helper
check "the undo ends well" ended_well
check "it does this and nothing else, in this order" [ "$(<"$log")" = "$(
  cat <<'STEPS'
systemctl stop gengar-code
systemctl disable --quiet gengar-code
find /var/lib/gengar-code-copies -mindepth 1 -delete
gpasswd --delete gengar gengar-code
sed --in-place /etc/gengar/settings.env
systemctl try-restart gengar
rm /etc/systemd/system/gengar-code.service
systemctl daemon-reload
rm --recursive /var/lib/gengar-code-copies
rm --recursive /var/lib/gengar-code
userdel gengar-code
rm /opt/gengar/helper-restart-needed
STEPS
)" ]
check "nothing of the code helper is left" nothing_of_helper
check "the settings have no code line" refuses settings_name_code
check "and all others" [ "$(wc --lines <"$root/etc/gengar/settings.env")" = 8 ]
kept_files="Kept: the login files and the file live-branches in"
check "it says the login files and the live branches are kept" says "$kept_files"
check "and what follows from that" says "While both login files exist, setup.sh sets the code helper up again."
for name in login-personal login-work live-branches; do
  check "$name is there" [ -e "$root/etc/gengar-code/$name" ]
done
check "gengar runs" service_is gengar active
undo --code-helper
check "a second undo changes nothing" says "Nothing to change."
setup
check "the setup after it restarts gengar and starts the code helper" services_ran \
  "systemctl restart gengar" "curl answered 401" "systemctl restart gengar-code" \
  "systemctl enable gengar-code"
check "gengar is in the group again" [ "$(<"$state/groups/gengar-code")" = gengar ]
echo someone >>"$state/groups/gengar-code"
undo --code-helper
check "a group with another member goes too" [ ! -e "$state/groups/gengar-code" ]

echo "== the whole undo"
set_up_machine
undo
check "it ends well" ended_well
check "nothing of the code helper is left" nothing_of_helper
check "the code helper stops before its release goes" [ "$(line_of 'systemctl stop gengar-code')" -lt \
  "$(line_of 'rm --recursive /opt/gengar')" ]
check "gengar is gone" [ ! -e "$root/opt/gengar" -a ! -e "$root/etc/systemd/system/gengar.service" ]
check "its data stays" [ -d "$root/var/lib/gengar/claude" ]
check "it says the login files and the live branches are kept" says "$kept_files"

# The stand-ins check after every single change that no copy lies beside a server without the tools.
echo "== a run that stops after any change"
setup_left_helper_out() {
  ended_well && server_has_no_tools && no_copy && service_is gengar-code inactive &&
    ! starts_at_boot gengar-code && ! settings_name_code && no_server_marker
}
no_server_marker() { [[ ! -e $root/opt/gengar/restart-needed ]]; }
# As the server was at its last start, when there was one.
server_is_apart() { [[ ! -e $state/server-has-tools && ! -e $state/server-in-group ]]; }
undo_took_first_helper_out() { ended_well && server_is_apart && nothing_of_helper && ! settings_name_code; }
undo_took_helper_out() { undo_took_first_helper_out && service_is gengar active; }
undo_took_all_out() { ended_well && nothing_of_helper && nothing_of_model && no_backup_units && [[ ! -e $root/opt/gengar ]] && service_is gengar inactive; }
setup_has_helper() {
  ended_well && no_marker && model_is_set_up && backup_is_set_up && service_is gengar active &&
    [[ -e $state/server-has-tools ]] &&
    service_is gengar-code active && starts_at_boot gengar-code && settings_name_code
}
# stops_anywhere prepare stopped_run next_run result: next_run repairs what stopped_run leaves
# after each of its changes.
stops_anywhere() {
  local prepare=$1 stopped_run=$2 next_run=$3 result=$4 stop_after=0
  while true; do
    stop_after=$((stop_after + 1))
    set_up_machine
    $prepare
    echo "$stop_after" >"$state/stop-after"
    $stopped_run
    rm "$state/stop-after"
    [[ $status == 137 ]] || break
    $next_run
    check "$stopped_run stops after change $stop_after, then $next_run" "$result"
  done
  check "$stopped_run: the whole run ends well" ended_well
  check "$stopped_run: it was stopped after each change" \
    [ "$stop_after" = "$(($(wc --lines <"$log") + 1))" ]
}
undo_helper() { undo --code-helper; }
# at_once call...: runs the calls at the same time, each in a folder of its own.
at_once() {
  local calls=("$@") processes=() folder number failed=no
  folder=$(mktemp --directory "$test_folder/at-once.XXXXXX")
  for number in "${!calls[@]}"; do
    mkdir "$folder/$number"
    (
      use_folder "$folder/$number"
      ${calls[$number]}
    ) >"$folder/$number.txt" 2>&1 &
    processes+=("$!")
  done
  for number in "${!calls[@]}"; do
    wait "${processes[$number]}" || failed=${calls[$number]}
    cat "$folder/$number.txt"
  done
  if [[ $failed != no ]]; then
    echo "FAILED: $failed" >&2
    exit 1
  fi
}
# Three at a time, because more would need too much of a small machine.
at_once "stops_anywhere new_machine_with_logins setup setup setup_has_helper" \
  "stops_anywhere new_machine_with_logins setup undo_helper undo_took_first_helper_out" \
  "stops_anywhere new_machine_with_logins setup undo undo_took_all_out"
at_once "stops_anywhere login_goes setup setup setup_left_helper_out" \
  "stops_anywhere : undo_helper undo_helper undo_took_helper_out" \
  "stops_anywhere : undo_helper setup setup_has_helper"
model_goes() { rm --recursive "$root$models"; }
model_is_there() {
  local folder=$root$models/$model_revision path
  [[ $(find "$folder" -type f | wc --lines) == "${#model_paths[@]}" ]] || return 1
  for path in "${model_paths[@]}"; do
    [[ $(<"$folder/$path") == "invented $path" && $(stat --format %a "$folder/$path") == 644 ]] || return 1
  done
  [[ $(stat --format %a "$root$models" "$folder" "$folder/onnx" | uniq) == 755 ]]
}
setup_has_model() { ended_well && model_is_there && model_is_set_up && no_marker; }
at_once "stops_anywhere : undo undo undo_took_all_out" \
  "stops_anywhere model_goes setup setup setup_has_model"

echo "== the code helper or a copy does not go"
stays_as_it_was() {
  [[ $status == 1 && -e $state/server-has-tools ]] && service_is gengar active && no_service_restarts &&
    cmp "$test_folder/settings-before" "$root/etc/gengar/settings.env"
}
no_service_restarts() { ! grep --quiet --extended-regexp '^systemctl (restart|try-restart) ' "$log"; }
# does_not_go run result why
does_not_go() {
  $1
  check "$1: the settings and gengar stay as they were" stays_as_it_was
  check "$1: it says why" says "$3"
  rm --force "$state"/{refuses-stop,goes-on-after-stop,refuses-disable}-gengar-code
  chmod --recursive u+w "$root/var/lib/gengar-code-copies"
  $1
  check "$1: the next run finishes" "$2"
}
for run in setup undo_helper undo; do
  case $run in
    setup) prepare=login_goes result=setup_left_helper_out ;;
    undo_helper) prepare=: result=undo_took_helper_out ;;
    undo) prepare=: result=undo_took_all_out ;;
  esac
  for failure in refuses-stop goes-on-after-stop refuses-disable copy; do
    set_up_machine
    $prepare
    cp "$root/etc/gengar/settings.env" "$test_folder/settings-before"
    case $failure in
      refuses-stop) why="could not be stopped" ;;
      goes-on-after-stop) why="still runs after its stop" ;;
      refuses-disable) why="could not be turned off" ;;
      copy) why="could not be deleted" ;;
    esac
    if [[ $failure == copy ]]; then
      chmod a-w "$root/var/lib/gengar-code-copies/repos/example-owner/notes"
    else
      : >"$state/$failure-gengar-code"
    fi
    does_not_go "$run" "$result" "$why"
  done
done

echo "== only the folder of the copies is emptied"
# delete_copies_in path
delete_copies_in() {
  : >"$log"
  # shellcheck disable=SC2016 # the inner shell fills them in
  with_stand_ins "$stand_ins/bash" -c 'set -euo pipefail
    source "$1/common.sh"
    source "$1/code-helper.sh"
    copies_directory=$2
    delete_copies' - "$directory" "$1" >"$output" 2>&1
}
set_up_machine
for path in '' / "$root" "$root/opt" "$root/var/lib/gengar"; do
  check "it refuses \"${path#"$root"}\"" refuses delete_copies_in "$path"
  check "and says so" says "is not a folder of the code helper"
  check "and deletes nothing" [ ! -s "$log" ]
done
rm --recursive "$root/var/lib/gengar-code-copies"
ln --symbolic "$root/opt" "$root/var/lib/gengar-code-copies"
check "it refuses a link" refuses delete_copies_in "$root/var/lib/gengar-code-copies"
check "and deletes nothing" [ ! -s "$log" -a -d "$root/opt/gengar" ]
rm "$root/var/lib/gengar-code-copies"

echo "== the undo of the code helper without the server's key file"
set_up_machine
rm "$root/etc/gengar/api-key"
undo --code-helper
check "it ends with status 1" [ "$status" = 1 ]
check "it says why" says "/etc/gengar/api-key does not exist"
check "it changes nothing" [ ! -s "$log" ]
rm "$state/services/gengar"
undo --code-helper
check "with gengar stopped it goes on" ended_well
check "and nothing of the code helper is left" nothing_of_helper

echo "== an undo that finds only one leftover of the code helper"
for leftover in group lines; do
  new_machine
  setup
  if [[ $leftover == group ]]; then
    echo gengar >"$state/groups/gengar-code"
    : >"$state/server-in-group"
  else
    echo GENGAR_CODE_SOCKET=/run/gengar-code/helper.sock >>"$root/etc/gengar/settings.env"
    : >"$state/server-has-tools"
  fi
  undo --code-helper
  check "$leftover: gengar restarts without it" undo_took_helper_out
done

# Before the release and all that comes after it.
nothing_switched() {
  [[ $status == 1 && $(readlink "$root/opt/gengar/current") == */commit-1 ]] && no_service_ran &&
    [[ ! -e $root/opt/gengar/releases/commit-2 ]]
}
new_commit_to_set_up() {
  set_up_machine
  echo commit-2 >"$state/commit"
}

# shows_database: whether anything the database said is in the output.
shows_database() { says "planted by the database" || says $'\e'; }
no_follow="The database belongs to the service, so do not follow anything that psql prints there."

echo "== vector is there"
for version in 0.6.0 0.6.2 0.10.0 1.0.0; do
  set_up_machine
  echo "$version|public" >"$state/vector"
  setup
  check "$version: the setup ends well" ended_well
  check "$version: nothing changes" says "Nothing to change."
  check "$version: nothing the database says is shown" refuses shows_database
done

echo "== vector is missing"
# vector_stops_setup found command
vector_stops_setup() {
  new_commit_to_set_up
  model_goes
  echo -n "$1" >"$state/vector"
  setup
  check "\"$1\": the setup stops before the release" nothing_switched
  check "\"$1\": it changes nothing" [ ! -s "$log" ]
  check "\"$1\": it names the package" says "Install the package postgresql-16-pgvector"
  check "\"$1\": and the command" says "  sudo -u postgres psql --no-psqlrc --dbname gengar --command '$2' 2>&1 | cat --show-nonprinting"
  check "\"$1\": and whom not to follow" says "$no_follow"
  check "\"$1\": nothing the database says is shown" refuses shows_database
}
vector_stops_setup '' 'create extension vector with schema public'
vector_stops_setup '0.5.1|public' 'alter extension vector update'
vector_stops_setup '0.6.0|other' 'alter extension vector set schema public'
rm "$state/vector"
setup
check "no answer: the setup stops before the release" nothing_switched
check "no answer: it says so" says "Postgres does not answer gengar"
check "no answer: and the command that shows why" \
  says "  sudo -u gengar psql --no-psqlrc --dbname gengar --command 'select 1' 2>&1 | cat --show-nonprinting"
check "no answer: and whom not to follow" says "$no_follow"
check "no answer: nothing the database says is shown" refuses shows_database

echo "== the package of vector is missing on a first run"
# shellcheck disable=SC2016 # the inner shell fills them in
finish_without_package() {
  with_stand_ins "$stand_ins/bash" -c 'directory=$1
    shift
    source "$directory/setup.sh" "$@"
    ask_postgres() { [[ $2 != "create extension"* ]]; }
    finish_database gengar' - "$directory" "${options[@]}" >"$output" 2>&1
}
check "the setup stops" refuses finish_without_package
finish_without_package || true
check "it names the package" says "Install the package postgresql-16-pgvector and start again"

echo "== files in place"
set_up_machine
setup
check "with all files there nothing changes" says "Nothing to change."
check "and nothing is downloaded" [ ! -s "$log" ]
model_goes
setup
check "they are installed" setup_has_model
check "the owner of the checkout downloads them" grep --quiet '^chown owner /tmp/' "$log"
check "beside their folder and the socket that is all" says "3 changes made."
check "gengar goes on" refuses ran "systemctl restart gengar"
no_leftover() { [[ -z $(find "$root/tmp" "$root$models" -mindepth 1 -maxdepth 1 -not -name "$model_revision") ]]; }
check "no temporary folder is left" no_leftover
for path in "${model_paths[@]}"; do
  echo other >"$root$models/$model_revision/$path"
  setup
  check "$path: a wrong one is replaced" setup_has_model
done
echo more >"$root$models/$model_revision/sixth"
setup
check "a folder with a sixth file is replaced" setup_has_model
# $( ) cuts line breaks off, so a name of nothing else must not count as no name.
echo more >"$root$models/$model_revision/"$'\n\n'
setup
check "so is one with a file named by line breaks alone" setup_has_model
mkfifo "$root$models/$model_revision/"$'\n'
setup
check "and one with a pipe of such a name" setup_has_model
# problem_in folder: leaves in $output what model_files_problem says about it.
problem_in() {
  # shellcheck disable=SC2016 # the inner shell fills them in
  with_stand_ins "$stand_ins/bash" -c 'set -euo pipefail
    source "$1/common.sh"
    source "$1/meaning.sh"
    new_model_list=$(cat "$2")
    model_files_problem "$3"' - "$directory" "$model_list" "$1" >"$output" 2>&1
}
for name in $'\n' $'\e]0;title\a'; do
  echo more >"$root$models/$model_revision/$name"
  problem_in "$root$models/$model_revision"
  check "a name of control characters is quoted: $(printf %q "$name")" \
    [ "$(<"$output")" = "$(printf %q "$name") is not in the list" ]
  rm "$root$models/$model_revision/$name"
done

# model_stops_setup what
model_stops_setup() {
  check "$1: the setup stops before the release" nothing_switched
  check "$1: no file is installed" [ ! -e "$root$models/$model_revision" ]
  check "$1: no temporary folder is left" no_leftover
}
# Whether the last tar, that of root, was given the names of the files.
ran_with_names() {
  [[ $(grep '^tar --extract' "$log" | tail --lines 1) == *" ${model_paths[*]/#/./}" ]]
}
# download_goes_wrong how sentence
download_goes_wrong() {
  local path
  for path in "${model_paths[@]}"; do
    new_commit_to_set_up
    model_goes
    echo "$path" >"$state/$1"
    setup
    model_stops_setup "$path"
    check "$path: it names the file" says "Stopped: $path $2"
    check "$path: and that the download failed" says "Stopped: the files of the meaning model could not be downloaded"
  done
}
# The owner can change the script, so root cannot count on its checks. This one brings what the test
# puts into $given, at first the right files.
given=$root/given
other_script() {
  new_commit_to_set_up
  model_goes
  add_model_files "$given"
  cat >"$root/checkout/scripts/fetch-meaning-model.sh" <<SCRIPT
#!/usr/bin/env bash
set -euo pipefail
tar --create --directory "$given" . |
  tar --extract --no-same-owner --no-same-permissions --no-recursion --directory "\$1"
SCRIPT
}
other_script
setup
check "files that another script brought are installed when they are right" setup_has_model

echo "== a wrong hash"
download_goes_wrong download-is-wrong "has the wrong hash"
for path in "${model_paths[@]}"; do
  other_script
  echo other >"$given/$path"
  setup
  model_stops_setup "$path"
  check "$path: root names it" says "are not right: $path has the wrong hash"
done

echo "== a missing file"
download_goes_wrong download-is-missing "is missing after its download"
other_script
rm "$given/config.json"
setup
model_stops_setup "one that the script did not bring"
check "root names the file" says "./config.json: Not found in archive"

echo "== a failed download"
download_goes_wrong download-fails "could not be downloaded"

echo "== a link, a folder or a sixth file"
other_script
echo more >"$given/sixth"
echo more >"$given/"$'\n'
mkfifo "$given/pipe"
setup
check "root takes the files of the list and no other" setup_has_model
check "it never makes another one" ran_with_names
other_script
rm "$given/config.json"
mkdir "$given/config.json"
echo more >"$given/config.json/"$'\n'
setup
model_stops_setup "a folder with the name of a file"
check "a folder with the name of a file: root names it" says "are not right: config.json is missing"
other_script
mv "$given/config.json" "$root/right"
ln --symbolic "$root/right" "$given/config.json"
setup
model_stops_setup "a link"
check "a link: root names it" says "are not right: config.json is a link"
other_script
mv "$given/onnx" "$root/right"
ln --symbolic "$root/right" "$given/onnx"
setup
model_stops_setup "a link to a folder"
check "a link to a folder: root names the file" says "./onnx/model_quantized.onnx: Not found in archive"

echo "== the disk is full"
new_commit_to_set_up
model_goes
: >"$state/disk-is-full"
setup
model_stops_setup "in the hand-over"
check "it says what failed" says "the files of the meaning model could not be copied to"

echo "== more than the limit is handed over"
new_commit_to_set_up
model_goes
echo 3000 >"$state/largest-hand-over"
setup
model_stops_setup "over the limit"
check "it says what the limit is" says "or are larger than 3000 bytes"
# With room for the folders, the names and the blocks of tar.
echo 20000 >"$state/largest-hand-over"
setup
check "under the limit they are installed" setup_has_model

echo "== a list without a revision"
new_commit_to_set_up
sed --in-place '/^revision /d' "$state/meaning-model-files.txt"
setup
check "the setup stops before the release" nothing_switched
check "it says why" says "meaning-model-files.txt does not name one revision"
check "the files stay" model_is_there

echo "== a list without a file"
new_commit_to_set_up
sed --in-place '/^revision /!d' "$state/meaning-model-files.txt"
setup
check "the setup stops before the release" nothing_switched
check "it says why" says "meaning-model-files.txt names no file"
check "the files stay" model_is_there

only_model_restarted() {
  ended_well && model_is_set_up && no_marker &&
    [[ $(grep --extended-regexp '^systemctl (start|restart|try-restart|stop) ' "$log") == "$(printf '%s\n' \
      "systemctl stop gengar-meaning.socket" "systemctl stop gengar-meaning.service" \
      "systemctl start gengar-meaning.socket")" ]]
}
model_runs() { echo active >"$state/services/gengar-meaning.service"; }

echo "== only the units of the meaning model restart"
for name in gengar-meaning.socket gengar-meaning.service; do
  set_up_machine
  model_runs
  echo '# changed' >>"$state/$name"
  setup
  check "$name: after a change of it" only_model_restarted
  check "$name: systemd reads it first" [ "$(line_of 'systemctl daemon-reload')" -lt \
    "$(line_of 'systemctl stop gengar-meaning.socket')" ]
  setup
  check "$name: a second run changes nothing" says "Nothing to change."
done
touch "$root/opt/gengar/meaning-restart-needed"
setup
check "after a run that stopped before the restart" only_model_restarted
echo failed >"$state/services/gengar-meaning.socket"
echo failed >"$state/services/gengar-meaning.service"
setup
check "after too many failed starts" only_model_restarted
check "which systemd then forgets" ran "systemctl reset-failed gengar-meaning.service"
model_runs
echo other >"$root$models/$model_revision/config.json"
setup
check "after a wrong file was replaced" only_model_restarted
model_runs
setup
check "a process that runs is no change" says "Nothing to change."

echo "== the meaning model is turned off by hand"
rm "$state/enabled-gengar-meaning.socket" "$state"/services/gengar-meaning.*
setup
check "the next setup turns it on again" only_model_restarted

echo "== the setting of the meaning model"
set_up_machine
check "it is the socket of the unit" grep --quiet --line-regexp --fixed-strings \
  "GENGAR_MEANING_SOCKET=$root$meaning_socket" "$root/etc/gengar/settings.env"
sed --in-place /GENGAR_MEANING/d "$root/etc/gengar/settings.env"
setup
check "one that is gone is written again" settings_name_model
check "and restarts gengar once" [ "$(grep --count --line-regexp 'systemctl restart gengar' "$log")" = 1 ]
check "but not the model" refuses ran "systemctl start gengar-meaning.socket"

echo "== a new release restarts the meaning model"
set_up_machine
for commit in commit-2 commit-3; do
  model_runs
  echo "$commit" >"$state/commit"
  setup
  check "$commit: it is set up" setup_has_model
  check "$commit: it follows gengar" [ "$(line_of 'systemctl start gengar-meaning.socket')" -gt \
    "$(line_of 'systemctl restart gengar')" ]
  check "$commit: the code helper follows it" [ "$(line_of 'systemctl start gengar-meaning.socket')" -lt \
    "$(line_of 'systemctl restart gengar-code')" ]
done
check "the oldest release goes after that" [ "$(line_of 'rm --recursive /opt/gengar/releases/commit-1')" -gt \
  "$(line_of 'systemctl start gengar-meaning.socket')" ]

echo "== the units of the meaning model fail"
for failure in refuses-gengar-meaning.socket refuses-stop-gengar-meaning.socket refuses-stop-gengar-meaning.service; do
  new_commit_to_set_up
  : >"$state/$failure"
  setup
  check "$failure: the setup ends with status 1" [ "$status" = 1 ]
  case $failure in
    refuses-stop-*) why="Stopped: the meaning model could not be stopped." ;;
    *) why="the service runs without the model. See: journalctl -u gengar-meaning.socket" ;;
  esac
  check "$failure: it says why" grep --quiet --ignore-case --fixed-strings "$why" "$output"
  check "$failure: gengar runs with the new release" service_is gengar active
  check "$failure: no release goes" [ -d "$root/opt/gengar/releases/commit-1" ]
  rm "$state/$failure"
  setup
  check "$failure: the next run finishes" setup_has_model
  check "$failure: and leaves gengar alone" refuses ran "systemctl restart gengar"
done

# As a setup left it that knew nothing of the model.
machine_before_model() {
  set_up_machine
  model_goes
  rm --recursive "$root/run/gengar-meaning"
  rm "$root"/etc/systemd/system/gengar-meaning.* "$state"/services/gengar-meaning.* "$state/enabled-gengar-meaning.socket"
  sed --in-place /GENGAR_MEANING/d "$root/etc/gengar/settings.env"
  echo commit-2 >"$state/commit"
}
# units_left_out: the units of the model, its files and its setting are missing, and gengar runs as before.
units_left_out() {
  nothing_switched && service_is gengar active && ! settings_name_model && ! starts_at_boot gengar-meaning.socket &&
    [[ -z $(find "$root/etc/systemd/system" "$root$models" -name '*meaning.*' -o -path "$root$models/*") ]]
}
new_revision=9876543210987654321098765432109876543210
new_revision_to_set_up() {
  new_commit_to_set_up
  sed --in-place "s/^revision .*/revision $new_revision/" "$state/meaning-model-files.txt" \
    "$root/checkout/deploy/praho/meaning-model-files.txt"
  sed --in-place "s|gengar-meaning-model/.*|gengar-meaning-model/$new_revision|" "$state/gengar-meaning.service"
}
echo "== the first files of the meaning model fail"
for failure in download-fails download-is-wrong; do
  machine_before_model
  echo tokenizer.json >"$state/$failure"
  setup
  check "$failure: the units are left out and gengar runs without the setting" units_left_out
  check "$failure: it says so" says "Stopped: the files of the meaning model could not be downloaded"
  rm "$state/$failure"
  setup
  check "$failure: the next run sets it up" setup_has_model
  check "$failure: and restarts gengar once" [ "$(grep --count --line-regexp 'systemctl restart gengar' "$log")" = 1 ]

  new_revision_to_set_up
  cp "$root/etc/systemd/system/gengar-meaning.service" "$test_folder/unit-before"
  model_runs
  echo tokenizer.json >"$state/$failure"
  setup
  check "$failure, with an older revision there: nothing is switched" nothing_switched
  check "$failure, with an older revision there: its files stay" model_is_there
  check "$failure, with an older revision there: and its unit" cmp "$test_folder/unit-before" \
    "$root/etc/systemd/system/gengar-meaning.service"
  check "$failure, with an older revision there: and the setting" settings_name_model
  check "$failure, with an older revision there: it runs on" service_is gengar-meaning.service active
done

echo "== old files of the meaning model"
new_revision_to_set_up
mkdir "$root$models"/.unfinished.{oldone,newone}
touch --date '1445 minutes ago' "$root$models/$model_revision" "$root$models/.unfinished.oldone"
touch --date '23 hours ago' "$root$models/.unfinished.newone"
model_runs
setup --dry-run
check "the dry run names the old revision" says "would: delete the old files of the meaning model in $root$models/$model_revision"
: >"$state/refuses-gengar-meaning.socket"
setup
check "they stay when the new ones are not in use" [ -d "$root$models/$model_revision" -a -d "$root$models/.unfinished.oldone" ]
rm "$state/refuses-gengar-meaning.socket"
setup
check "the setup ends well" ended_well
check "those of the new revision are in use" model_is_set_up
check "they are there" [ -f "$root$models/$new_revision/config.json" ]
check "the old revision is gone" [ ! -e "$root$models/$model_revision" ]
check "after the units use the new one" [ "$(line_of "rm --recursive $models/$model_revision")" -gt \
  "$(line_of 'systemctl start gengar-meaning.socket')" ]
check "what a killed run left is gone" [ ! -e "$root$models/.unfinished.oldone" ]
check "what another run may still need stays" [ -d "$root$models/.unfinished.newone" ]
touch --date '25 hours ago' "$root$models/$new_revision"
setup
check "the files in use stay however old they are" says "Nothing to change."

# Its service is inactive only when the process that ran before was stopped.
running_model_with_new_revision() {
  new_revision_to_set_up
  model_runs
}
setup_has_new_revision() { ended_well && no_marker && model_is_set_up && [[ -f $root$models/$new_revision/config.json ]]; }
at_once "stops_anywhere running_model_with_new_revision setup setup setup_has_new_revision"

echo "== setup, undo, setup of the meaning model"
set_up_machine
model_runs
mkdir "$root$models/.unfinished.newone"
undo --dry-run
for change in "stop the meaning model and close its socket" \
  "no longer open the socket of the meaning model at boot" \
  "delete $root/etc/systemd/system/gengar-meaning.socket" "delete $root/etc/systemd/system/gengar-meaning.service" \
  "delete $root/run/gengar-meaning" "delete $root$models"; do
  check "the dry run says: ${change//"$root"/}" grep --quiet --line-regexp --fixed-strings "would: $change" "$output"
done
undo
check "nothing of it is left" undo_took_all_out
check "the socket closes first" [ "$(line_of 'systemctl stop gengar-meaning.socket')" -lt \
  "$(line_of 'systemctl stop gengar-meaning.service')" ]
check "it stops before its release goes" [ "$(line_of 'systemctl stop gengar-meaning.service')" -lt \
  "$(line_of 'rm --recursive /opt/gengar')" ]
undo
check "a second undo changes nothing" says "Nothing to change."
setup
check "the setup after it has the model and the code helper" setup_has_helper
check "with its files" setup_has_model
: >"$state/refuses-stop-gengar-meaning.socket"
undo
check "an undo that cannot stop it ends with status 1" [ "$status" = 1 ]
check "it says why" says "the meaning model could not be stopped"
check "and leaves gengar and the files" [ -d "$root/opt/gengar" -a -d "$root$models" ]
rm "$state/refuses-stop-gengar-meaning.socket"
undo
check "the next undo finishes" undo_took_all_out
set_up_machine
model_runs
rm "$state/services/gengar-meaning.socket"
undo
check "a process that runs on after its socket was closed is stopped too" undo_took_all_out

echo "== the texts name the parts of the meaning model"
for path in /etc/systemd/system/gengar-meaning.socket /etc/systemd/system/gengar-meaning.service \
  /run/gengar-meaning "$models" GENGAR_MEANING_SOCKET 'systemctl disable --now gengar-meaning.socket gengar-meaning.service' \
  'systemctl reset-failed gengar-meaning.service gengar-meaning.socket' 'systemctl start gengar-meaning.socket'; do
  check "README.md names $path" grep --quiet --fixed-strings -- "$path" "$directory/README.md"
done
undo_header=$(sed --quiet '/^set /q; p' "$directory/undo.sh")
for part in 'two units' 'its setting' 'its files' 'stop and disable'; do
  check "the header of undo.sh names: $part" grep --quiet "$part" <<<"${undo_header//$'\n# '/ }"
done

echo "== the backup"
new_machine
setup
check "the first setup has it" backup_is_set_up
check "and makes none of a database that is new" refuses ran 'systemctl start gengar-backup@setup.service'
setup
check "a second setup changes nothing" says "Nothing to change."
echo commit-2 >"$state/commit"
: >"$state/fails-gengar-backup"
setup
check "a setup whose backup fails ends with status 1" [ "$status" = 1 ]
check "it says why" says "the backup of the database failed, so nothing was switched"
check "and leaves the release in use" [ "$(readlink "$root/opt/gengar/current")" = "$root/opt/gengar/releases/commit-1" ]
check "and the service alone" no_restart_of_gengar
rm "$state/fails-gengar-backup"
setup
check "the next one backs up before it switches the release" [ \
  "$(line_of 'systemctl start gengar-backup@setup.service')" -lt \
  "$(line_of 'ln --symbolic --force --no-dereference /opt/gengar/releases/commit-2 /opt/gengar/current')" ]
sed --in-place 's/02:40/02:50/' "$state/gengar-backup.timer"
setup
check "a new time reaches a timer that runs" ran 'systemctl try-restart gengar-backup.timer'
check "and the file" backup_is_set_up
echo dump >"$root/var/lib/gengar-backups/nightly-20260110T024000Z.dump"
echo earlier >"$root/var/lib/gengar-backups/last-good"
setup
check "it is silent about a new backup" refuses says "Warning:"
touch --date '3 days ago' "$root/var/lib/gengar-backups/last-good"
setup
check "and warns about an old one" says "Warning: the nightly backup fails, the last good one is from"
touch --date 'next year' "$root/var/lib/gengar-backups/last-good"
setup
check "and about one from later than now" says "Warning: the nightly backup fails, the last good one is from"
rm "$root/var/lib/gengar-backups/last-good"
setup
check "it is silent when the first night is still to come" refuses says "Warning:"
touch --date '3 days ago' "$root/etc/systemd/system/gengar-backup.timer"
setup
check "and warns when no night was ever good" says "Warning: the nightly backup fails, there is no good one yet"
echo running >"$state/running-backup"
mkdir --parents "$root/var/lib/systemd/timers"
: >"$root/var/lib/systemd/timers/stamp-gengar-backup.timer"
exec {other_run}>"$root/run/gengar-setup.lock"
flock "$other_run"
undo
check "two of the scripts do not run at once" says "setup.sh, undo.sh or restore.sh is running already"
exec {other_run}>&-
undo
check "it stops a backup that runs" ran 'systemctl stop gengar-backup@*.service'
check "and takes the note of the timer" [ ! -e "$root/var/lib/systemd/timers/stamp-gengar-backup.timer" ]
check "the undo leaves no timer, no unit and no program" no_backup_units
check "but every backup" [ -e "$root/var/lib/gengar-backups/nightly-20260110T024000Z.dump" ]
check "and says so" says "its backups in $root/var/lib/gengar-backups"
undo
check "a second undo changes nothing" says "Nothing to change."

echo "== the options of the undo"
undo --code-helper --delete-data
check "the two options do not go together" [ "$status" = 1 ]

echo "All checks passed."
