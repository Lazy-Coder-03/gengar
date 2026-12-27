# The steps of the code helper, for setup.sh and undo.sh. The names come from common.sh and setup.sh.
# shellcheck shell=bash disable=SC2154

# One line on what is wrong with a login file, or nothing. setup.sh sets the code helper up only when
# both are right.
login_problem() {
  local file problem
  for file in "$login_directory/login-personal" "$login_directory/login-work"; do
    problem=$(secret_file_problem "$file")
    if [[ -n $problem ]]; then
      echo "$problem"
      return
    fi
  done
}

helper_settings() {
  cat <<SETTINGS
GENGAR_CODE_SOCKET=$helper_socket
GENGAR_CODE_COPIES_DIRECTORY=$copies_directory
SETTINGS
}

# On disk and apart from the server's marker, so that after a code helper that failed the next run
# leaves the server alone.
note_helper_restart() {
  helper_restart_needed=yes
  [[ $dry_run == yes ]] || touch "$helper_restart_marker"
}

server_is_in_helper_group() {
  local groups
  groups=$(id --name --groups "$service_user" 2>/dev/null || true)
  [[ " $groups " == *" $helper_user "* ]]
}

set_up_helper() {
  set_up_user "$helper_user" "$helper_state_directory"
  if ! server_is_in_helper_group; then
    # A process keeps the groups it started with.
    note_restart
    change "add $service_user to the group $helper_user, which may ask the code helper and read its copies" \
      usermod --append --groups "$helper_user" "$service_user"
  fi
  local current
  current=$(stat --format '%U:%G:%a' "$copies_directory" 2>/dev/null || true)
  if [[ $current != "$helper_user:$helper_user:750" ]]; then
    # A running code helper would go on writing to a folder that was deleted.
    note_helper_restart
    change "make the folder $copies_directory, owned by $helper_user, mode 750" \
      install --directory --owner "$helper_user" --group "$helper_user" --mode 750 "$copies_directory"
  fi
  if [[ ! -f $helper_unit_file || $(<"$helper_unit_file") != "$new_helper_unit" ]]; then
    note_helper_restart
    change "write the service file $helper_unit_file" write_unit "$helper_unit_file" "$new_helper_unit"
  fi
}

helper_is_up() {
  systemctl is-active --quiet gengar-code && [[ -S $helper_socket ]]
}

restart_helper() {
  systemctl daemon-reload
  # A start that kept failing before would otherwise be refused.
  systemctl reset-failed gengar-code 2>/dev/null || true
  if systemctl restart gengar-code; then
    for _ in {1..30}; do
      if helper_is_up; then
        rm --force "$helper_restart_marker"
        return
      fi
      sleep 1
    done
  fi
  fail "the code helper did not start within 30 seconds. The service runs without it. See: journalctl -u gengar-code"
}

start_helper() {
  if [[ $helper_restart_needed == yes || -e $helper_restart_marker ]] || ! helper_is_up; then
    change "start the code helper with the current release" restart_helper
  fi
  if ! systemctl is-enabled --quiet gengar-code 2>/dev/null; then
    change "start the code helper at every boot" systemctl enable --quiet gengar-code
  fi
}

stop_helper() {
  local state
  # One that waits to be restarted is not active, and must be stopped too.
  state=$(systemctl show gengar-code --property ActiveState --value)
  if [[ $state != inactive && $state != failed ]]; then
    change "stop the code helper" systemctl stop gengar-code
  fi
  if systemctl is-enabled --quiet gengar-code 2>/dev/null; then
    change "no longer start the code helper at boot" systemctl disable --quiet gengar-code
  fi
}

# Before the code helper goes, so that the server never asks one that is gone.
disconnect_server_from_helper() {
  local code_lines='^GENGAR_CODE_(SOCKET|COPIES_DIRECTORY)='
  if [[ -f $settings_file ]] && grep --quiet --extended-regexp "$code_lines" "$settings_file"; then
    change "take the two lines of the code helper out of $settings_file" \
      sed --in-place --regexp-extended "/$code_lines/d" "$settings_file"
  elif [[ ! -f $helper_unit_file ]]; then
    return
  fi
  # Also with the lines gone and the unit still there: an undo may have stopped in between.
  change "restart the service, if it runs, without the code helper" systemctl try-restart gengar
}

delete_helper_user() {
  if id "$helper_user" >/dev/null 2>&1; then userdel "$helper_user"; fi
  # userdel leaves the group when it has another member.
  if getent group "$helper_user" >/dev/null; then groupdel "$helper_user"; fi
}

remove_helper() {
  local folder home
  stop_helper
  if [[ -f $helper_unit_file ]]; then
    change "delete $helper_unit_file" rm "$helper_unit_file"
    change "make systemd forget it" systemctl daemon-reload
  fi
  for folder in "$copies_directory" "$helper_state_directory"; do
    [[ ! -d $folder ]] || change "delete $folder" rm --recursive "$folder"
  done
  if server_is_in_helper_group; then
    change "take $service_user out of the group $helper_user" gpasswd --delete "$service_user" "$helper_user"
  fi
  home=$(getent passwd "$helper_user" | cut --delimiter : --fields 6 || true)
  if [[ -n $home && $home != "$helper_state_directory" ]]; then
    echo "Kept: the user $helper_user, which setup.sh did not make."
  elif [[ -n $home ]] || getent group "$helper_user" >/dev/null; then
    change "delete the Linux user $helper_user and its group" delete_helper_user
  fi
  if [[ -e $helper_restart_marker ]]; then
    change "delete $helper_restart_marker" rm "$helper_restart_marker"
  fi
  if [[ -e $login_directory/login-personal || -e $login_directory/login-work ]]; then
    echo "Kept: the login files in $login_directory. While both exist, setup.sh sets the code helper up again."
  fi
}
