#!/usr/bin/env bash
# Installs Gengar's web app and agent server on praho, or updates it to this checkout's commit.
# Run it again at any time: it changes only what differs. --dry-run lists the changes.
set -euo pipefail

directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repository=$(cd "$directory/../.." && pwd)
# shellcheck source=deploy/praho/common.sh
source "$directory/common.sh"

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
need_root

restart_needed=no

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
  local group
  for group in $(id --name --groups "$service_user"); do
    case $group in
      sudo | docker | lxd | adm) fail "$service_user is in the group $group, which it must not be" ;;
    esac
  done
}

# set_up_directory path owner mode
set_up_directory() {
  local current
  current=$(stat --format '%U:%a' "$1" 2>/dev/null || true)
  [[ $current != "$2:$3" ]] || return 0
  change "make the folder $1, owned by $2, mode $3" \
    install --directory --owner "$2" --group "$2" --mode "$3" "$1"
}

set_up_database() {
  local role=no database=no
  if role_exists; then role=yes; fi
  if database_exists; then database=yes; fi
  if [[ $role == no ]]; then
    change "create the Postgres role gengar, with no password and no special rights" \
      runuser -u postgres -- createuser --no-superuser --no-createdb --no-createrole gengar
  fi
  if [[ $database == no ]]; then
    change "create the Postgres database gengar, owned by that role" \
      runuser -u postgres -- createdb --owner gengar gengar
  fi
  if [[ $database == no || $(ask_postgres postgres "select has_database_privilege('public', 'gengar', 'connect')") == t ]]; then
    change "let only the role gengar connect to that database" \
      ask_postgres postgres 'revoke connect, temporary on database gengar from public'
  fi
  if [[ $database == no || $(ask_postgres gengar "select 1 from pg_extension where extname = 'vector'") != 1 ]]; then
    change "add the vector extension to that database" ask_postgres gengar 'create extension vector'
  fi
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
  settings >"$new_file"
  mv "$new_file" "$settings_file"
}

set_up_settings() {
  if [[ -f $settings_file && $(<"$settings_file") == "$(settings)" ]]; then return; fi
  change "write the settings file $settings_file:"$'\n'"$(settings | sed 's/^/    /')" write_settings
  restart_needed=yes
}

# As the checkout's owner, never as root: building runs the project's packages.
as_owner() {
  runuser -u "$owner" -- env PATH=/usr/bin:/bin "$@"
}

install_release() {
  local build
  build=$(mktemp --directory)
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
  install --directory --mode 755 "$install_directory" "$install_directory/releases"
  # Copied under another name first, so a copy that stops halfway is never taken for a release.
  local unfinished
  unfinished=$(mktemp --directory "$install_directory/releases/.unfinished.XXXXXX")
  cp --recursive --no-preserve=ownership "$build/gengar/." "$unfinished"
  chmod --recursive u=rwX,go=rX "$unfinished"
  mv "$unfinished" "$release"
  rm --recursive "$build"
}

use_release() {
  ln --symbolic --force --no-dereference "$release" "$install_directory/current"
}

set_up_release() {
  owner=$(stat --format %U "$repository")
  [[ $owner != root ]] || fail "the checkout $repository belongs to root; run this from your own clone"
  commit=$(as_owner git -C "$repository" rev-parse HEAD)
  release=$install_directory/releases/$commit
  if [[ -n $(as_owner git -C "$repository" status --porcelain) ]]; then
    echo "Note: uncommitted changes in $repository are not installed, only commit $commit."
  fi
  if [[ ! -d $release ]]; then
    change "build commit $commit as $owner and install it in $release" install_release
  fi
  if [[ $(readlink "$install_directory/current" 2>/dev/null) != "$release" ]]; then
    change "make $commit the release in use" use_release
    restart_needed=yes
  fi
}

set_up_unit() {
  if ! cmp --quiet "$directory/gengar.service" "$unit_file"; then
    change "write the service file $unit_file" install --mode 644 "$directory/gengar.service" "$unit_file"
    change "make systemd read it" systemctl daemon-reload
    restart_needed=yes
  fi
  if ! systemctl is-enabled --quiet gengar 2>/dev/null; then
    change "start the service at every boot" systemctl enable --quiet gengar
  fi
}

# Looks at the key file's owner and mode only, never inside it.
key_problem() {
  if [[ ! -f $key_file ]]; then
    echo "$key_file does not exist"
  elif [[ $(stat --format '%U:%a' "$key_file") != root:600 ]]; then
    echo "$key_file must belong to root with mode 600"
  fi
}

wait_until_it_answers() {
  local status
  for _ in {1..30}; do
    status=$(curl --silent --output /dev/null --write-out '%{http_code}' http://127.0.0.1:4310/healthz || true)
    # 401: it is up, and it refuses a request with no login.
    [[ $status != 401 ]] || return 0
    sleep 1
  done
  fail "the service did not answer as expected within 30 seconds. See: journalctl -u gengar"
}

start_service() {
  local problem
  problem=$(key_problem)
  if [[ -n $problem ]]; then
    echo "The service is not started: $problem. Save the key there, then run this again."
    return
  fi
  if [[ $restart_needed == yes ]] || ! systemctl is-active --quiet gengar; then
    change "start the service with these changes" systemctl restart gengar
    [[ $dry_run == yes ]] || wait_until_it_answers
  fi
}

check_node
set_up_user
set_up_directory "$state_directory" "$service_user" 700
set_up_directory "$state_directory/claude" "$service_user" 700
set_up_directory "$settings_directory" root 755
set_up_database
set_up_settings
set_up_release
set_up_unit
[[ $dry_run == yes ]] || check_node
start_service
report_changes
