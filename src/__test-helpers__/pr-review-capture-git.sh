# Bash-side Git responses for PR-review capture/recovery integration tests.
git() {
  local root="${DEVCANON_TEST_GIT_ROOT}"
  local head cwd; cwd="$(pwd -P)"
  local checkout="$root" branch="${DEVCANON_TEST_GIT_BRANCH:-topic}"
  if [ -n "${DEVCANON_TEST_GIT_WORKTREE:-}" ]; then
    if [ "$cwd" = "$(cd "$DEVCANON_TEST_GIT_WORKTREE" && pwd -P)" ]; then
      checkout="$DEVCANON_TEST_GIT_WORKTREE"
    else
      branch=main
    fi
  fi
  [ "$cwd" = "$(cd "$checkout" && pwd -P)" ] || return 128
  case "$*" in
    'rev-parse --show-toplevel') printf '%s\n' "$checkout" ;;
    'rev-parse HEAD')
      if [ "$branch" = main ]; then
        printf '%s\n' 1111111111111111111111111111111111111111
      else
        if [ -f "$checkout/.git/fixture-head" ]; then
          IFS= read -r head < "$checkout/.git/fixture-head"
          printf '%s\n' "$head"
        else
          printf '%s\n' "${DEVCANON_TEST_GIT_HEAD:-2222222222222222222222222222222222222222}"
        fi
      fi ;;
    'rev-parse --abbrev-ref HEAD') printf '%s\n' "$branch" ;;
    *) printf 'Unexpected Bash Git fixture invocation: %s\n' "$*" >&2; exit 97 ;;
  esac
}
