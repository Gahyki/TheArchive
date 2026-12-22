#!/usr/bin/env bash
# Tests for scripts/dev.sh: it runs in a throwaway repo with stub gradlew, java, npx and mise on
# PATH, and the tests check what each process gets, which web it serves, how dev.sh ends, and that
# it runs itself again under mise with its argument.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# Already under mise, so dev.sh never runs itself again, but where a case empties this.
export ARCHIVE_UNDER_MISE=1
# shellcheck source=scripts/test-lib.sh
. "$here/test-lib.sh"
# Stubs dev.sh left running are stopped at the end.
cleanup() {
  local f pid
  for f in "$work"/out-*/*.pid; do
    [ -f "$f" ] || continue
    pid=$(cat "$f")
    case "$(ps -o comm= -p "$pid" 2> /dev/null)" in *sleep) kill "$pid" ;; esac
  done
  rm -rf "$work"
}
trap cleanup EXIT

repo="$work/repo"
mkdir -p "$repo/scripts" "$work/bin"
cp "$here/dev.sh" "$here/dev-lib.sh" "$here/check-web-build.sh" "$repo/scripts/"
printf '#!/usr/bin/env bash\nexit 0\n' > "$repo/gradlew"
# Each process writes its env and pid. The api stops first, once the others are up, and dev.sh
# must then stop them and end with its status.
cat > "$work/bin/java" << 'EOF'
#!/usr/bin/env bash
case "$*" in
  "-jar store/build/libs/archive-store.jar") role=store ;;
  "-jar api/build/libs/archive-api.jar") role=api ;;
  *) exit 99 ;;
esac
env | LC_ALL=C sort > "$DEV_TEST_OUT/$role.env"
echo $$ > "$DEV_TEST_OUT/$role.pid"
if [ "$role" = api ]; then
  for _ in $(seq 1 100); do
    [ -f "$DEV_TEST_OUT/store.pid" ] && [ -f "$DEV_TEST_OUT/web.pid" ] && break
    sleep 0.1
  done
  exit 7
fi
exec sleep 30
EOF
# vite build writes a built app holding DEV_TEST_BUILT; vite and vite preview run like the store.
cat > "$work/bin/npx" << 'EOF'
#!/usr/bin/env bash
echo "$*" >> "$DEV_TEST_OUT/web.calls"
if [ "$*" = "vite build" ]; then
  env | LC_ALL=C sort > "$DEV_TEST_OUT/build.env"
  mkdir -p dist/assets
  printf '%s\n' "${DEV_TEST_BUILT:-const a=1;}" > dist/assets/index.js
  exit 0
fi
env | LC_ALL=C sort > "$DEV_TEST_OUT/web.env"
echo $$ > "$DEV_TEST_OUT/web.pid"
exec sleep 30
EOF
# mise exec <tool>... -- <command>: records the call and runs the command. A call without
# ARCHIVE_UNDER_MISE=1 would run the script again forever, so it stops there.
cat > "$work/bin/mise" << 'EOF'
#!/usr/bin/env bash
[ "${ARCHIVE_UNDER_MISE:-}" = 1 ] || { echo "mise got no ARCHIVE_UNDER_MISE=1: the script would run itself again forever" >&2; exit 97; }
printf '%s\n' "$*" >> "$DEV_TEST_OUT/mise.calls"
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
exec "$@"
EOF
chmod +x "$repo/gradlew" "$work/bin/java" "$work/bin/npx" "$work/bin/mise"
# A key as people paste it, on one line with literal \n. Put together here so this file holds
# no whole key header.
pem="-----BEGIN PRIVATE"" KEY-----\\nMC4CAQAwBQYDK2VwBCIEIA\\n-----END PRIVATE"" KEY-----"
cat > "$repo/.env" << EOF
HOST=127.0.0.1
ARCHIVE_WEB_PORT=4300
ARCHIVE_API_PORT=4301
ARCHIVE_STORE_PORT=4302
ARCHIVE_STORE_URL=http://127.0.0.1:4302
ARCHIVE_STORE_QUOTA_BYTES=1000
ARCHIVE_GRANT_PRIVATE_KEY=$pem
DATABASE_URL=postgres://u:fake-env-password@127.0.0.1:5432/envdb
ARCHIVE_DEV_ACCOUNT=owner@example.com:owner
ARCHIVE_SESSION_SECRET=fake-session-secret
EOF
# The shell's own values win over .env's, so none of the test's may come from this shell. One is
# set here, as a developer's shell might, so the clearing is tested in every shell.
export ARCHIVE_STORE_URL=http://127.0.0.1:4399
while IFS='=' read -r name _; do [ -n "$name" ] && unset "$name"; done < "$repo/.env"

# run <case> <args...>: dev.sh with the stubs, from another dir; the shell exports DATABASE_URL
# (.env has another) and the OIDC client secret (.env has none), as a developer's might. A bound
# in place of timeout(1), which macOS lacks: it is stopped after 20 s.
run() {
  local name=$1 pid n=0
  shift
  out="$work/out-$name"
  mkdir -p "$out"
  rm -rf "$repo/dist"
  (cd "$work" && exec env PATH="$work/bin:$PATH" DEV_TEST_OUT="$out" \
    DATABASE_URL=postgres://u:fake-password@127.0.0.1:5432/db ARCHIVE_OIDC_CLIENT_SECRET=fake-client-secret \
    bash "$repo/scripts/dev.sh" "$@") \
    > "$out/stdout" 2> "$out/stderr" &
  pid=$!
  while kill -0 "$pid" 2> /dev/null && [ $n -lt 200 ]; do
    sleep 0.1
    n=$((n + 1))
  done
  [ $n -lt 200 ] || kill "$pid" 2> /dev/null
  wait "$pid"
  rc=$?
}
# pairs <names> <env file>: the NAME=value lines for those names, on one line; names: the names.
pairs() { if [ -f "$2" ]; then grep -E "^($1)=" "$2" | tr '\n' ' '; else printf 'not started'; fi; }
names() { if [ -f "$2" ]; then grep -o -E "^($1)=" "$2" | tr -d = | tr '\n' ' '; else printf 'not started'; fi; }
# started: the processes that started, by the pid files they wrote.
started() {
  local role list=""
  for role in store api web; do [ -f "$out/$role.pid" ] && list="$list$role "; done
  printf '%s' "$list"
}
SECRETS='ARCHIVE_GRANT_PRIVATE_KEY|DATABASE_URL|ARCHIVE_DEV_ACCOUNT|ARCHIVE_OIDC_CLIENT_SECRET|ARCHIVE_SESSION_SECRET'
SETTINGS='HOST|ARCHIVE_WEB_PORT|ARCHIVE_API_PORT|ARCHIVE_STORE_PORT|ARCHIVE_STORE_URL|ARCHIVE_STORE_QUOTA_BYTES'

run dev
expect "dev.sh ends with the status of the first process to stop" "$rc" "7"
expect "the store gets none of the api's secrets, from .env or the shell" "$(names "$SECRETS" "$out/store.env")" ""
expect "the web gets none of the api's secrets, from .env or the shell" "$(names "$SECRETS" "$out/web.env")" ""
expect "the api gets them all" "$(names "$SECRETS" "$out/api.env")" \
  "ARCHIVE_DEV_ACCOUNT ARCHIVE_GRANT_PRIVATE_KEY ARCHIVE_OIDC_CLIENT_SECRET ARCHIVE_SESSION_SECRET DATABASE_URL "
expect "the shell's DATABASE_URL wins over .env's" "$(pairs DATABASE_URL "$out/api.env")" \
  "DATABASE_URL=postgres://u:fake-password@127.0.0.1:5432/db "
expect "the store gets every other setting from .env" "$(pairs "$SETTINGS" "$out/store.env")" \
  "ARCHIVE_API_PORT=4301 ARCHIVE_STORE_PORT=4302 ARCHIVE_STORE_QUOTA_BYTES=1000 ARCHIVE_STORE_URL=http://127.0.0.1:4302 ARCHIVE_WEB_PORT=4300 HOST=127.0.0.1 "
expect "the web gets only the listen address, the ports and the store's URL" "$(pairs "$SETTINGS" "$out/web.env")" \
  "ARCHIVE_API_PORT=4301 ARCHIVE_STORE_PORT=4302 ARCHIVE_STORE_URL=http://127.0.0.1:4302 ARCHIVE_WEB_PORT=4300 HOST=127.0.0.1 "
expect "the web is Vite's dev server" "$(cat "$out/web.calls")" "vite"
alive=""
for role in store web; do kill -0 "$(cat "$out/$role.pid")" 2> /dev/null && alive="$alive$role "; done
expect "the others are stopped when one stops" "$(started):$alive" "store api web :"

run preview --preview
expect "--preview builds, checks and serves the built app" "$rc:$(tr '\n' '|' < "$out/web.calls")" "7:vite build|vite preview|"
expect "the build and the preview get none of the api's secrets" \
  "$(names "$SECRETS" "$out/build.env")|$(names "$SECRETS" "$out/web.env")" "|"
ARCHIVE_UNDER_MISE='' run mise --preview
expect "not yet under mise, it runs itself again under mise's Java and Node with its argument" \
  "$rc:$(cat "$out/mise.calls"):$(tr '\n' '|' < "$out/web.calls")" \
  "7:exec java@temurin-25.0.5+8.0.LTS node@26 -- bash $repo/scripts/dev.sh --preview:vite build|vite preview|"
DEV_TEST_BUILT="const f=\"$work/x.js\";" run leaky --preview
expect "a build holding a local path stops --preview before anything starts" \
  "$rc:$(tr '\n' '|' < "$out/web.calls"):$(started)" "1:vite build|:"
run usage --bogus
expect "anything else is a usage error, before anything starts" \
  "$rc:$(cat "$out/stderr"):$(started)$([ -f "$out/web.calls" ] && echo web)" "2:usage: $repo/scripts/dev.sh [--preview]:"

finish dev
