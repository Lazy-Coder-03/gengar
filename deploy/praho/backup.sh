# The steps for the nightly backup, for setup.sh, undo.sh and restore.sh. The names come from common.sh
# and setup.sh.
# shellcheck shell=bash disable=SC2154

backups_directory=/var/lib/gengar-backups
# The program writes it, and the server reads it for the page.
last_backup_file=$backups_directory/last-good
backup_program=/usr/local/sbin/gengar-backup
backup_unit_file=/etc/systemd/system/gengar-backup@.service
backup_timer_file=/etc/systemd/system/gengar-backup.timer
# Where systemd notes when the timer last ran.
backup_timer_stamp=/var/lib/systemd/timers/stamp-gengar-backup.timer
# On disk, so that a run that stops before systemd read the new files leads to that by the next one.
backup_reload_marker=$install_directory/backup-reload-needed

# gengar may pass through the folder to the one file with the time of the last backup, and may neither
# list the others nor read them. Files in it get the group gengar.
set_up_backups_directory() {
  local current
  current=$(stat --format '%U:%G:%a' "$backups_directory" 2>/dev/null || true)
  [[ $current != "root:$service_user:2710" ]] || return 0
  change "make the folder $backups_directory, which only root can read" \
    install --directory --owner root --group "$service_user" --mode 2710 "$backups_directory"
}

write_backup_program() {
  local new_file
  # Moved into place whole, because the timer can start it at any time.
  new_file=$(mktemp "$(dirname "$backup_program")/.gengar-backup.XXXXXX")
  temporary_paths+=("$new_file")
  printf '%s\n' "$new_backup_program" >"$new_file"
  chmod 755 "$new_file"
  mv "$new_file" "$backup_program"
}

reload_backup_units() {
  systemctl daemon-reload
  # A timer that runs already takes over a new time only then.
  systemctl try-restart gengar-backup.timer
  rm --force "$backup_reload_marker"
}

write_backup_unit() {
  touch "$backup_reload_marker"
  write_unit "$1" "$2"
}

set_up_backup() {
  set_up_backups_directory
  if [[ ! -f $backup_program || $(<"$backup_program") != "$new_backup_program" ]]; then
    change "write the program $backup_program" write_backup_program
  fi
  local reload=no
  if [[ ! -f $backup_unit_file || $(<"$backup_unit_file") != "$new_backup_unit" ]]; then
    reload=yes
    change "write the service file $backup_unit_file" write_backup_unit "$backup_unit_file" "$new_backup_unit"
  fi
  if [[ ! -f $backup_timer_file || $(<"$backup_timer_file") != "$new_backup_timer" ]]; then
    reload=yes
    change "write the timer file $backup_timer_file" write_backup_unit "$backup_timer_file" "$new_backup_timer"
  fi
  if [[ $reload == yes || -e $backup_reload_marker ]]; then
    change "make systemd read the files of the backup" reload_backup_units
  fi
}

# The last step, so that a new time in the timer file counts at once.
start_backup_timer() {
  if ! systemctl is-active --quiet gengar-backup.timer; then
    change "start the timer of the nightly backup" systemctl start gengar-backup.timer
  fi
  if ! systemctl is-enabled --quiet gengar-backup.timer 2>/dev/null; then
    change "start that timer at every boot" systemctl enable --quiet gengar-backup.timer
  fi
}

# The databases that restore.sh set aside or did not finish, one on each line.
databases_of_restore() {
  ask_postgres postgres "
    select datname from pg_database
    where datname ~ '^gengar_(before_[0-9]{14}|restoring)\$'
      and shobj_description(oid, 'pg_database') = '$database_mark' order by datname" ||
    fail "Postgres does not answer"
}

# is_of_two_days file: it is that old, or from later than now, which a clock that was ahead leaves.
is_of_two_days() { [[ -n $(find "$1" \( -mmin +2880 -o -newermt now \)) ]]; }

# Nobody looks into the journal every day.
warn_about_old_backup() {
  local last=$last_backup_file what
  if [[ -e $last ]]; then
    ! is_of_two_days "$last" || what="the last good one is from $(date --reference "$last")"
  elif [[ -e $backup_timer_file ]] && is_of_two_days "$backup_timer_file"; then
    what="there is no good one yet"
  fi
  [[ -z ${what:-} ]] || echo "Warning: the nightly backup fails, $what. See: journalctl -u gengar-backup@nightly"
}

# back_up_now why
back_up_now() {
  systemctl start "gengar-backup@$1.service" ||
    fail "the backup of the database failed, so nothing was switched. See: journalctl -u gengar-backup@$1"
}

remove_backup_units() {
  local file reload=no
  if systemctl is-active --quiet gengar-backup.timer; then
    change "stop the timer of the nightly backup" systemctl stop gengar-backup.timer
  fi
  if systemctl is-enabled --quiet gengar-backup.timer 2>/dev/null; then
    change "no longer start that timer at boot" systemctl disable --quiet gengar-backup.timer
  fi
  # One that runs would hold the database and write into the folder. It is not active yet.
  if [[ -n $(systemctl list-units --no-legend --state activating 'gengar-backup@*.service') ]]; then
    change "stop the backup that is running" systemctl stop 'gengar-backup@*.service'
  fi
  for file in "$backup_timer_file" "$backup_unit_file" "$backup_program" "$backup_timer_stamp"; do
    if [[ -f $file ]]; then
      reload=yes
      change "delete $file" rm "$file"
    fi
  done
  [[ $reload == no ]] || change "make systemd forget the backup" systemctl daemon-reload
}
