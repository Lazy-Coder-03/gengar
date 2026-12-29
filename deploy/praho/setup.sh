#!/usr/bin/env bash
# Installs Gengar's web app and agent server on praho, or updates it to this checkout's commit.
# Run it again at any time: it changes only what differs. --dry-run lists the changes.
# shellcheck disable=SC2317,SC2329 # it cannot see the functions called through change and trap
set -euo pipefail

directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repository=$(cd "$directory/../.." && pwd)
# shellcheck source=deploy/praho/common.sh
source "$directory/common.sh"
# shellcheck source=deploy/praho/code-helper.sh
source "$directory/code-helper.sh"
# shellcheck source=deploy/praho/meaning.sh
source "$directory/meaning.sh"
# shellcheck source=deploy/praho/backup.sh
source "$directory/backup.sh"

# Everything runs from main, called on the last line, so bash has read the whole script
# before any project code runs and could change it.

usage="Usage: sudo $0 --public-url <https address> --access-team-url <https address> --access-audience <tag> --allowed-email <email> [--dry-run]"

public_url='' access_team_url='' access_audience='' allowed_email=''
while (($# > 0)); do
  case $1 in
    --dry-run)
      dry_run=yes
      shift
      ;;
    --public-url | --access-team-url | --access-audience | --allowed-email)
      [[ -n ${2:-} ]] || fail "$1 needs a value"
      # A line break or quote could add a setting of its own to the settings file.
      [[ $2 =~ ^[A-Za-z0-9@:/._+-]+$ ]] || fail "$1 has a character that is not allowed"
      name=${1#--}
      printf -v "${name//-/_}" '%s' "$2"
      shift 2
      ;;
    *) fail "unknown option $1. $usage" ;;
  esac
done
for name in public_url access_team_url access_audience allowed_email; do
  [[ -n ${!name} ]] || fail "--${name//_/-} is missing. $usage"
done

owner='' commit='' release='' previous_release='' new_unit='' new_helper_unit=''
new_meaning_socket_unit='' new_meaning_unit='' new_model_list=''
new_backup_program='' new_backup_unit='' new_backup_timer=''
temporary_paths=()
restart_needed=no helper_restart_needed=no meaning_restart_needed=no
# Why the code helper is left out. Empty: it is set up.
helper_problem=''

clean_up() {
  local path
  for path in "${temporary_paths[@]}"; do
    [[ ! -e $path ]] || rm --recursive "$path"
  done
}
trap clean_up EXIT

# On disk, so a run that stops halfway still leads to a restart by the next one.
note_restart() {
  restart_needed=yes
  [[ $dry_run == yes ]] || touch "$restart_marker"
  [[ -n $helper_problem ]] || note_helper_restart
}

check_node() {
  local version
  if id "$service_user" >/dev/null 2>&1; then
    version=$(runuser -u "$service_user" -- /usr/bin/node --version) ||
      fail "$service_user cannot run /usr/bin/node"
  else
    version=$(/usr/bin/node --version) || fail "/usr/bin/node does not run"
  fi
  [[ $version == v26.* ]] || fail "/usr/bin/node is $version, Gengar needs v26"
}

# set_up_directory path owner mode. Only for paths whose parent folder belongs to root.
set_up_directory() {
  local current
  current=$(stat --format '%U:%a' "$1" 2>/dev/null || true)
  [[ $current != "$2:$3" ]] || return 0
  change "make the folder $1, owned by $2, mode $3" \
    install --directory --owner "$2" --group "$2" --mode "$3" "$1"
}

# set_up_agent_directory path. Made by the service user itself. It could put a link there, which
# root would follow.
set_up_agent_directory() {
  local path=$1
  if [[ -d $state_directory ]] && runuser -u "$service_user" -- test -d "$path"; then return; fi
  # The server looks for its work folder only when it starts. A first run has no place for the note
  # yet, and starts the service anyway.
  [[ ! -d $install_directory ]] || note_restart
  change "make the folder $path, as $service_user" \
    runuser -u "$service_user" -- mkdir --mode 700 "$path"
}

set_up_role() {
  if ! role_exists; then
    change "create the Postgres role gengar, with no password and no special rights" \
      runuser -u postgres -- createuser --no-superuser --no-createdb --no-createrole gengar
    return
  fi
  local rights
  rights=$(ask_postgres postgres "select rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls from pg_roles where rolname = 'gengar'")
  [[ $rights == f ]] || fail "the Postgres role gengar has special rights, which it must not have"
}

# The database belongs to postgres until it is ready. Handing it over is the last step, so
# one that still belongs to postgres is unfinished.
set_up_database() {
  local database
  database=$(database_state gengar)
  case $database in
    gengar) return ;;
    unfinished) ;;
    '')
      change "create the Postgres database gengar" \
        runuser -u postgres -- createdb gengar "$database_mark"
      ;;
    *) fail "there is another database named gengar already, which this script did not make" ;;
  esac
  change "add the vector extension to it and give it to the role gengar, which alone can connect" \
    finish_database gengar
}

