# Shared by setup.sh and undo.sh.
# shellcheck shell=bash disable=SC2034

service_user=gengar
state_directory=/var/lib/gengar
settings_directory=/etc/gengar
settings_file=$settings_directory/settings.env
key_file=$settings_directory/api-key
install_directory=/opt/gengar
unit_file=/etc/systemd/system/gengar.service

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

role_exists() {
  [[ $(ask_postgres postgres "select 1 from pg_roles where rolname = 'gengar'") == 1 ]]
}

database_exists() {
  [[ $(ask_postgres postgres "select 1 from pg_database where datname = 'gengar'") == 1 ]]
}
