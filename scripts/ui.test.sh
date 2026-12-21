#!/usr/bin/env bash
# Tests for scripts/ui.sh: runs it on a throwaway git repo (in the system temp dir) with stub npx
# (Playwright), npm, docker, java, ss and mise on PATH, and checks its verdict lines and exit
# status, what Playwright and docker get, that the password and the grant key stay hidden, that it
# cleans up, and that it runs itself again under mise with its arguments. Nothing is built,
# started, listened on or fetched.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# Each run picks its own mode.
unset ARCHIVE_E2E ARCHIVE_E2E_NATIVE
# shellcheck source=scripts/test-lib.sh
. "$here/test-lib.sh"

# A repo whose marker says committed in HEAD and dirty in the working copy. Its node_modules
# serve the copy, since its lockfile is the committed one, so no npm ci runs.
repo="$work/repo"
mkdir -p "$repo/scripts" "$work/bin"
cp "$here/ui.sh" "$repo/scripts/"
printf '#!/usr/bin/env bash\nexit 0\n' > "$repo/gradlew"
chmod +x "$repo/gradlew"
printf '{}\n' > "$repo/package-lock.json"
printf 'committed\n' > "$repo/marker"
git -C "$repo" init -q
git -C "$repo" add -- scripts/ui.sh gradlew package-lock.json marker
git -C "$repo" -c user.name=t -c user.email=t@example.com commit -q -m start
printf 'dirty\n' > "$repo/marker"
mkdir "$repo/node_modules"

# Playwright: saves its arguments, the marker it sees and its env, leaves a trace, and exits
# UI_TEST_UI_RC or UI_TEST_E2E_RC.
cat > "$work/bin/npx" << 'EOF'
#!/usr/bin/env bash
case "$*" in *--project=e2e*) kind=e2e rc=${UI_TEST_E2E_RC:-0} ;; *) kind=ui rc=${UI_TEST_UI_RC:-0} ;; esac
{ echo "$*"; cat marker; } > "$UI_TEST_OUT/$kind.call"
env > "$UI_TEST_OUT/$kind.env"
mkdir -p test-results/x && echo trace > test-results/x/trace.zip
if [ "$rc" -eq 0 ]; then echo "  3 passed (1s)"; else echo "  1 failed"; fi
exit "$rc"
EOF
# docker: saves each call and the password run gets; run fails when UI_TEST_PG_RC says so.
cat > "$work/bin/docker" << 'EOF'
#!/usr/bin/env bash
echo "$*" >> "$UI_TEST_OUT/docker.calls"
case "$1" in
  run)
    printf '%s\n' "${POSTGRES_PASSWORD:-}" > "$UI_TEST_OUT/pg.password"
    [ "${UI_TEST_PG_RC:-0}" -eq 0 ] || exit 1
    echo 0123abcd
    ;;
  port) echo "127.0.0.1:5555" ;;
esac
exit 0
EOF
# ss: something listens on UI_TEST_BUSY_PORT only.
cat > "$work/bin/ss" << 'EOF'
#!/usr/bin/env bash
case "$*" in *":${UI_TEST_BUSY_PORT:-none} )"*) echo "LISTEN 0 4096 127.0.0.1:$UI_TEST_BUSY_PORT" ;; esac
exit 0
EOF
# npm would fetch packages; it is never needed here.
printf '#!/usr/bin/env bash\necho "$*" >> "$UI_TEST_OUT/npm.calls"\nexit 1\n' > "$work/bin/npm"
printf '#!/usr/bin/env bash\nexit 0\n' > "$work/bin/java"
# mise exec <tool>... -- <command>: records the call and runs the command. A call without
# ARCHIVE_UNDER_MISE=1 would run the script again forever, so it stops there.
cat > "$work/bin/mise" << 'EOF'
#!/usr/bin/env bash
[ "${ARCHIVE_UNDER_MISE:-}" = 1 ] || { echo "mise got no ARCHIVE_UNDER_MISE=1: the script would run itself again forever" >&2; exit 97; }
printf '%s\n' "$*" >> "$UI_TEST_OUT/mise.calls"
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
exec "$@"
EOF
chmod +x "$work/bin/"*

