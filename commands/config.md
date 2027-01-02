---
description: "Show Soyer's settings, or turn one on or off, such as auto-finish-merged on"
argument-hint: "[<setting> on|off]"
disable-model-invocation: true
allowed-tools: Bash(bun:*), Bash(echo:*)
---

# Soyer: config

!`bun "--cwd=${CLAUDE_PLUGIN_ROOT}" "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" "from=$PWD" config $ARGUMENTS 2>&1 || echo "exited $?"`

## What to do

Tell me each setting in the block above, whether it is on, and what it does, including which files it
deletes. Do not run anything or change a setting yourself.

If the block ends with `exited` and a number, nothing was changed: tell me the reason it gives and stop.
