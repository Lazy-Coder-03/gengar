#!/usr/bin/env bash
# Installs Gengar's web app and agent server on praho, or updates it to this checkout's commit.
# Run it again at any time: it changes only what differs. --dry-run lists the changes.
# shellcheck disable=SC2317,SC2329 # it cannot see the functions called through change and trap
set -euo pipefail

directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repository=$(cd "$directory/../.." && pwd)
# shellcheck source=deploy/praho/common.sh
source "$directory/common.sh"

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

owner='' commit='' release='' previous_release='' new_unit=''
temporary_paths=()
restart_needed=no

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

set_up_user() {
  if ! id "$service_user" >/dev/null 2>&1; then
    change "create the Linux user $service_user, with no password and no login shell" \
      useradd --system --user-group --home-dir "$state_directory" --shell /usr/sbin/nologin "$service_user"
    [[ $dry_run == no ]] || return 0
  fi
  local home group
  home=$(getent passwd "$service_user" | cut --delimiter : --fields 6)
  [[ $home == "$state_directory" ]] || fail "there is another user named $service_user already"
  for group in $(id --name --groups "$service_user"); do
    case $group in
      sudo | docker | lxd | adm) fail "$service_user is in the group $group, which it must not be" ;;
    esac
  done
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

finish_database() {
  ask_postgres gengar 'create extension if not exists vector'
  ask_postgres postgres 'revoke connect, temporary on database gengar from public'
  ask_postgres postgres 'alter database gengar owner to gengar'
}

# The database belongs to postgres until it is ready. Handing it over is the last step, so
# one that still belongs to postgres is unfinished.
set_up_database() {
  local database
  database=$(database_state)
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
    finish_database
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
SETTINGS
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
  if [[ -n $(as_owner git -C "$repository" status --porcelain) ]]; then
    echo "Note: uncommitted changes in $repository are not installed, only commit $commit."
  fi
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
  note_restart
  change "make $commit the release in use" use_release
}

# Only after a restart, since the service may run from an older release until then. Keeps the
# release in use and the one before it.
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

write_unit() {
  printf '%s\n' "$new_unit" >"$unit_file"
  chmod 644 "$unit_file"
}

set_up_unit() {
  if [[ -f $unit_file && $(<"$unit_file") == "$new_unit" ]]; then return; fi
  note_restart
  change "write the service file $unit_file" write_unit
}

# Looks at the key file's owner and mode only, never inside it.
key_problem() {
  if [[ ! -f $key_file ]]; then
    echo "$key_file does not exist"
  elif [[ $(stat --format '%U:%a' "$key_file") != root:600 ]]; then
    echo "$key_file must belong to root with mode 600"
  fi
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
  problem=$(key_problem)
  if [[ -n $problem ]]; then
    echo "The service is not started or restarted: $problem. Correct that, then run this again."
    return
  fi
  if [[ $restart_needed == yes || -e $restart_marker ]] || ! systemctl is-active --quiet gengar; then
    change "start the service with the current release and settings" restart_service
    delete_old_releases
  fi
  if ! systemctl is-enabled --quiet gengar 2>/dev/null; then
    change "start the service at every boot" systemctl enable --quiet gengar
  fi
}

main() {
  need_root
  # The other users this runs commands as may not be able to read the current folder.
  cd /
  read_commit
  check_node
  set_up_user
  set_up_directory "$state_directory" "$service_user" 700
  set_up_agent_directory "$state_directory/claude"
  set_up_agent_directory "$state_directory/work"
  set_up_directory "$settings_directory" root 755
  set_up_directory "$install_directory" root 755
  set_up_role
  set_up_database
  set_up_sandbox_packages
  set_up_sandbox_profile
  set_up_release
  set_up_settings
  set_up_unit
  [[ $dry_run == yes ]] || check_node
  start_service
  report_changes
}

main; exit
