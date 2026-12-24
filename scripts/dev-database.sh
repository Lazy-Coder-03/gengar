#!/usr/bin/env bash
# Starts and stops the development database, a container only this machine can reach.
set -euo pipefail

container=gengar-dev-pg
ready_within_seconds=60

find_container() {
  docker ps --all --quiet --filter "name=^/${container}$"
}

# Over TCP: on its first start the image runs a temporary server that answers on the socket only.
accepts_connections() {
  docker exec "$container" pg_isready --quiet --host 127.0.0.1 --username gengar
}

wait_until_ready() {
  SECONDS=0
  until accepts_connections; do
    if ((SECONDS >= ready_within_seconds)); then
      echo "$container did not accept connections within $ready_within_seconds seconds" >&2
      exit 1
    fi
    sleep 1
  done
}

create_test_database() {
  local found
  found=$(docker exec "$container" psql --host 127.0.0.1 --username gengar --dbname gengar \
    --tuples-only --no-align --command "select 1 from pg_database where datname = 'gengar_test'")
  if [[ -n "$found" ]]; then return; fi
  docker exec "$container" createdb --host 127.0.0.1 --username gengar gengar_test
}

# The tests save often, and nothing in here has to outlive a crash, so no save waits for the disk.
save_without_waiting() {
  docker exec "$container" psql --host 127.0.0.1 --username gengar --dbname gengar --quiet \
    --command 'alter system set fsync = off' --command 'select pg_reload_conf()' >/dev/null
}

start() {
  local found
  found=$(find_container)
  if [[ -n "$found" ]]; then
    docker start "$container" >/dev/null
  else
    docker run --detach --name "$container" \
      --memory 512m \
      --publish 127.0.0.1:55432:5432 \
      --env POSTGRES_USER=gengar \
      --env POSTGRES_DB=gengar \
      --env POSTGRES_HOST_AUTH_METHOD=trust \
      --volume gengar-dev-pg16-data:/var/lib/postgresql/data \
      pgvector/pgvector:pg16 >/dev/null
  fi
  wait_until_ready
  save_without_waiting
  create_test_database
  echo "$container is ready on 127.0.0.1:55432"
}

stop() {
  local found
  found=$(find_container)
  if [[ -z "$found" ]]; then
    echo "There is no container $container to stop"
    return
  fi
  docker stop "$container" >/dev/null
  echo "$container is stopped"
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  *)
    echo "Usage: $0 start|stop" >&2
    exit 2
    ;;
esac
