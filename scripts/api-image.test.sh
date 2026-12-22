#!/usr/bin/env bash
# Tests for scripts/api-image.sh: it runs with stub docker and curl on PATH, and the tests check
# its verdict on the api's answers, what it publishes, the password it hands out and its clean-up.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=scripts/test-lib.sh
. "$here/test-lib.sh"

repo="$work/repo"
mkdir -p "$repo/scripts" "$work/bin"
cp "$here/api-image.sh" "$repo/scripts/"
# docker records every call; the build lists the temp dir and writes 100 numbered lines to stderr;
# Postgres saves the password it was given and the api its database URL; the api's log is 50
# numbered lines.
cat > "$work/bin/docker" << 'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$IMAGE_TEST_OUT/docker.calls"
case "$1:$*" in
  build:*)
    ls -A "$TMPDIR" > "$IMAGE_TEST_OUT/tmp-during-build"
    for i in $(seq 1 100); do echo "build line $i" >&2; done
    exit "${IMAGE_TEST_BUILD_RC:-0}"
    ;;
  run:*postgres:17-alpine*) printf '%s\n' "${POSTGRES_PASSWORD:-}" > "$IMAGE_TEST_OUT/pg.password" ;;
  run:*) printf '%s\n' "${DATABASE_URL:-}" > "$IMAGE_TEST_OUT/api.database-url" ;;
  logs:*) for i in $(seq 1 50); do echo "api log line $i"; done ;;
esac
exit 0
EOF
# curl records its URL and answers with IMAGE_TEST_HEALTH for /api/health and the status
# IMAGE_TEST_ME for /api/me.
cat > "$work/bin/curl" << 'EOF'
#!/usr/bin/env bash
for url; do :; done
echo "$url" >> "$IMAGE_TEST_OUT/curl.urls"
case "$url" in
  */api/health) printf '%s' "$IMAGE_TEST_HEALTH" ;;
  */api/me) printf '%s' "$IMAGE_TEST_ME" ;;
  *) exit 7 ;;
esac
EOF
chmod +x "$work/bin/"*

# run <case> [NAME=value...]: api-image.sh as t<case> on port 4430, the api answering health
# {"status":"ok"} and /api/me 401 unless the case says otherwise.
run() {
  local name=$1
  shift
  out="$work/out-$name"
  mkdir -p "$out/tmp"
  env IMAGE_TEST_HEALTH='{"status":"ok"}' IMAGE_TEST_ME=401 "$@" PATH="$work/bin:$PATH" IMAGE_TEST_OUT="$out" TMPDIR="$out/tmp" \
    bash "$repo/scripts/api-image.sh" "t$name" 4430 > "$out/stdout" 2> "$out/stderr"
  rc=$?
}
# made: the api, the Postgres and the network a run made; cleaned: its last two docker calls.
made() {
  local db api net
  db=$(sed -n -E 's/^run --rm -d --name ([^ ]+) .*postgres:17-alpine.*/\1/p' "$out/docker.calls")
  api=$(sed -n -E 's/^run -d --name ([^ ]+) .*/\1/p' "$out/docker.calls")
  net=$(sed -n -E 's/^network create ([^ ]+)$/\1/p' "$out/docker.calls")
  printf '%s %s %s' "$api" "$db" "$net"
}
cleaned() { tail -n 2 "$out/docker.calls" | tr '\n' '|'; }

run pass
expect "health {\"status\":\"ok\"} and a refused sign-in pass, with nothing of the build shown" \
  "$rc:$(tr '\n' '|' < "$out/stdout"):$(cat "$out/stderr")" '0:health={"status":"ok"} me=401|image=0|:'
expect "only the api's port is published, on 127.0.0.1" "$(grep -o -E ' -p [^ ]+' "$out/docker.calls")" " -p 127.0.0.1:4430:8080"
expect "it asks only there" "$(sort -u "$out/curl.urls" | tr '\n' ' ')" \
  "http://127.0.0.1:4430/api/health http://127.0.0.1:4430/api/me "
read -r api db net <<< "$(made)"
expect "Postgres is the pinned image, on the network the run made, given its password by name" \
  "$(grep -c -E "^run --rm -d --name $db --network $net -p 127\.0\.0\.1:4430:8080 -e POSTGRES_PASSWORD postgres:17-alpine@sha256:[0-9a-f]{64}$" "$out/docker.calls")" "1"
