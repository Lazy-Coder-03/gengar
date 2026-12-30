# Shared by setup.sh, undo.sh, restore.sh and the files with the steps for each part.
# shellcheck shell=bash disable=SC2034

service_user=gengar
state_directory=/var/lib/gengar
settings_directory=/etc/gengar
settings_file=$settings_directory/settings.env
key_file=$settings_directory/api-key
install_directory=/opt/gengar
restart_marker=$install_directory/restart-needed
unit_file=/etc/systemd/system/gengar.service
sandbox_profile=/etc/apparmor.d/bwrap

helper_user=gengar-code
helper_state_directory=/var/lib/gengar-code
copies_directory=/var/lib/gengar-code-copies
login_directory=/etc/gengar-code
live_branches_file=$login_directory/live-branches
helper_socket=/run/gengar-code/helper.sock
helper_restart_marker=$install_directory/helper-restart-needed
helper_unit_file=/etc/systemd/system/gengar-code.service

# Written on the database when setup.sh creates it, to tell it from one made by hand.
database_mark='Gengar, made by setup.sh'

# Without a host the programs of Postgres read a file in the home of the user they run as, and gengar
# could send them to another database there.
export PGHOST=/var/run/postgresql

script_lock_file=/run/gengar-setup.lock
script_lock=''

dry_run=no
change_count=0

fail() {
  echo "Stopped: $1" >&2
  exit 1
}

# change "what it does" command [arguments]: the only way these scripts change anything.
change() {
  local description=$1
  shift
  change_count=$((change_count + 1))
  if [[ $dry_run == yes ]]; then
    echo "would: $description"
    return
  fi
  echo "$description"
  "$@"
}

need_root() {
  [[ $EUID -eq 0 ]] || fail "run this with sudo"
}

# Two of these scripts at once would undo each other's steps. A dry run changes nothing and needs none.
need_no_other_run() {
  [[ $dry_run == no ]] || return 0
  # Whoever can open the file could hold the lock.
  (umask 077 && : >>"$script_lock_file")
  exec {script_lock}>>"$script_lock_file"
  flock --nonblock "$script_lock" || fail "setup.sh, undo.sh or restore.sh is running already"
}

# as_user name command [arguments]: without the lock, which the command could otherwise hold on to.
as_user() (
  user=$1
  shift
  [[ -z $script_lock ]] || exec {script_lock}>&-
  exec runuser -u "$user" -- "$@"
)
as_service_user() { as_user "$service_user" "$@"; }

# set_up_user name home
set_up_user() {
  if ! id "$1" >/dev/null 2>&1; then
    change "create the Linux user $1, with no password and no login shell" \
      useradd --system --user-group --home-dir "$2" --shell /usr/sbin/nologin "$1"
    [[ $dry_run == no ]] || return 0
  fi
  local home group
  home=$(getent passwd "$1" | cut --delimiter : --fields 6)
  [[ $home == "$2" ]] || fail "there is another user named $1 already"
  for group in $(id --name --groups "$1"); do
    case $group in
      sudo | docker | lxd | adm) fail "$1 is in the group $group, which it must not be" ;;
    esac
  done
}

# write_unit path content
write_unit() {
  printf '%s\n' "$2" >"$1"
  chmod 644 "$1"
}

# secret_file_problem path. Looks at the file's owner and mode only, never inside it.
secret_file_problem() {
  if [[ ! -f $1 ]]; then
    echo "$1 does not exist"
  elif [[ $(stat --format '%U:%a' "$1") != root:600 ]]; then
    echo "$1 must belong to root with mode 600"
  fi
}

report_changes() {
  if ((change_count == 0)); then
    echo "Nothing to change."
  elif [[ $dry_run == yes ]]; then
    echo "$change_count changes would be made. Nothing was changed."
  else
    echo "$change_count changes made."
  fi
}

ask_postgres() {
  runuser -u postgres -- psql --no-psqlrc --tuples-only --no-align --dbname "$1" --command "$2"
}

# The database gengar is never opened as postgres once the role gengar owns it: the owner
# can plant code there that a superuser would run.
role_exists() {
  local found
  found=$(ask_postgres postgres "select 1 from pg_roles where rolname = 'gengar'") ||
    fail "Postgres does not answer"
  [[ $found == 1 ]]
}

# finish_database name: the last steps of a new database that still belongs to postgres.
finish_database() {
  ask_postgres "$1" 'create extension if not exists vector' ||
    fail "the extension vector could not be added. Install the package postgresql-16-pgvector and start again"
  ask_postgres postgres "revoke connect, temporary on database $1 from public"
  ask_postgres postgres "alter database $1 owner to gengar"
}

# database_state name
# Prints: gengar when the database is ready, unfinished when setup.sh made it and stopped before
# handing it over, other when it is someone else's, or nothing when there is none.
database_state() {
  local name=$1
  ask_postgres postgres "
    select case
      when shobj_description(oid, 'pg_database') is distinct from '$database_mark' then 'other'
      when pg_get_userbyid(datdba) = 'gengar' then 'gengar'
      when pg_get_userbyid(datdba) = 'postgres' then 'unfinished'
      else 'other'
    end
    from pg_database where datname = '$name'" ||
    fail "Postgres does not answer"
}