# run <name> <pgport> [env...]: ui.sh on the repo with the stubs and its temp dirs in a fresh
# TMPDIR. Sets rc, verdict (its name=rc lines), out (what the stubs saw), tmp and logs.
run() {
  local name=$1 pgport=$2
  shift 2
  out="$work/out-$name"
  tmp="$work/tmp-$name"
  mkdir -p "$out" "$tmp"
  env ARCHIVE_UNDER_MISE=1 "$@" PATH="$work/bin:$PATH" TMPDIR="$tmp" UI_TEST_OUT="$out" \
    bash "$repo/scripts/ui.sh" "$repo" "t$name" 47000 "$pgport" > "$out/stdout" 2> "$out/stderr" < /dev/null
  rc=$?
  verdict=$(grep -E '^(ui|postgres|e2e)=' "$out/stdout" | tr '\n' ' ')
  logs=$(sed -n 's/^logs=//p' "$out/stdout")
}
# What the last run left in its TMPDIR, each name up to its first dot.
left() { ls "$tmp" | sed 's/\..*//' | sort -u | tr '\n' ' '; }
# The data dir's name the last e2e run in <out> gave Playwright.
marker() { sed -n 's/^ARCHIVE_STORE_DATA_DIR=//p' "$1/e2e.env" | sed 's#.*/##'; }

