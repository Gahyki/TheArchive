#!/usr/bin/env bash
# Usage: scripts/ui.sh <worktree> <name> <portbase>
# Runs Playwright on the committed HEAD of <worktree>, copied to a new temp dir: the UI tests
# (desktop and phone) against the mock api and store, with the web on 127.0.0.1:<portbase>,
# stopped at the end. Prints ui=rc; logs go to a temp dir printed at the start.
set -u

NODE=node@26
if [ -z "${ARCHIVE_UNDER_MISE:-}" ] && command -v mise > /dev/null; then
  ARCHIVE_UNDER_MISE=1 exec mise exec "$NODE" -- bash "$0" "$@"
fi

if [ $# -ne 3 ]; then
  echo "usage: $0 <worktree> <name> <portbase>" >&2
  exit 2
fi
SRC=$(cd "$1" && pwd) || exit 2
NAME=$2
BASE=$3
case "$NAME" in *[!A-Za-z0-9_.-]* | "") echo "name must be [A-Za-z0-9_.-]+" >&2; exit 2 ;; esac
case "$BASE" in *[!0-9]* | "") echo "portbase must be a number" >&2; exit 2 ;; esac
if [ "$BASE" -lt 1024 ] || [ "$BASE" -gt 65520 ]; then
  echo "portbase must be between 1024 and 65520" >&2
  exit 2
fi
if ss -ltnH "( sport = :$BASE )" | grep -q .; then
  echo "port $BASE is already in use; pick another portbase" >&2
  exit 2
fi

LOGS=$(mktemp -d -t "archive-ui-$NAME-logs.XXXXXX")
WORK=$(mktemp -d -t "archive-ui-$NAME.XXXXXX")
echo "logs=$LOGS"
git -C "$SRC" archive HEAD | tar -x -C "$WORK" || exit 2

cleanup() {
  cd / && rm -rf "$WORK"
}
trap cleanup EXIT

# The worktree's node_modules serve the copy when its lockfile is the committed one.
if [ -d "$SRC/node_modules" ] && cmp -s "$SRC/package-lock.json" "$WORK/package-lock.json"; then
  ln -s "$SRC/node_modules" "$WORK/node_modules"
else
  (cd "$WORK" && npm ci --no-audit > "$LOGS/npm-ci.log" 2>&1) || { echo "npm-ci=1"; exit 1; }
fi
cd "$WORK" || exit 2

export HOST=127.0.0.1
export ARCHIVE_WEB_PORT=$BASE
export ARCHIVE_API_PORT=$((BASE + 1))
export ARCHIVE_STORE_PORT=$((BASE + 2))
unset DATABASE_URL ARCHIVE_GRANT_PRIVATE_KEY ARCHIVE_GRANT_PUBLIC_KEY ARCHIVE_DEV_ACCOUNT ARCHIVE_STORE_DATA_DIR POSTGRES_PASSWORD

CI=1 npx playwright test --project=desktop --project=phone > "$LOGS/ui.log" 2>&1
ui=$?
echo "ui=$ui"
grep -E '^\s+[0-9]+ (passed|failed|flaky|skipped|did not run)' "$LOGS/ui.log"
[ "$ui" -ne 0 ] && [ -d test-results ] && cp -r test-results "$LOGS/ui-results" 2> /dev/null

cleanup
trap - EXIT
if ss -ltnH "( sport = :$BASE )" | grep -q .; then
  echo "warning: something still listens on $BASE after the run" >&2
fi
[ "$ui" -eq 0 ]
