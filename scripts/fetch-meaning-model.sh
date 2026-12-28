#!/usr/bin/env bash
# Downloads the files of the meaning model into a new folder and checks the hash of each one.
set -euo pipefail

model=Xenova/multilingual-e5-small
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
# In bytes. The largest file has 118 million.
largest_download=150000000
list=$repo/deploy/praho/meaning-model-files.txt

fail() {
  echo "Stopped: $1" >&2
  exit 1
}

if (($# != 1)) || [[ -z $1 ]]; then
  echo "Usage: $0 <new or empty folder outside the repo>" >&2
  exit 2
fi
# Links are followed, because one can lead into the repo.
folder=$(realpath --canonicalize-missing -- "$1")
case $folder/ in
  "$repo"/*) fail "$folder lies in the repo" ;;
esac
mkdir -p -- "$folder"
# Its owner could exchange a file after its hash was checked.
[[ -O $folder ]] || fail "$folder belongs to another user"
# Whatever is in the folder at the end came from here, so a failure can take all of it away.
[[ -z $(ls -A -- "$folder") ]] || fail "$folder is not empty"

revision=$(sed --quiet 's/^revision //p' "$list")
mapfile -t lines < <(grep --invert-match '^revision ' "$list")

remove_files() {
  local line path
  for line in "${lines[@]}"; do
    path=${line#*  }
    rm -f -- "$folder/$path" "$folder/$path.unfinished"
    if [[ $path == */* && -d $folder/${path%/*} ]]; then rmdir -- "$folder/${path%/*}"; fi
  done
}
trap remove_files EXIT
# Without these, a signal would end the script before the files are removed.
trap 'exit 130' INT
trap 'exit 143' TERM

for line in "${lines[@]}"; do
  hash=${line%%  *}
  path=${line#*  }
  unfinished=$folder/$path.unfinished
  echo "Downloading $path"
  mkdir -p -- "$(dirname -- "$unfinished")"
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 20 --speed-limit 1000 --speed-time 60 --retry 2 --max-filesize "$largest_download" \
    --output "$unfinished" "https://huggingface.co/$model/resolve/$revision/$path" ||
    fail "$path could not be downloaded"
  [[ -f $unfinished ]] || fail "$path is missing after its download"
  sha256sum --check --status <<<"$hash  $unfinished" || fail "$path has the wrong hash"
done

# Only a complete set gets the names that the process looks for.
for line in "${lines[@]}"; do
  path=${line#*  }
  mv -- "$folder/$path.unfinished" "$folder/$path"
done
trap - EXIT

echo "All files are in place. For the tests with the real model:"
printf 'export GENGAR_MEANING_MODEL_DIRECTORY=%q\n' "$folder"
