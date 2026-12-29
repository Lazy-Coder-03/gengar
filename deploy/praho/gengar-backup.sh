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
# The time of the last good backup, for the server.
state_file=$folder/last-good
# What must stay free on the disk, which is shared with other services.
free_bytes_kept=1000000000

fail() {
  echo "No backup was made: $1" >&2
  exit 1
}

as_gengar() {
  setpriv --reuid gengar --regid gengar --init-groups --no-new-privs -- "$@"
}

free_bytes() { df --output=avail --block-size=1 "$folder" | tail --lines 1; }

check_free_disk() {
  local size free
  size=$(as_gengar psql --no-psqlrc --tuples-only --no-align --dbname gengar \
    --command 'select pg_database_size(current_database())') || fail "the database does not answer"
  [[ $size =~ ^[0-9]+$ ]] || fail "the database does not tell its size"
  free=$(free_bytes)
  # The file is compressed, so it is smaller than the database.
  ((free > size + free_bytes_kept)) ||
    fail "the disk has $((free / 1000000)) MB free, and $(((size + free_bytes_kept) / 1000000)) MB are needed"
}

# delete_old kind number: keeps that many of the newest. The names sort by time.
delete_old() {
  local files=("$folder/$1"-*.dump)
  local count=$((${#files[@]} - $2))
  ((count <= 0)) || rm -- "${files[@]:0:count}"
}

main() {
  local kind=${1:-} kept unfinished name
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

  unfinished=$(mktemp "$folder/.unfinished.XXXXXX")
  # shellcheck disable=SC2064 # the name is known now
  trap "rm --force -- '$unfinished'" EXIT
  as_gengar pg_dump --format custom --no-password --dbname gengar >"$unfinished" || fail "pg_dump failed"
  # Reads all of it. The list of its contents alone would also be there in a file that was cut short.
  as_gengar pg_restore --file /dev/null <"$unfinished" || fail "the file cannot be read back"
  sync "$unfinished"
  name=$kind-$(date --utc +%Y%m%dT%H%M%SZ).dump
  mv --no-target-directory "$unfinished" "$folder/$name"

  # Only now, so that a backup that fails never costs an older one.
  delete_old "$kind" "$kept"
  date --utc +%Y-%m-%dT%H:%M:%SZ >"$state_file.new"
  # The folder hands its group, gengar, down to the file.
  chmod 640 "$state_file.new"
  mv "$state_file.new" "$state_file"
  echo "Saved $folder/$name, $(($(stat --format %s "$folder/$name") / 1000)) kB."
}

# test-here.sh reads this file for its functions and starts nothing.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; exit; fi
