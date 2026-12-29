#!/usr/bin/env bash
# Removes what setup.sh installed, with the meaning model: its two units, its setting, the folder of its
# socket and the folder of its files. To turn only the model off, stop and disable its two units, as
# README.md says. The nightly backup ends too. The chats, their backups, the databases that restore.sh
# set aside, the user and the agent's config and work folders stay unless
# --delete-data is given. The API key file, the packages bubblewrap and socat, and the
# AppArmor profile for bwrap stay even then. --code-helper removes the code helper alone. Its login
# files and its file live-branches always stay.
set -euo pipefail

directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/praho/common.sh
source "$directory/common.sh"
# shellcheck source=deploy/praho/code-helper.sh
source "$directory/code-helper.sh"
# shellcheck source=deploy/praho/meaning.sh
source "$directory/meaning.sh"
# shellcheck source=deploy/praho/backup.sh
source "$directory/backup.sh"

usage="Usage: sudo $0 [--delete-data | --code-helper] [--dry-run]"
delete_data=no only_helper=no
for option in "$@"; do
  case $option in
    --dry-run) dry_run=yes ;;
    --delete-data) delete_data=yes ;;
    --code-helper) only_helper=yes ;;
    *) fail "unknown option $option. $usage" ;;
  esac
done
if [[ $delete_data == yes && $only_helper == yes ]]; then
  fail "--delete-data and --code-helper do not go together. $usage"
fi

undo_everything() {
  local database='' role=no answer state leftover other_databases='' other
  if [[ $delete_data == yes ]]; then
    # Before anything is deleted, so a Postgres that is down stops this at once.
    database=$(database_state gengar)
    if role_exists; then role=yes; fi
    other_databases=$(databases_of_restore)
    if [[ $database == other ]]; then
      fail "the database gengar was not made by setup.sh, so it is not deleted"
    fi
  fi

  if [[ $delete_data == yes && $dry_run == no ]]; then
    echo "This deletes every saved chat and every backup for good. Type: delete all chats"
    read -r answer
    [[ $answer == 'delete all chats' ]] || fail "nothing was changed"
  fi

  # First, so that nothing else is gone when the code helper cannot be stopped.
  remove_helper
  # Before the releases, one of which it runs from.
  remove_meaning_model
  remove_backup_units
  # A service waiting to be restarted is not active, and must be stopped too.
  state=$(systemctl show gengar --property ActiveState --value)
  if [[ $state != inactive && $state != failed ]]; then
    change "stop the service" systemctl stop gengar
  fi
  if systemctl is-enabled --quiet gengar 2>/dev/null; then
    change "no longer start it at boot" systemctl disable --quiet gengar
  fi
  if [[ -f $unit_file ]]; then
    change "delete $unit_file" rm "$unit_file"
    change "make systemd forget it" systemctl daemon-reload
  fi
  if [[ -d $install_directory ]]; then
    change "delete the installed releases in $install_directory" rm --recursive "$install_directory"
  fi
  if [[ -f $settings_file ]]; then
    change "delete $settings_file" rm "$settings_file"
  fi

  if [[ $delete_data == yes ]]; then
    if [[ -n $database ]]; then
      change "delete the database gengar and every chat in it" runuser -u postgres -- dropdb gengar
    fi
    for other in $other_databases; do
      change "delete the database $other, set aside or left by restore.sh" runuser -u postgres -- dropdb "$other"
    done
    if [[ -d $backups_directory ]]; then
      change "delete $backups_directory with every backup" rm --recursive "$backups_directory"
    fi
    if [[ $role == yes ]]; then
      change "delete the Postgres role gengar" runuser -u postgres -- dropuser gengar
    fi
    if [[ -d $state_directory ]]; then
      change "delete $state_directory, with the agent's config folder and the agent's work folder" \
        rm --recursive "$state_directory"
    fi
    if id "$service_user" >/dev/null 2>&1; then
      change "delete the Linux user $service_user" userdel "$service_user"
    fi
  else
    echo "Kept: the database gengar, its backups in $backups_directory, any database gengar_before_<time> that restore.sh set aside, $state_directory with the agent's config folder and the agent's work folder, and the user $service_user. --delete-data deletes them."
  fi

  for leftover in "$settings_directory"/.settings.* "$(dirname "$sandbox_profile")"/.bwrap.* \
    "$(dirname "$backup_program")"/.gengar-backup.*; do
    [[ ! -e $leftover ]] || change "delete $leftover, left by a run that stopped" rm "$leftover"
  done

  if [[ -e $key_file ]]; then
    echo "Kept: the API key in $key_file. Delete it by hand when it is no longer needed."
  elif [[ -d $settings_directory ]]; then
    change "delete the empty folder $settings_directory" rmdir "$settings_directory"
  fi
  if [[ -e $sandbox_profile ]]; then
    echo "Kept: the AppArmor profile $sandbox_profile, and the packages bubblewrap and socat. Another program may use them. $directory/README.md says how to delete the profile."
  fi
}

main() {
  local key_problem
  need_root
  need_no_other_run
  cd /
  if [[ $only_helper == yes ]]; then
    key_problem=$(secret_file_problem "$key_file")
    if [[ -n $key_problem ]] && systemctl is-active --quiet gengar; then
      fail "the service would not start again after its restart: $key_problem"
    fi
    remove_helper
  else
    undo_everything
  fi
  report_changes
}

# test-here.sh reads this file for its functions and starts nothing.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main; exit; fi
