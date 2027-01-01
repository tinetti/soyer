#!/bin/sh
# Runs src/hooks/<name>.ts, in tmux only.
[ -n "$TMUX" ] && [ -n "$TMUX_PANE" ] || exit 0
command -v bun >/dev/null 2>&1 || { echo "soyer: bun is not installed, so Soyer's hooks cannot run" >&2; exit 0; }
# Bun reads bunfig.toml and .env from the current folder, so never start it in the user's project.
cd "$(dirname "$0")/.." || exit 0
exec bun "src/hooks/$1.ts"
