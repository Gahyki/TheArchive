#!/usr/bin/env bash
# Tests for scripts/verify.sh: it runs on a throwaway worktree whose checks are stubs that pass
# or fail on demand, with stub docker, npm and mise on PATH, and the tests check its name=rc
# lines, verify=<rc>, the exit status, its throwaway Postgres, that the password stays hidden and
# that it runs itself again under mise with its arguments.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=scripts/test-lib.sh
. "$here/test-lib.sh"

tree="$work/tree"
mkdir -p "$tree/scripts" "$tree/gradle" "$tree/node_modules/.bin" "$work/bin"
cp "$here/verify.sh" "$work/verify.sh"
# stub <file> <NAME>: a check that exits with VERIFY_TEST_<NAME>_RC (0 by default).
stub() {
  printf '#!/usr/bin/env bash\nexit "${VERIFY_TEST_%s_RC:-0}"\n' "$2" > "$1"
  chmod +x "$1"
}
stub "$tree/scripts/check-no-leaks.sh" LEAKS
stub "$tree/scripts/check-no-leaks.test.sh" LEAKS_TESTS
stub "$tree/scripts/dev-lib.test.sh" DEV_LIB_TESTS
stub "$tree/scripts/check-web-build.test.sh" WEB_PATHS_TESTS
stub "$tree/scripts/check-web-build.sh" WEB_PATHS
# Biome's binary runs on the host unless VERIFY_TEST_NO_BIOME is set.
cat > "$tree/node_modules/.bin/biome" << 'EOF'
#!/usr/bin/env bash
[ "$1" = --version ] && { [ -z "${VERIFY_TEST_NO_BIOME:-}" ]; exit; }
exit "${VERIFY_TEST_LINT_RC:-0}"
EOF
# The build records its arguments and the database URL; the dry run writes the metadata back
# as it is, or with a line more when the pins should fail.
cat > "$tree/gradlew" << 'EOF'
#!/usr/bin/env bash
case "$*" in
  *--dry-run*)
    cp gradle/verification-metadata.xml gradle/verification-metadata.dryrun.xml
    [ "${VERIFY_TEST_PINS_RC:-0}" -eq 0 ] || echo unpinned >> gradle/verification-metadata.dryrun.xml
    ;;
  *)
    printf '%s\n' "$*" > "$VERIFY_TEST_OUT/gradle.args"
    printf '%s\n' "${ARCHIVE_TEST_DATABASE_URL:-}" > "$VERIFY_TEST_OUT/db"
    exit "${VERIFY_TEST_GRADLE_RC:-0}"
    ;;
esac
EOF
chmod +x "$tree/gradlew"
printf '<verification-metadata/>\n' > "$tree/gradle/verification-metadata.xml"
cat > "$work/bin/npm" << 'EOF'
#!/usr/bin/env bash
case "$*" in
  "run -s contract:check") exit "${VERIFY_TEST_CONTRACT_RC:-0}" ;;
  "run -s typecheck") exit "${VERIFY_TEST_TYPECHECK_RC:-0}" ;;
  "run -s build") exit "${VERIFY_TEST_WEB_BUILD_RC:-0}" ;;
  test) exit "${VERIFY_TEST_WEB_TEST_RC:-0}" ;;
esac
exit 99
EOF
# docker records every call; Postgres saves the password it was given and is on 127.0.0.1:5555.
cat > "$work/bin/docker" << 'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$VERIFY_TEST_OUT/docker.calls"
case "$1:$*" in
  run:*postgres:17-alpine*)
    printf '%s\n' "${POSTGRES_PASSWORD:-}" > "$VERIFY_TEST_OUT/pg.password"
    [ "${VERIFY_TEST_POSTGRES_RC:-0}" -eq 0 ] || exit 1
    echo fakeid
    ;;
  run:*) exit "${VERIFY_TEST_LINT_RC:-0}" ;;
  port:*) echo "127.0.0.1:5555" ;;
esac
exit 0
EOF
# mise exec <tool>... -- <command>: records the call and runs the command. A call without
# ARCHIVE_UNDER_MISE=1 would run the script again forever, so it stops there.
cat > "$work/bin/mise" << 'EOF'
#!/usr/bin/env bash
[ "${ARCHIVE_UNDER_MISE:-}" = 1 ] || { echo "mise got no ARCHIVE_UNDER_MISE=1: the script would run itself again forever" >&2; exit 97; }
printf '%s\n' "$*" >> "$VERIFY_TEST_OUT/mise.calls"
[ "$1" = exec ] || exit 99
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
exec "$@"
EOF
chmod +x "$work/bin/"*

