#!/usr/bin/env bash
# Puts a backup of the database gengar back. It fills a second database first and swaps the two only
# when that worked, so a backup that cannot be restored changes nothing. The database of before stays
# under another name. Without a file it lists the backups. --leave-stopped is for going back to an older
# release: the one in use would change the restored tables as soon as it starts.
# shellcheck disable=SC2317,SC2329 # it cannot see the functions called through change and trap
set -euo pipefail

directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/praho/common.sh
source "$directory/common.sh"
# shellcheck source=deploy/praho/backup.sh
source "$directory/backup.sh"

usage="Usage: sudo $0 [<name of a backup> [--leave-stopped] [--dry-run]]"
backup='' leave_stopped=no
for option in "$@"; do
  case $option in
    --dry-run) dry_run=yes ;;
    --leave-stopped) leave_stopped=yes ;;
    -*) fail "unknown option $option. $usage" ;;
    *)
      [[ -z $backup ]] || fail "one backup at a time. $usage"
      backup=$option
      ;;
  esac
done

new_database=gengar_restoring
service_was_stopped=no

list_backups() {
  local file
  echo "The backups in $backups_directory, their times in UTC:"
  for file in "$backups_directory"/*.dump; do
    [[ ! -e $file ]] || echo "  ${file##*/}  $(($(stat --format %s "$file") / 1000)) kB"
  done
  echo "$usage"
}

# When the swap fails after the stop, the service runs again, on the database it had.
start_again() {
  [[ $service_was_stopped == no ]] || systemctl start gengar
}

make_new_database() {
  runuser -u postgres -- createdb "$new_database" "$database_mark"
  finish_database "$new_database"
}

# As gengar, because a backup holds what the owner of the database put there. The extension is there
# already, and only its owner may comment on it.
fill_new_database() {
  as_service_user pg_restore --single-transaction --exit-on-error --no-owner --no-comments \
    --no-password --dbname "$new_database" <"$backups_directory/$backup" ||
    fail "the backup could not be restored. The database in use is as it was"
  # Without it the first reads are slow until Postgres gets to it by itself, and a long one can fail.
  # It warns of each table of the whole cluster, which gengar may not tidy.
  as_service_user psql --no-psqlrc --quiet --no-password --dbname "$new_database" \
    --command 'set client_min_messages = error' --command 'vacuum (analyze, skip_database_stats)' ||
    echo "The restored database is whole, but could not be tidied. Its first reads can be slow."
}

stop_the_service() {
  service_was_stopped=yes
  systemctl stop gengar
}

# swap_databases name for the old one. Both names change or neither does. The old one goes to postgres
# and takes no connection, whatever rights the service gave away on it, so that nothing can change it.
swap_databases() {
  ask_postgres postgres "
    alter database gengar rename to $1;
    alter database $1 owner to postgres;
    alter database $1 allow_connections false;
    alter database $new_database rename to gengar" ||
    fail "the databases could not be swapped. The database in use is as it was"
}

start_the_service() {
  systemctl start gengar || fail "the restored database is in place, but the service does not start. See: journalctl -u gengar"
}

main() {
  local state old_name answer runs=no
  need_root
  need_no_other_run
  cd /
  if [[ -z $backup ]]; then
    list_backups
    exit
  fi
  [[ $backup =~ ^(nightly|setup)-[0-9]{8}T[0-9]{6}Z\.dump$ ]] || fail "that is not the name of a backup. $usage"
  [[ -f $backups_directory/$backup ]] || fail "$backups_directory/$backup does not exist"
  state=$(database_state gengar)
  [[ $state == gengar ]] || fail "there is no finished database gengar. Run setup.sh first"
  state=$(database_state "$new_database")
  [[ $state != other ]] || fail "there is a database $new_database that this script did not finish making. If nobody else made it: sudo -u postgres dropdb $new_database"
  if [[ $dry_run == no ]]; then
    echo "This puts back the chats and memories of $backup. What came after it is then no longer in use. Type: restore"
    read -r answer
    [[ $answer == restore ]] || fail "nothing was changed"
  fi

  trap start_again EXIT
  if [[ -n $state ]]; then
    change "delete the database $new_database, left by a run that stopped" runuser -u postgres -- dropdb "$new_database"
  fi
  change "create the database $new_database" make_new_database
  change "restore $backup into it" fill_new_database
  # One that waits to be restarted is not active, and would open the database again.
  state=$(systemctl show gengar --property ActiveState --value)
  if [[ $state != inactive && $state != failed ]]; then runs=yes; fi
  if [[ $runs == yes ]]; then
    change "stop the service" stop_the_service
  fi
  old_name=gengar_before_$(date --utc +%Y%m%d%H%M%S)
  change "rename the database gengar to $old_name and $new_database to gengar" swap_databases "$old_name"
  service_was_stopped=no
  if [[ $leave_stopped == yes ]]; then
    echo "The service is not started. Run the setup.sh of the older commit now, which starts it. Do not restart the machine before that: it would start the newer release, and you would have to restore again."
  elif [[ $runs == yes ]]; then
    change "start the service" start_the_service
  fi
  report_changes
  [[ $dry_run == yes ]] || echo "The database of before is kept. Once you no longer need it: sudo -u postgres dropdb $old_name"
}

# test-here.sh reads this file for its functions and starts nothing.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main; exit; fi
