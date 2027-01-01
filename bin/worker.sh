#!/bin/sh
# Runs in a worker's pane and becomes its claude:
# worker.sh <session name> <brief file> <prompt file, or empty> [claude options]
# Claude Code only runs a command that is the whole first prompt, so the brief goes beside that.
# Set from inside the pane, so that even a claude that exits at once leaves its output behind.
tmux set-option -p -t "$TMUX_PANE" remain-on-exit on
brief=$(cat "$2") && [ -n "$brief" ] || { echo "soyer: cannot read the brief $2" >&2; exit 1; }
prompt=
if [ -n "$3" ]; then
  prompt=$(cat "$3") && [ -n "$prompt" ] || { echo "soyer: cannot read the prompt $3" >&2; exit 1; }
fi
unset CLAUDECODE CLAUDE_CODE_CHILD_SESSION
name=$1
shift 3
[ -n "$prompt" ] && exec claude --name "$name" "$@" --append-system-prompt "$brief" -- "$prompt"
exec claude --name "$name" "$@" -- "$brief"
