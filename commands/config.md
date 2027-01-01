---
description: "Show Soyer's settings, or turn one on or off, such as auto-close-finished on"
argument-hint: "[<setting> on|off]"
disable-model-invocation: true
allowed-tools: Bash(bun:*), Bash(echo:*)
---

# Soyer: config

!`bun "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "--tsconfig-override=${CLAUDE_PLUGIN_ROOT}/tsconfig.json" "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" config $ARGUMENTS 2>&1 || echo "exited $?"`

## Task

Tell me each setting in the block above, whether it is on, and what it does, including which files it
deletes. Do not run anything or change a setting yourself.

If the block ends with `exited` and a number, nothing was changed: tell me the reason it gives and stop.