install_sandbox_packages() {
  # needrestart would otherwise restart other services after the install.
  NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive \
    apt-get install --yes --quiet=2 --no-install-recommends --no-upgrade bubblewrap socat
}

set_up_sandbox_packages() {
  if command -v bwrap >/dev/null && command -v socat >/dev/null; then return; fi
  change "install the packages bubblewrap and socat, which run the agent's commands in a sandbox" \
    install_sandbox_packages
}

write_sandbox_profile() {
  local new_file
  # AppArmor skips a name that starts with a dot. Moved into place once it is whole, because later
  # runs accept any profile they find there.
  new_file=$(mktemp "$(dirname "$sandbox_profile")/.bwrap.XXXXXX")
  temporary_paths+=("$new_file")
  cat >"$new_file" <<'PROFILE'
# Lets bwrap make the user namespace its sandbox needs. Every other program stays restricted.
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
PROFILE
  # Loaded first, so a profile that does not load is not left there as if it were done.
  apparmor_parser --replace --skip-cache "$new_file"
  chmod 644 "$new_file"
  mv "$new_file" "$sandbox_profile"
}

set_up_sandbox_profile() {
  local restricted
  # A kernel without this setting does not restrict user namespaces.
  restricted=$(sysctl --values --ignore kernel.apparmor_restrict_unprivileged_userns)
  if [[ $restricted != 1 || -e $sandbox_profile ]]; then return; fi
  change "write the AppArmor profile $sandbox_profile, which lets bwrap make a user namespace" \
    write_sandbox_profile
}

settings() {
  cat <<SETTINGS
GENGAR_PUBLIC_URL=$public_url
GENGAR_ACCESS_TEAM_URL=$access_team_url
GENGAR_ACCESS_AUDIENCE=$access_audience
GENGAR_ALLOWED_EMAIL=$allowed_email
GENGAR_DATABASE_URL=postgres://gengar@localhost/gengar?host=/var/run/postgresql
GENGAR_CONFIG_DIRECTORY=$state_directory/claude
GENGAR_MEANING_SOCKET=$meaning_socket
SETTINGS
  [[ -n $helper_problem ]] || helper_settings
}

write_settings() {
  local new_file
  new_file=$(mktemp "$settings_directory/.settings.XXXXXX")
  temporary_paths+=("$new_file")
  settings >"$new_file"
  mv "$new_file" "$settings_file"
}

set_up_settings() {
  if [[ -f $settings_file && $(<"$settings_file") == "$(settings)" ]]; then return; fi
  note_restart
  change "write the settings file $settings_file:"$'\n'"$(settings | sed 's/^/    /')" write_settings
}

# As the checkout's owner, never as root: building runs the project's packages.
as_owner() {
  runuser -u "$owner" -- env PATH=/usr/bin:/bin "$@"
}

read_commit() {
  owner=$(stat --format %U "$repository")
  [[ $owner != root ]] || fail "the checkout $repository belongs to root; run this from your own clone"
  commit=$(as_owner git -C "$repository" rev-parse HEAD)
  release=$install_directory/releases/$commit
  # Taken from the commit, and before the build.
  new_unit=$(as_owner git -C "$repository" show "$commit:deploy/praho/gengar.service")
  new_helper_unit=$(as_owner git -C "$repository" show "$commit:deploy/praho/gengar-code.service")
  new_meaning_socket_unit=$(as_owner git -C "$repository" show "$commit:deploy/praho/gengar-meaning.socket")
  new_meaning_unit=$(as_owner git -C "$repository" show "$commit:deploy/praho/gengar-meaning.service")
  new_backup_program=$(as_owner git -C "$repository" show "$commit:deploy/praho/gengar-backup.sh")
  new_backup_unit=$(as_owner git -C "$repository" show "$commit:deploy/praho/gengar-backup@.service")
  new_backup_timer=$(as_owner git -C "$repository" show "$commit:deploy/praho/gengar-backup.timer")
  new_model_list=$(as_owner git -C "$repository" show "$commit:deploy/praho/meaning-model-files.txt")
  if [[ -n $(as_owner git -C "$repository" status --porcelain) ]]; then
    echo "Note: uncommitted changes in $repository are not installed, only commit $commit."
  fi
}

# In the folder of the build. The library of the meaning model brings a part for browsers, which
# nothing here loads, and native code for every system.
leave_out_unused_code() {
  local native=node_modules/onnxruntime-node/bin/napi-v6 used
  used=$native/linux/$(as_owner node --print process.arch)
  [[ -d $used ]] || fail "onnxruntime-node has no code for this machine in $used"
  as_owner find "$native" -type f -not -path "$used/*" -delete
  as_owner find node_modules/onnxruntime-web -delete
}