# run <case> [NAME=value...] [-- <pgport>]: verify.sh on the tree as t<case>, with the stubs.
run() {
  local name=$1 pgport=0
  shift
  out="$work/out-$name"
  mkdir -p "$out"
  local vars=()
  while [ $# -gt 0 ]; do
    if [ "$1" = -- ]; then pgport=$2; break; fi
    vars+=("$1")
    shift
  done
  env ARCHIVE_UNDER_MISE=1 ${vars[@]+"${vars[@]}"} PATH="$work/bin:$PATH" VERIFY_TEST_OUT="$out" TMPDIR="$out" \
    bash "$work/verify.sh" "$tree" "t$name" "$pgport" > "$out/stdout" 2> "$out/stderr"
  rc=$?
  steps=" $(grep -E '^[a-z-]+=[0-9]+$' "$out/stdout" | tr '\n' ' ')"
}

green=" leaks=0 leaks-tests=0 dev-lib-tests=0 web-paths-tests=0 postgres=0 gradle=0 pins=0 contract=0 typecheck=0 lint=0 web-build=0 web-paths=0 web-test=0 verify=0 "
run green
expect "every step passing is verify=0" "$rc:$steps" "0:$green"
pw=$(cat "$out/pg.password")
expect "the tests get the throwaway Postgres on loopback, with its password" "$(sed "s#:$pw@#:<pw>@#" "$out/db")" \
  "postgres://postgres:<pw>@127.0.0.1:5555/postgres"
expect "its password is random and never printed or logged, nor on docker's command line" \
  "$([[ $pw =~ ^[0-9a-f]{32}$ ]] && ! grep -r -q -F -e "$pw" "$out/stdout" "$out/stderr" "$out/docker.calls" \
    "$(sed -n 's/^logs=//p' "$out/stdout")" && echo hidden)" "hidden"
expect "Postgres is the pinned image, given its password by name and published on loopback only" \
  "$(grep -c -E '^run --rm -d --name archive-verify-tgreen-[0-9]+ -e POSTGRES_PASSWORD -p 127\.0\.0\.1::5432 postgres:17-alpine@sha256:[0-9a-f]{64}$' "$out/docker.calls")" "1"
expect "and its container is stopped once" "$(grep -c '^stop archive-verify-tgreen-' "$out/docker.calls")" "1"
expect "the Gradle build runs every test" "$(cat "$out/gradle.args")" "--no-daemon build"
expect "the pins are checked with the native image's artifacts, on GraalVM, with --info" "$(cat "$out/mise.calls")" \
  "exec java@graalvm-community-25.0.2 -- ./gradlew --no-daemon --info -Pnative --write-verification-metadata sha256 --dry-run help"
expect "the dry run's file is removed" "$([ -e "$tree/gradle/verification-metadata.dryrun.xml" ] && echo left || echo gone)" "gone"

run mise ARCHIVE_UNDER_MISE=
expect "not yet under mise, it runs itself again under mise's Java and Node with its arguments" \
  "$rc:$steps:$(sed -n 1p "$out/mise.calls")" "0:$green:exec java@temurin-25.0.5+8.0.LTS node@26 -- bash $work/verify.sh $tree tmise 0"

run pgport -- 5433
expect "a given pgport is published on loopback" "$rc:$(grep -c -e '^run .* -p 127\.0\.0\.1:5433:5432 ' "$out/docker.calls")" "0:1"
next=$(cat "$out/pg.password")
expect "each run gets a new password" "$([[ $next =~ ^[0-9a-f]{32}$ ]] && [ "$next" != "$pw" ] && echo new)" "new"

for pair in LEAKS:leaks LEAKS_TESTS:leaks-tests DEV_LIB_TESTS:dev-lib-tests WEB_PATHS_TESTS:web-paths-tests \
  POSTGRES:postgres GRADLE:gradle PINS:pins CONTRACT:contract TYPECHECK:typecheck LINT:lint WEB_BUILD:web-build \
  WEB_PATHS:web-paths WEB_TEST:web-test; do
  var=${pair%%:*}
  name=${pair#*:}
  run "fail-$name" "VERIFY_TEST_${var}_RC=1"
  want=${green/ $name=0 / $name=1 }
  expect "a failing $name step is $name=1 and verify=1, the other steps still run, and it exits 1" "$rc:$steps" \
    "1:${want/ verify=0 / verify=1 }"
done

run no-biome VERIFY_TEST_NO_BIOME=1 VERIFY_TEST_LINT_RC=1
lint="run --rm --network none -v $tree:/src:ro -w /src debian:bookworm-slim@sha256:<64 hex> node_modules/@biomejs/cli-linux-x64/biome lint"
expect "where Biome's binary doesn't run, lint runs in the pinned image with no network on a read-only tree" \
  "$(sed -E 's/@sha256:[0-9a-f]{64} /@sha256:<64 hex> /' "$out/docker.calls" | grep -c -x -F -e "$lint"):$rc:$(grep -x 'lint=[0-9]' "$out/stdout")" \
  "1:1:lint=1"

# usage <args...>: verify.sh's status and whether it started anything.
usage() {
  out="$work/out-usage$count"
  mkdir -p "$out"
  env ARCHIVE_UNDER_MISE=1 PATH="$work/bin:$PATH" VERIFY_TEST_OUT="$out" TMPDIR="$out" \
    bash "$work/verify.sh" "$@" > "$out/stdout" 2>&1
  echo "$?:$(ls "$out")"
}
expect "a name that isn't [A-Za-z0-9_.-]+ is a usage error, before anything runs" "$(usage "$tree" bad/name 0)" "2:stdout"
expect "and so is a pgport that isn't a number" "$(usage "$tree" tport 54x3)" "2:stdout"
expect "and a missing argument" "$(usage "$tree" tmissing)" "2:stdout"

finish verify
