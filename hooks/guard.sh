#!/bin/sh
# Starts the guard only for tool calls that may need approval. Only exit code 2 blocks a call,
# so once this filter has matched, every failure must end in 2.
input=$(cat)
# The session's own paths come before the tool's input. A worker's always contain "worktree".
session=${input%%\"tool_input\"*}
call=${input#*\"tool_input\"}
case $call in
  *merge* | *worktree* | *src/cli.ts*) ;;
  *)
    case $session in
      *'"ExitWorktree"'*) ;;
      # From inside .worktrees, a relative path can reach another worktree.
      *.worktrees*) case $call in *"rm "*) ;; *) exit 0 ;; esac ;;
      *) exit 0 ;;
    esac
    ;;
esac
command -v bun >/dev/null 2>&1 || { echo "soyer: bun is not installed, so Soyer cannot check this call" >&2; exit 2; }
# Bun reads bunfig.toml and .env from the current folder, so never start it in the user's project.
cd "$(dirname "$0")/.." || exit 2
printf '%s' "$input" | bun src/hooks/pre-tool-use.ts || exit 2