install_release() {
  local build unfinished
  build=$(mktemp --directory)
  temporary_paths+=("$build")
  chown "$owner" "$build"
  as_owner git -C "$repository" archive --output "$build/source.tar" "$commit"
  as_owner mkdir "$build/gengar"
  as_owner tar --extract --file "$build/source.tar" --directory "$build/gengar"
  (
    cd "$build/gengar"
    as_owner npm ci --ignore-scripts --no-audit --no-fund --loglevel error
    as_owner npm run build --silent
    as_owner npm prune --omit=dev --ignore-scripts --no-audit --no-fund --loglevel error
    leave_out_unused_code
  )
  install --directory --mode 755 "$install_directory/releases"
  # Unpacked under another name first, so a copy that stops halfway is never taken for a release.
  unfinished=$(mktemp --directory "$install_directory/releases/.unfinished.XXXXXX")
  temporary_paths+=("$unfinished")
  # The owner reads the build and root only unpacks it: root would follow a link put there.
  as_owner tar --create --directory "$build/gengar" . |
    tar --extract --no-same-owner --no-same-permissions --directory "$unfinished"
  chmod --recursive u=rwX,go=rX "$unfinished"
  mv "$unfinished" "$release"
}

use_release() {
  ln --symbolic --force --no-dereference "$release" "$install_directory/current"
}

set_up_release() {
  if [[ ! -d $release ]]; then
    change "build commit $commit as $owner and install it in $release" install_release
  fi
  previous_release=$(readlink "$install_directory/current" 2>/dev/null || true)
  [[ $previous_release != "$release" ]] || return 0
  # A new release can change the tables, and the one before it cannot run on them then. Without a
  # release before there is nothing to save.
  if [[ -n $previous_release ]]; then
    change "back up the database before the release is switched" back_up_now setup
  fi
  note_restart
  note_meaning_restart
  change "make $commit the release in use" use_release
}

# Only after all restarts, since the service, the meaning model and the code helper may run from an
# older release until then. Keeps the release in use and the one before it.
delete_old_releases() {
  local old
  # When this run did not switch releases, it cannot tell which one came before.
  [[ -n $previous_release && $previous_release != "$release" ]] || return 0
  for old in "$install_directory"/releases/*; do
    if [[ -d $old && $old != "$release" && $old != "$previous_release" ]]; then
      change "delete the old release $old" rm --recursive "$old"
    fi
  done
}

set_up_unit() {
  if [[ -f $unit_file && $(<"$unit_file") == "$new_unit" ]]; then return; fi
  note_restart
  change "write the service file $unit_file" write_unit "$unit_file" "$new_unit"
}

restart_service() {
  local status
  systemctl daemon-reload
  # A start that kept failing before would otherwise be refused.
  systemctl reset-failed gengar 2>/dev/null || true
  systemctl restart gengar
  for _ in {1..30}; do
    status=$(curl --silent --output /dev/null --write-out '%{http_code}' http://127.0.0.1:4310/healthz || true)
    # 401: it is up, and it refuses a request with no login.
    if [[ $status == 401 ]]; then
      rm --force "$restart_marker"
      return
    fi
    sleep 1
  done
  fail "the service did not answer as expected within 30 seconds. See: journalctl -u gengar"
}

start_service() {
  local problem
  problem=$(secret_file_problem "$key_file")
  if [[ -n $problem ]]; then
    echo "The service is not started or restarted: $problem. Correct that, then run this again."
    return
  fi
  if [[ $restart_needed == yes || -e $restart_marker ]] || ! systemctl is-active --quiet gengar; then
    change "start the service with the current release and settings" restart_service
  fi
  if ! systemctl is-enabled --quiet gengar 2>/dev/null; then
    change "start the service at every boot" systemctl enable --quiet gengar
  fi
  # After the service, which runs without them, so that one that fails leaves it running. The code
  # helper is last, because it can fail for a login or a network that is gone.
  start_meaning_units
  delete_old_model_files
  [[ -n $helper_problem ]] || start_helper
  delete_old_releases
}

main() {
  need_root
  need_no_other_run
  # The other users this runs commands as may not be able to read the current folder.
  cd /
  helper_problem=$(login_problem)
  read_commit
  check_node
  set_up_user "$service_user" "$state_directory"
  set_up_directory "$state_directory" "$service_user" 700
  set_up_agent_directory "$state_directory/claude"
  set_up_agent_directory "$state_directory/work"
  set_up_directory "$settings_directory" root 755
  set_up_directory "$install_directory" root 755
  if [[ -n $helper_problem ]]; then
    echo "The code helper is left out: $helper_problem. Correct that, then run this again to use it."
    stop_helper_and_delete_copies
  else
    set_up_helper
  fi
  set_up_role
  set_up_database
  check_vector
  set_up_sandbox_packages
  set_up_sandbox_profile
  set_up_model_files
  set_up_backup
  set_up_release
  set_up_settings
  set_up_unit
  set_up_meaning_units
  [[ $dry_run == yes ]] || check_node
  start_backup_timer
  start_service
  warn_about_old_backup
  report_changes
}

# test-here.sh reads this file for its functions and starts nothing.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main; exit; fi
