#!/bin/sh
# Keeps the state of a worker's pane current: worker.sh <event>
# It must never print to stdout, which the worker would read, or fail, which could block it.
[ -n "$SOYER_EFFORT" ] && [ -n "$TMUX" ] && [ -n "$TMUX_PANE" ] || exit 0
case $1 in
  PostToolUse*)
    # These come with every tool call, so start bun only if there is something to change.
    [ "$(tmux display-message -p -t "$TMUX_PANE" '#{@soyer_state}#{@soyer_settling}')" = working ] && exit 0
    ;;
esac
command -v bun >/dev/null 2>&1 || { echo "soyer: bun is not installed, so Soyer cannot follow this worker" >&2; exit 0; }
# Bun reads bunfig.toml and .env from the current folder, so never start it in the user's project.
cd "$(dirname "$0")/.." || exit 0
bun src/hooks/worker-state.ts "$1" >/dev/null
exit 0
