# Shared by setup.sh and undo.sh.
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

# Written on the database when setup.sh creates it, to tell it from one made by hand.
database_mark='Gengar, made by setup.sh'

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

# Prints: gengar when the database is ready, unfinished when setup.sh made it and stopped before
# handing it over, other when it is someone else's, or nothing when there is none.
database_state() {
  ask_postgres postgres "
    select case
      when shobj_description(oid, 'pg_database') is distinct from '$database_mark' then 'other'
      when pg_get_userbyid(datdba) = 'gengar' then 'gengar'
      when pg_get_userbyid(datdba) = 'postgres' then 'unfinished'
      else 'other'
    end
    from pg_database where datname = 'gengar'" ||
    fail "Postgres does not answer"
}
