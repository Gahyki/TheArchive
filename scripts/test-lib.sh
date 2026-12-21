# Sourced by the scripts/*.test.sh that compare what a script did with what it should: a throwaway
# work dir (in the system temp dir, removed at exit), expect and the closing count.

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failures=0
count=0

# expect <name> <got> <want>
expect() {
  count=$((count + 1))
  if [ "$2" = "$3" ]; then
    echo "ok: $1"
  else
    echo "FAIL: $1"
    echo "    expected: $3"
    echo "    got:      $2"
    failures=$((failures + 1))
  fi
}

# finish <what>: the count, then the status the test file exits with.
finish() {
  echo "$1 tests: $count run, $failures failed (bash $BASH_VERSION)"
  [ $failures -eq 0 ]
}