# A shell with a public HOST, ports of its own, and the api's secrets and sign-in settings (fake).
shell_env=(HOST=0.0.0.0 ARCHIVE_WEB_PORT=4300 ARCHIVE_API_PORT=4301 ARCHIVE_STORE_PORT=4302
  DATABASE_URL=postgres://u:fake-password@127.0.0.1/db ARCHIVE_GRANT_PRIVATE_KEY=fake-key ARCHIVE_GRANT_PUBLIC_KEY=fake-public-key
  ARCHIVE_DEV_ACCOUNT=owner@example.com:owner ARCHIVE_SESSION_SECRET=fake-secret POSTGRES_PASSWORD=fake-password
  ARCHIVE_STORE_DATA_DIR=fake-data ARCHIVE_OIDC_ISSUER=https://sign-in.example.com ARCHIVE_OIDC_CLIENT_ID=fake-client
  ARCHIVE_OIDC_CLIENT_SECRET=fake-client-secret ARCHIVE_OIDC_REDIRECT_URL=http://127.0.0.1:4301/api/auth/callback)

run ui 0 "${shell_env[@]}"
expect "a passing mocked UI run is ui=0 and exit 0" "$rc: $verdict" "0: ui=0 "
expect "it runs the committed HEAD, not the working copy" "$(sed -n 2p "$out/ui.call")" "committed"
expect "the mocked UI is the desktop and phone projects" "$(sed -n 1p "$out/ui.call")" "playwright test --project=desktop --project=phone"
expect "Playwright listens on 127.0.0.1 and the ports from the portbase" \
  "$(grep -E '^(HOST|ARCHIVE_WEB_PORT|ARCHIVE_API_PORT|ARCHIVE_STORE_PORT)=' "$out/ui.env" | sort | tr '\n' ' ')" \
  "ARCHIVE_API_PORT=47001 ARCHIVE_STORE_PORT=47002 ARCHIVE_WEB_PORT=47000 HOST=127.0.0.1 "
expect "the mocked UI run gets none of the shell's secrets, sign-in settings or data dir" \
  "$(grep -c -E '^(DATABASE_URL|ARCHIVE_GRANT_[A-Z_]+|ARCHIVE_DEV_ACCOUNT|ARCHIVE_SESSION_SECRET|POSTGRES_PASSWORD|ARCHIVE_STORE_DATA_DIR|ARCHIVE_OIDC_[A-Z_]+)=' "$out/ui.env")" "0"
expect "the worktree's node_modules serve the copy, so no npm ci runs" "$([ -e "$out/npm.calls" ] && echo ran || echo none)" "none"
expect "without ARCHIVE_E2E no end-to-end run and no Postgres" "$([ -e "$out/e2e.call" ] || grep -q '^run ' "$out/docker.calls" 2> /dev/null || echo none)" "none"

run uifail 0 UI_TEST_UI_RC=1
expect "a failing mocked UI run is ui=1 and exit 1" "$rc: $verdict" "1: ui=1 "
expect "its Playwright results are kept with the logs" "$([ -f "$logs/ui-results/x/trace.zip" ] && echo kept)" "kept"

run mise 0 ARCHIVE_UNDER_MISE=
expect "not yet under mise, it runs itself again under mise's Java and Node with its arguments" \
  "$rc: $verdict:$(cat "$out/mise.calls")" \
  "0: ui=0 :exec java@temurin-25.0.5+8.0.LTS node@26 -- bash $repo/scripts/ui.sh $repo tmise 47000 0"

# A working copy whose lockfile isn't the committed one gets its own npm ci.
printf '{"changed": true}\n' > "$repo/package-lock.json"
run lock 0
git -C "$repo" checkout -q -- package-lock.json
expect "a lockfile that isn't the committed one gets its own npm ci" "$rc $(cat "$out/npm.calls" 2> /dev/null)" "1 ci --no-audit"
expect "a failed npm ci still removes the copy; only the logs stay" "$(left)" "archive-ui-tlock-logs "

run e2efail 0 ARCHIVE_E2E=1 UI_TEST_E2E_RC=1
expect "a failing e2e run after a passing UI run is exit 1" "$rc: $verdict" "1: ui=0 postgres=0 e2e=1 "
expect "its Playwright results are kept with the logs too" "$([ -f "$logs/e2e-results/x/trace.zip" ] && echo kept)" "kept"
expect "the mocked UI run never has ARCHIVE_E2E set" "$(grep -c '^ARCHIVE_E2E=' "$out/ui.env")" "0"

run only 0 ARCHIVE_E2E=only "${shell_env[@]}"
expect "ARCHIVE_E2E=only runs only the e2e projects and passes" "$rc: $verdict" "0: postgres=0 e2e=0 "
expect "the end-to-end run is the e2e, e2e-pdf and e2e-status projects" "$(sed -n 1p "$out/e2e.call")" "playwright test --project=e2e --project=e2e-pdf --project=e2e-status"
expect "the end-to-end run has ARCHIVE_E2E=1, so Playwright starts the real servers" "$(grep '^ARCHIVE_E2E=' "$out/e2e.env")" "ARCHIVE_E2E=1"
expect "the end-to-end run gets none of the shell's secrets or sign-in settings" \
  "$(grep -c -E '^(ARCHIVE_DEV_ACCOUNT|ARCHIVE_SESSION_SECRET|POSTGRES_PASSWORD|ARCHIVE_OIDC_[A-Z_]+)=' "$out/e2e.env")" "0"
pw=$(cat "$out/pg.password")
key=$(sed -n 's#^ARCHIVE_GRANT_PRIVATE_KEY=-----BEGIN [A-Z ]*-----\\n\([A-Za-z0-9+/=]*\)\\n.*#\1#p' "$out/e2e.env")
expect "the api's database is the throwaway one, on loopback" "$(sed -n 's/^DATABASE_URL=//p' "$out/e2e.env")" \
  "postgres://postgres:$pw@127.0.0.1:5555/postgres"
expect "Postgres is published on 127.0.0.1 only, on a random port" "$(sed -n 's/^run .* -p \([^ ]*\) .*/\1/p' "$out/docker.calls")" "127.0.0.1::5432"
expect "the store's data dir is named by a random marker" "$(marker "$out" | grep -c -E '^leakmark[0-9a-f]{16}$')" "1"
expect "the Postgres password is random and reaches docker through its env, never its command line" \
  "$(printf '%s' "$pw" | grep -c -E '^[0-9a-f]{32}$'):$(grep -c -F -e "$pw" "$out/docker.calls")" "1:0"
expect "another run gets another password and another data dir name" \
  "$([ "$pw" != "$(cat "$work/out-e2efail/pg.password")" ] && [ "$(marker "$out")" != "$(marker "$work/out-e2efail")" ] && echo new)" "new"
expect "Playwright never gets the password but in the api's DATABASE_URL" \
  "$(grep -F -e "$pw" "$out/e2e.env" | grep -c -v '^DATABASE_URL=')" "0"
expect "the password is in no output or log" \
  "$(! grep -r -q -F -e "$pw" "$out/stdout" "$out/stderr" "$logs" && echo hidden)" "hidden"
expect "the grant key reaches the api but no output or log" \
  "$([ ${#key} -ge 40 ] && ! grep -r -q -F -e "$key" "$out/stdout" "$out/stderr" "$logs" && echo hidden)" "hidden"
expect "the Postgres container is stopped once" "$(grep -c '^stop archive-ui-tonly-[0-9][0-9]*$' "$out/docker.calls")" "1"
expect "the copy, the keys and the data dir are gone; only the logs stay" "$(left)" "archive-ui-tonly-logs "

run nopg 5433 ARCHIVE_E2E=only UI_TEST_PG_RC=1
expect "a Postgres that doesn't start is e2e=1 and exit 1" "$rc: $verdict" "1: postgres=1 e2e=1 "
expect "with a pgport, Postgres is published on 127.0.0.1 and that port" "$(sed -n 's/^run .* -p \([^ ]*\) .*/\1/p' "$out/docker.calls")" "127.0.0.1:5433:5432"
expect "and Playwright never runs" "$([ -e "$out/e2e.call" ] && echo ran || echo none)" "none"

run busy 0 ARCHIVE_E2E=only UI_TEST_BUSY_PORT=47008
expect "a port in use up to portbase+8 is a usage error before anything runs" \
  "$rc $([ -e "$out/e2e.call" ] || [ -e "$out/docker.calls" ] || echo none)" "2 none"

run bad 0 ARCHIVE_E2E=yes
expect "ARCHIVE_E2E=yes is a usage error" "$rc $([ -e "$out/ui.call" ] && echo ran || echo none)" "2 none"

finish ui
