---
description: "Every effort, its current leg and next step, and the tree of cooks"
allowed-tools: Bash(bun:*), Bash(echo:*)
---

# Soyer: status

!`bun "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "--tsconfig-override=${CLAUDE_PLUGIN_ROOT}/tsconfig.json" "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" status 2>&1 || echo "exited $?"`

## Task

Tell me where each effort stands, its next step and every warning, using only the block above. Do
not leave out an effort or a warning, and do not act on a next step until I say yes.

If the block has a note under `Where things stand`, tell me what it says and how old it is. It is what
Soyer last wrote down, so say where the rest of the block contradicts it.

Then show me the tree under `Cooks:` as it is in the block, with every cook in it.

If the block ends with `exited` and a number, tell me the reason it gives and stop.
