#!/usr/bin/env bash
# Saves the database gengar in one file, checks that file and deletes the oldest ones. setup.sh installs
# it as /usr/local/sbin/gengar-backup, and gengar-backup@.service runs it as root, with one word that
# says why: nightly or setup.
#
# The dump itself runs as gengar, because the owner of the database can plant code there that a
# superuser would run. The files belong to root, so that neither the server nor a command of the agent
# can read, change or delete one.
set -euo pipefail

folder=/var/lib/gengar-backups
# The time of the last good backup of the night. One of the setup writes it only while there is none, so
# that a new release does not hide that the nights fail.
state_file=$folder/last-good
# What must stay free on the disk, which is shared with other services.
free_bytes_kept=1000000000
# Without a host the programs of Postgres read a file in the home of gengar, which could send them to
# another database.
export PGHOST=/var/run/postgresql
lock=''

fail() {
  echo "No backup was made: $1" >&2
  exit 1
}

# Without the lock, which a process of gengar could otherwise hold on to.
as_gengar() (
  exec {lock}>&-
  exec setpriv --reuid gengar --regid gengar --init-groups --no-new-privs -- "$@"
)

free_bytes() { df --output=avail --block-size=1 "$folder" | tail --lines 1; }

check_free_disk() {
  local size free
  size=$(as_gengar psql --no-psqlrc --tuples-only --no-align --dbname gengar \
    --command 'select pg_catalog.pg_database_size(pg_catalog.current_database())') || fail "the database does not answer"
  [[ $size =~ ^[0-9]+$ ]] || fail "the database does not tell its size"
  free=$(free_bytes)
  # The file is compressed and usually smaller than the database. The limit in main holds when it is not.
  ((free > size + free_bytes_kept)) ||
    fail "the disk has $((free / 1000000)) MB free, and $(((size + free_bytes_kept) / 1000000)) MB are needed"
}

# delete_old kind number: keeps that many of the newest. The names sort by time.
delete_old() {
  local files=("$folder/$1"-*.dump)
  local count=$((${#files[@]} - $2))
  ((count <= 0)) || rm -- "${files[@]:0:count}"
}

# newest pattern: the newest backup of those names, by the time at the end of a name.
newest() { find "$folder" -name "$1" -printf '%f\n' | sort --field-separator - --key 2 | tail --lines 1; }

# holds_the_chats file
holds_the_chats() {
  local list
  list=$(as_gengar pg_restore --list <"$1") || return 1
  [[ $list == *'TABLE DATA public chats '* && $list == *'TABLE DATA public messages '* ]]
}

main() {
  local kind=${1:-} kept unfinished name older last_of_kind
  case $kind in
    nightly) kept=14 ;;
    setup) kept=3 ;;
    *) fail "say why it is made: nightly or setup" ;;
  esac
  umask 077
  cd /
  exec {lock}>"$folder/.lock"
  flock --timeout 600 "$lock" || fail "another backup is still running"
  # Left by a run that was killed. The lock says that nobody writes one now.
  rm --force -- "$folder"/.unfinished.*
  check_free_disk
  # In blocks of 1,024 bytes. The database gives the size above, and this does not rest on it.
  ulimit -f "$((($(free_bytes) - free_bytes_kept) / 1024))"
  name=$kind-$(date --utc +%Y%m%dT%H%M%SZ).dump
  # The oldest names are deleted, so one from a clock that is behind would be deleted itself.
  last_of_kind=$(newest "$kind-*.dump")
  [[ $name > $last_of_kind ]] ||
    fail "$last_of_kind is from later than now. When the clock is right, move that file out of $folder"
  older=$(newest '*-*.dump')

  unfinished=$(mktemp "$folder/.unfinished.XXXXXX")
  # shellcheck disable=SC2064 # the name is known now
  trap "rm --force -- '$unfinished'" EXIT
  as_gengar pg_dump --format custom --no-password --dbname gengar | cat >"$unfinished" || fail "pg_dump failed"
  # Reads all of it. The list of its contents alone would also be there in a file that was cut short.
  as_gengar pg_restore --file /dev/null <"$unfinished" || fail "the file cannot be read back"
  if [[ -n $older ]] && holds_the_chats "$folder/$older" && ! holds_the_chats "$unfinished"; then
    fail "the chats or their messages are missing in it, and $older has them"
  fi
  sync "$unfinished"
  mv --no-target-directory "$unfinished" "$folder/$name"

  # Only now, so that a backup that fails never costs an older one.
  delete_old "$kind" "$kept"
  if [[ $kind == nightly || ! -e $state_file ]]; then
    date --utc +%Y-%m-%dT%H:%M:%SZ >"$state_file.new"
    # The folder hands its group, gengar, down to the file.
    chmod 640 "$state_file.new"
    mv "$state_file.new" "$state_file"
  fi
  echo "Saved $folder/$name, $(($(stat --format %s "$folder/$name") / 1000)) kB."
}

# test-here.sh reads this file for its functions and starts nothing.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; exit; fi
