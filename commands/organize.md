---
description: "Move every cook in this tmux session to the window where it belongs"
allowed-tools: Bash(bun:*), Bash(echo:*)
---

# Soyer: organize

!`bun "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "--tsconfig-override=${CLAUDE_PLUGIN_ROOT}/tsconfig.json" "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" organize 2>&1 || echo "exited $?"`

## Task

Tell me in a few words which windows changed, and give me every warning, using only the block above.
Do not move, close or rename anything yourself.

If the block ends with `exited` and a number, tell me every problem it gives, including each pane
that stayed where it was, and stop.