expect "the api is the image just built, in Postgres's network, listening on every interface there" \
  "$(grep -c -x -F -e "build -f api/Dockerfile -t archive-api-tpass ." -e "run -d --name $api --network container:$db -e HOST=0.0.0.0 -e DATABASE_URL -e ARCHIVE_DEV_ACCOUNT=owner@example.com:owner archive-api-tpass" "$out/docker.calls")" \
  "2"
pw=$(cat "$out/pg.password")
expect "the api reaches Postgres on loopback with its password" "$(sed "s#:$pw@#:<pw>@#" "$out/api.database-url")" \
  "postgres://postgres:<pw>@127.0.0.1:5432/postgres?sslmode=disable"
expect "the password is random and never printed, nor on docker's command line" \
  "$([[ $pw =~ ^[0-9a-f]{32}$ ]] && ! grep -q -F -e "$pw" "$out/stdout" "$out/stderr" "$out/docker.calls" && echo hidden)" "hidden"
expect "both containers and the network are removed" "$(cleaned)" "rm -f $api $db|network rm $net|"
# during: what the temp dir held while the build ran, with the random end of each name dropped.
during() { sed -E 's/^(archive-api-t[a-z]+-build\.).+$/\1*/' "$out/tmp-during-build" | tr '\n' '|'; }
expect "the build's log is a temp file while the build runs" "$(during)" "archive-api-tpass-build.*|"
expect "and is gone at the end" "$(ls -A "$out/tmp")" ""

run signin IMAGE_TEST_ME=200
read -r api db net <<< "$(made)"
expect "a sign-in that works off loopback fails, with the api's last 40 log lines" \
  "$rc:$(tr '\n' '|' < "$out/stdout"):$(grep '^logs ' "$out/docker.calls")" \
  "1:health={\"status\":\"ok\"} me=200|$(seq 11 50 | sed 's/^/api log line /' | tr '\n' '|')image=1|:logs $api"
expect "and still removes both containers and the network" "$(cleaned)" "rm -f $api $db|network rm $net|"
next=$(cat "$out/pg.password")
expect "each run gets a new password" "$([[ $next =~ ^[0-9a-f]{32}$ ]] && [ "$next" != "$pw" ] && echo new)" "new"

for me in 000 403 500; do
  run "me$me" IMAGE_TEST_ME=$me
  expect "an /api/me answer of $me fails" "$rc:$(tail -n 1 "$out/stdout")" "1:image=1"
done
run extra IMAGE_TEST_HEALTH='{"status":"ok","version":"1"}'
expect "a health answer with more in it fails" "$rc:$(tail -n 1 "$out/stdout")" "1:image=1"
run down IMAGE_TEST_HEALTH=''
expect "an empty health answer fails" "$rc:$(tail -n 1 "$out/stdout")" "1:image=1"

run build IMAGE_TEST_BUILD_RC=1
expect "a failed build fails before anything starts, shows the last 80 lines of docker's output, and still cleans up" \
  "$rc:$(tr '\n' '|' < "$out/stdout"):$(sed -E 's/-[0-9]+( |$)/-<pid>\1/g' "$out/docker.calls" | tr '\n' '|')" \
  "1:$(seq 21 100 | sed 's/^/build line /' | tr '\n' '|')image=1|:build -f api/Dockerfile -t archive-api-tbuild .|rm -f archive-api-tbuild-api-<pid> archive-api-tbuild-db-<pid>|network rm archive-api-tbuild-<pid>|"
expect "and removes the build's log, the one temp file it made" "$(during):$(ls -A "$out/tmp")" "archive-api-tbuild-build.*|:"

# usage <args...>: api-image.sh's status and whether it called docker.
usage() {
  out="$work/out-usage$count"
  mkdir -p "$out"
  env PATH="$work/bin:$PATH" IMAGE_TEST_OUT="$out" bash "$repo/scripts/api-image.sh" "$@" > /dev/null 2>&1
  echo "$?:$([ -e "$out/docker.calls" ] && echo docker)"
}
expect "a name with a slash is a usage error, before docker runs" "$(usage a/b 4430)" "2:"
expect "and so is an empty name" "$(usage "" 4430)" "2:"
expect "and a port that isn't a number" "$(usage tport 44x0)" "2:"
expect "and a missing port" "$(usage tport)" "2:"

finish api-image
