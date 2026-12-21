#!/usr/bin/env bash
# Tests for scripts/grant-keys.sh: it runs from another dir in a throwaway repo whose gradlew is a
# stub, with a stub mise on PATH, and the tests check where gradlew runs, what it gets, that any
# other argument stops first, and that it runs itself again under mise with its arguments.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# Already under mise, so the script never runs itself again, but where a case empties this.
export ARCHIVE_UNDER_MISE=1
# shellcheck source=scripts/test-lib.sh
. "$here/test-lib.sh"

repo="$work/repo"
mkdir -p "$repo/scripts" "$work/elsewhere" "$work/bin"
cp "$here/grant-keys.sh" "$repo/scripts/"
# gradlew records the dir it runs in, then each argument, a line each.
cat > "$repo/gradlew" << 'EOF'
#!/usr/bin/env bash
{ pwd; printf '%s\n' "$@"; } > "$GRANT_KEYS_TEST_OUT"
EOF
# mise exec <tool> -- <command>: records each argument, a line each, and runs the command. A call
# without ARCHIVE_UNDER_MISE=1 would run the script again forever, so it stops there.
cat > "$work/bin/mise" << 'EOF'
#!/usr/bin/env bash
[ "${ARCHIVE_UNDER_MISE:-}" = 1 ] || { echo "mise got no ARCHIVE_UNDER_MISE=1: the script would run itself again forever" >&2; exit 97; }
printf '%s\n' "$@" > "$GRANT_KEYS_TEST_MISE"
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
exec "$@"
EOF
chmod +x "$repo/gradlew" "$work/bin/mise"

# run <args...>: the exit status, what gradlew got (| between lines) and stderr.
run() {
  rm -f "$work/gradlew.out" "$work/mise.out"
  (cd "$work/elsewhere" && PATH="$work/bin:$PATH" GRANT_KEYS_TEST_OUT="$work/gradlew.out" GRANT_KEYS_TEST_MISE="$work/mise.out" \
    bash "$repo/scripts/grant-keys.sh" "$@" 2> "$work/stderr")
  echo "$?:$([ -f "$work/gradlew.out" ] && tr '\n' '|' < "$work/gradlew.out"):$(cat "$work/stderr")"
}

task="$repo|--no-daemon|-q|:grant:grantKeys|"
expect "no argument runs the task in the repo's root with no --args" "$(run)" "0:$task:"
expect "--write is passed on" "$(run --write)" "0:$task--args=--write|:"
expect "and so is --shell" "$(run --shell)" "0:$task--args=--shell|:"
expect "and both together" "$(run --shell --write)" "0:$task--args=--shell --write|:"
usage="usage: $repo/scripts/grant-keys.sh [--write | --shell]"
expect "any other argument is a usage error, before gradlew runs" "$(run --force)" "2::$usage"
expect "even after --write" "$(run --write --bogus)" "2::$usage"
expect "and write without its dashes" "$(run write)" "2::$usage"
expect "not yet under mise, it runs itself again under mise's Java with every argument" \
  "$(ARCHIVE_UNDER_MISE='' run --shell --write):$([ -f "$work/mise.out" ] && tr '\n' '|' < "$work/mise.out")" \
  "0:$task--args=--shell --write|::exec|java@temurin-25.0.5+8.0.LTS|--|bash|$repo/scripts/grant-keys.sh|--shell|--write|"

finish grant-keys
