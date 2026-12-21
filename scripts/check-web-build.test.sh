#!/usr/bin/env bash
# Tests for scripts/check-web-build.sh: each case writes one built file into a throwaway dist dir
# (in the system temp dir) and checks the check fails on it, or passes on what a build holds.
# Paths are put together at run time, so this file holds none of them whole.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
check="$here/check-web-build.sh"
repo=$(cd "$here/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failures=0
count=0

# expect <pass|fail> <name> <content>
expect() {
  local want=$1 name=$2 content=$3 dist rc
  count=$((count + 1))
  dist="$work/dist$count"
  mkdir -p "$dist/assets"
  printf '<!doctype html><script src="/assets/index.js"></script>\n' > "$dist/index.html"
  printf '%s\n' "$content" > "$dist/assets/index.js"
  bash "$check" "$dist" > "$work/out" 2>&1
  rc=$?
  if { [ "$want" = pass ] && [ $rc -ne 0 ]; } || { [ "$want" = fail ] && [ $rc -ne 1 ]; }; then
    echo "FAIL: $name (expected $want, rc $rc)"
    sed 's/^/  /' "$work/out"
    failures=$((failures + 1))
  elif [ "$want" = fail ] && grep -q -F -e "$content" "$work/out"; then
    echo "FAIL: $name: the output holds the matched text"
    failures=$((failures + 1))
  fi
}

h=home
u=Users
t=tmp
c=C
expect pass "what a build holds" 'fetch("/api/folders");const s="http://www.w3.org/2000/svg",e="https://react.dev/errors/";const r={a:/[^/]+/g,b:/\d+/};'
expect pass "a store URL" 'const store="http://127.0.0.1:4302/blobs/";'
expect fail "this checkout" "const f=\"$repo/web/src/main.tsx\";"
expect fail "this checkout, links resolved" "const f=\"$(cd "$repo" && pwd -P)/node_modules/react/index.js\";"
expect fail "the home dir" "const f=\"${HOME:-/nohome}/.npm/x\";"
expect fail "the temp dir" "const f=\"$(cd "${TMPDIR:-/$t}" && pwd -P)/vite-x/y.js\";"
expect fail "a dev server file URL" 'import "/@fs/x/y.js";'
expect fail "a file URL" "const u=\"file:///$h-x/y.js\";"
expect fail "a Unix home path" "const f=\"/$h/someone/app/x.js\";"
expect fail "a macOS home path" "const f=\"/$u/someone/app/x.js\";"
expect fail "a temp path" "const f=\"/$t/build-1/x.js\";"
expect fail "a Windows drive path" "const f=\"${c}:\\\\builds\\\\app\\\\x.js\";"
expect fail "a Windows drive path, forward slashes" "const f=\"${c}:/$u/someone/x.js\";"
expect fail "a Windows home path without a drive" "const f=\"\\\\$u\\\\someone\\\\x.js\";"
expect fail "an upper-case file URL" "const u=\"FILE:///$h-x/y.js\";"
for top in mnt opt srv media Volumes var/folders; do
  expect fail "a /$top path" "const f=\"/$top/archive/x.js\";"
done

# The top folder of the home dir, where it isn't one every system has, names this machine too.
root="archroot$$"
HOME="/$root/someone" expect fail "another folder under the home dir's top folder" "const f=\"/$root/other/x.js\";"

# From a linked worktree, the main clone is a path on this machine too. A git in front of the
# real one says the main clone is under a top folder no other rule knows.
mkdir -p "$work/shim"
printf '#!/usr/bin/env bash\nif [ "${*: -1}" = --git-common-dir ]; then\n  echo "%s"\nelse\n  exec "%s" "$@"\nfi\n' \
  "/$root/someone/archive/.git" "$(command -v git)" > "$work/shim/git"
chmod +x "$work/shim/git"
PATH="$work/shim:$PATH" expect fail "the main clone of a linked worktree" "const f=\"/$root/someone/archive/web/src/main.tsx\";"

count=$((count + 1))
bash "$check" "$work/missing" > /dev/null 2>&1
if [ $? -ne 2 ]; then
  echo "FAIL: a missing dist dir is a usage error"
  failures=$((failures + 1))
fi
count=$((count + 1))
mkdir -p "$work/empty/assets"
bash "$check" "$work/empty" > /dev/null 2>&1 < /dev/null
if [ $? -ne 2 ]; then
  echo "FAIL: an empty dist dir is a usage error"
  failures=$((failures + 1))
fi

if [ $failures -gt 0 ]; then
  echo "check-web-build tests: $failures of $count failed"
  exit 1
fi
echo "check-web-build tests: $count passed"
