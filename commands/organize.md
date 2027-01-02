---
description: "Move every cook in this tmux session to the window where it belongs"
allowed-tools: Bash(bun:*), Bash(echo:*)
---

# Soyer: organize

!`bun "--cwd=${CLAUDE_PLUGIN_ROOT}" "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" "from=$PWD" organize 2>&1 || echo "exited $?"`

## What to do

Tell me in a few words which windows changed, and give me every warning, using only the block above.
Do not move, close or rename anything yourself.

If the block ends with `exited` and a number, tell me every problem it gives, including each pane
that stayed where it was, and stop.
