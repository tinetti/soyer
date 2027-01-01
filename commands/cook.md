---
description: "Start a workstream: a cook in its own branch, worktree and window"
argument-hint: "[--low|--medium|--high|--xhigh|--max] [--opus|--sonnet|--haiku|--fable] [--name <branch>] [--focus] [--handoff] <prompt> | < <request> | < /<command> | ^"
disable-model-invocation: true
allowed-tools: Bash(bun:*), Read, Grep, Glob
---

```!
bun "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "--tsconfig-override=${CLAUDE_PLUGIN_ROOT}/tsconfig.json" "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" task 2>&1 <<'SOYER_COOK_ARGS_END_5c1e8b'
$ARGUMENTS
SOYER_COOK_ARGS_COMPLETE
SOYER_COOK_ARGS_END_5c1e8b
```

If the block begins with `No cook was started:`, tell me the reason and how to fix it, then stop.
If the same message of mine also ran another slash command with the same arguments, I typed that command straight after /soyer:cook, and Claude Code split them. Start no cook then, do not do what the block says, and do not carry out that other command either. Tell me to type `/soyer:cook < run /command` with that command instead.
Otherwise follow the instructions in it.
