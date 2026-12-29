# The steps for finding memories by meaning, for setup.sh and undo.sh: the extension vector, the files
# of the model and its units. The names come from common.sh and setup.sh.
# shellcheck shell=bash disable=SC2154

models_directory=/usr/local/share/gengar-meaning-model
# In bytes, for all files of the model together. They have about 135 million.
largest_hand_over=200000000

meaning_socket_directory=/run/gengar-meaning
# shellcheck disable=SC2034 # setup.sh writes it into the settings
meaning_socket=$meaning_socket_directory/embed.sock
meaning_socket_unit_file=/etc/systemd/system/gengar-meaning.socket
meaning_unit_file=/etc/systemd/system/gengar-meaning.service
meaning_restart_marker=$install_directory/meaning-restart-needed

# vector_is_new_enough version
vector_is_new_enough() {
  [[ $1 =~ ^([0-9]+)\.([0-9]+) ]] && ((BASH_REMATCH[1] > 0 || BASH_REMATCH[2] >= 6))
}

# As gengar, because the owner of the database could have planted code there that a superuser would
# run. So a person decides about the one command that needs a superuser.
check_vector() {
  # A first dry run has no database to ask.
  if [[ $dry_run == yes ]]; then
    echo "would: check as $service_user that the database gengar has the extension vector 0.6.0 or newer"
    return
  fi
  local found command='' warning
  warning="The database belongs to the service, so do not follow anything that psql prints there."
  # What the database says is not shown, because its owner could send any text and control characters to
  # the terminal of root.
  found=$(runuser -u "$service_user" -- psql --no-psqlrc --tuples-only --no-align --dbname gengar --command \
    "select extversion, nspname from pg_extension join pg_namespace on pg_namespace.oid = extnamespace where extname = 'vector'" 2>/dev/null) ||
    fail "Postgres does not answer $service_user. To see why, run this:
  sudo -u $service_user psql --no-psqlrc --dbname gengar --command 'select 1' 2>&1 | cat --show-nonprinting
$warning"
  if [[ -z $found ]]; then
    command='create extension vector with schema public'
  elif ! vector_is_new_enough "${found%%|*}"; then
    command='alter extension vector update'
  elif [[ ${found#*|} != public ]]; then
    command='alter extension vector set schema public'
  fi
  [[ -z $command ]] || fail "the database gengar needs the extension vector 0.6.0 or newer in the schema public.
Install the package postgresql-16-pgvector, then run this and start again:
  sudo -u postgres psql --no-psqlrc --dbname gengar --command '$command' 2>&1 | cat --show-nonprinting
$warning"
}

# model_files_problem folder. One line on what is wrong there, or nothing when it holds exactly the
# files of the list.
model_files_problem() {
  local folder=$1 files hash path unexpected
  local known=()
  if [[ ! -d $folder ]]; then
    echo "$folder is missing"
    return
  fi
  files=$(grep --invert-match '^revision ' <<<"$new_model_list")
  while read -r hash path; do
    known+=(-not -path "$folder/$path")
  done <<<"$files"
  # The x at the end keeps the line breaks of a name, which $( ) would cut off.
  unexpected=$(find "$folder" -not -type d "${known[@]}" -printf '%Px' -quit) ||
    fail "$folder could not be read"
  if [[ -n $unexpected ]]; then
    # Quoted, so that a name cannot send control characters to the terminal.
    printf '%q is not in the list\n' "${unexpected%x}"
    return
  fi
  while read -r hash path; do
    if [[ -L $folder/$path ]]; then
      echo "$path is a link"
    elif [[ ! -f $folder/$path ]]; then
      echo "$path is missing"
    elif ! sha256sum --check --status <<<"$hash  $folder/$path"; then
      echo "$path has the wrong hash"
    else
      continue
    fi
    return
  done <<<"$files"
}

install_model_files() {
  local revision_directory=$1 download unfinished problem
  local names=()
  download=$(mktemp --directory)
  temporary_paths+=("$download")
  chown "$owner" "$download"
  # What it prints is for a developer. Its errors name the file.
  as_owner "$repository/scripts/fetch-meaning-model.sh" "$download" >/dev/null ||
    fail "the files of the meaning model could not be downloaded"
  unfinished=$(mktemp --directory "$models_directory/.unfinished.XXXXXX")
  temporary_paths+=("$unfinished")
  mapfile -t names < <(sed --quiet 's|^[0-9a-f]\{64\}  |./|p' <<<"$new_model_list")
  ((${#names[@]} > 0)) || fail "meaning-model-files.txt names no file"
  # As for a release, the owner reads the files and root only unpacks them. Root takes those of the
  # list alone, whatever else is handed over, and stops at the limit, since the owner decides how large
  # they are.
  as_owner tar --create --directory "$download" . |
    head --bytes "$largest_hand_over" |
    tar --extract --no-same-owner --no-same-permissions --no-recursion \
      --directory "$unfinished" "${names[@]}" ||
    fail "the files of the meaning model could not be copied to $models_directory, or are larger than $largest_hand_over bytes"
  # Again, and here: the owner could change them until root had its own copy.
  problem=$(model_files_problem "$unfinished")
  [[ -z $problem ]] || fail "the files of the meaning model are not right: $problem"
  find "$unfinished" -type d -exec chmod 755 {} +
  find "$unfinished" -type f -exec chmod 644 {} +
  # One that is there was found to be wrong.
  [[ ! -e $revision_directory ]] || rm --recursive "$revision_directory"
  mv --no-target-directory "$unfinished" "$revision_directory"
}

set_up_model_files() {
  local revision revision_directory problem
  revision=$(sed --quiet 's/^revision //p' <<<"$new_model_list")
  # It becomes the name of a folder that is deleted when its files are wrong.
  [[ $revision =~ ^[0-9a-f]{40}$ ]] || fail "meaning-model-files.txt does not name one revision"
  revision_directory=$models_directory/$revision
  problem=$(model_files_problem "$revision_directory")
  [[ -n $problem ]] || return 0
  # A process that runs has read the files that are replaced.
  note_meaning_restart
  set_up_directory "$models_directory" root 755
  change "download the files of the meaning model as $owner, about 135 MB, and install them in $revision_directory" \
    install_model_files "$revision_directory"
}

# On disk and apart from the server's marker, so that a new unit leaves the server alone.
note_meaning_restart() {
  meaning_restart_needed=yes
  [[ $dry_run == yes ]] || touch "$meaning_restart_marker"
}

set_up_meaning_units() {
  if [[ ! -f $meaning_socket_unit_file || $(<"$meaning_socket_unit_file") != "$new_meaning_socket_unit" ]]; then
    note_meaning_restart
    change "write the socket file $meaning_socket_unit_file" \
      write_unit "$meaning_socket_unit_file" "$new_meaning_socket_unit"
  fi
  if [[ ! -f $meaning_unit_file || $(<"$meaning_unit_file") != "$new_meaning_unit" ]]; then
    note_meaning_restart
    change "write the service file $meaning_unit_file" write_unit "$meaning_unit_file" "$new_meaning_unit"
  fi
}

# The socket first, or a connection would start the process again.
stop_meaning_units() {
  systemctl stop gengar-meaning.socket && systemctl stop gengar-meaning.service
}

restart_meaning_units() {
  systemctl daemon-reload
  # systemd opens no socket for a process that runs already.
  stop_meaning_units || fail "the meaning model could not be stopped. The service runs"
  # After too many failed starts systemd would otherwise refuse the next one.
  systemctl reset-failed gengar-meaning.socket 2>/dev/null || true
  systemctl reset-failed gengar-meaning.service 2>/dev/null || true
  systemctl start gengar-meaning.socket ||
    fail "the socket of the meaning model did not open. The service runs without the model. See: journalctl -u gengar-meaning.socket"
  rm --force "$meaning_restart_marker"
}

start_meaning_units() {
  if [[ $meaning_restart_needed == yes || -e $meaning_restart_marker ]] ||
    ! systemctl is-active --quiet gengar-meaning.socket; then
    change "open the socket of the meaning model, whose first connection starts it with the current release" \
      restart_meaning_units
  fi
  if ! systemctl is-enabled --quiet gengar-meaning.socket 2>/dev/null; then
    change "open the socket of the meaning model at every boot" systemctl enable --quiet gengar-meaning.socket
  fi
}

# Only after the units use the new files. Takes the files of other revisions, and what a run left that
# was killed while it copied. Nothing forbids two runs of setup.sh at once, so what changed within the
# last day stays: the other run may still need it.
delete_old_model_files() {
  local revision old_folders old
  # A first dry run has no folder yet.
  [[ -d $models_directory ]] || return 0
  revision=$(sed --quiet 's/^revision //p' <<<"$new_model_list")
  old_folders=$(find "$models_directory" -mindepth 1 -maxdepth 1 -type d -not -name "$revision" -mmin +1440) ||
    fail "$models_directory could not be read"
  [[ -n $old_folders ]] || return 0
  while read -r old; do
    change "delete the old files of the meaning model in $old" rm --recursive "$old"
  done <<<"$old_folders"
}

meaning_units_are_stopped() {
  local unit state
  for unit in gengar-meaning.socket gengar-meaning.service; do
    state=$(systemctl show "$unit" --property ActiveState --value) ||
      fail "systemd does not say whether the meaning model runs"
    [[ $state == inactive || $state == failed ]] || return 1
  done
}

remove_meaning_model() {
  local file folder
  if ! meaning_units_are_stopped; then
    change "stop the meaning model and close its socket" stop_meaning_units ||
      fail "the meaning model could not be stopped"
  fi
  if systemctl is-enabled --quiet gengar-meaning.socket 2>/dev/null; then
    change "no longer open the socket of the meaning model at boot" \
      systemctl disable --quiet gengar-meaning.socket
  fi
  for file in "$meaning_socket_unit_file" "$meaning_unit_file"; do
    if [[ -f $file ]]; then
      change "delete $file" rm "$file"
      change "make systemd forget it" systemctl daemon-reload
    fi
  done
  for folder in "$meaning_socket_directory" "$models_directory"; do
    [[ ! -d $folder ]] || change "delete $folder" rm --recursive "$folder"
  done
}
