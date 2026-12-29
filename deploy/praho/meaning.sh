# The steps for finding memories by meaning, for setup.sh: the extension vector and the files of the
# model. The names come from common.sh and setup.sh.
# shellcheck shell=bash disable=SC2154

models_directory=/usr/local/share/gengar-meaning-model
# In bytes, for all files of the model together. They have about 135 million.
largest_hand_over=200000000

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
  set_up_directory "$models_directory" root 755
  change "download the files of the meaning model as $owner, about 135 MB, and install them in $revision_directory" \
    install_model_files "$revision_directory"
}
