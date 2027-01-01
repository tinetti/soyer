#!/bin/sh
# Runs in a worker's pane and becomes its claude: worker.sh <session name> <brief file> [claude options]
# Set from inside the pane, so that even a claude that exits at once leaves its output behind.
tmux set-option -p -t "$TMUX_PANE" remain-on-exit on
brief=$(cat "$2") && [ -n "$brief" ] || { echo "soyer: cannot read the brief $2" >&2; exit 1; }
unset CLAUDECODE CLAUDE_CODE_CHILD_SESSION
name=$1
shift 2
exec claude --name "$name" "$@" -- "$brief"
