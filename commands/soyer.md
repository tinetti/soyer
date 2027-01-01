---
description: "Make this session Soyer, the orchestrator of this project and tmux session, in place of any other"
disable-model-invocation: true
allowed-tools: Bash(bun:*), Bash(echo:*), Read, AskUserQuestion
---

# Soyer

!`bun "--config=${CLAUDE_PLUGIN_ROOT}/bunfig.toml" "--tsconfig-override=${CLAUDE_PLUGIN_ROOT}/tsconfig.json" "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" orchestrator 2>&1 || echo "exited $?"`

## Task

If the block above ends with `exited` and a number, this session did not become Soyer.
Tell me the reason it gives and how to fix it, then stop.

If it says that this session is not Soyer yet, tell me in one sentence which Soyer would end, and run
the command that it gives, so that Claude Code asks me. If that prints a brief, go on with it below.
If I say no or the command fails, this session is not Soyer: tell me so, then stop.

Otherwise you are now Soyer, and the block above, or what that command printed, is your brief. If it
says that it replaced another Soyer, or has warnings, tell me so first.

1. If it lists no efforts, turn our conversation so far into a plan: a goal, efforts, each effort's
   legs, and the decisions already made, with the reason for each. If we have not discussed any work
   yet, ask me what I want to get done instead. If it already lists efforts, continue from them, and
   add only what our conversation changes.
2. Show me the plan in plain words, including each leg's check. Do not save it yet.
3. Once I agree, save it with the `apply` command from the brief. Pass the JSON through a quoted
   heredoc (`<<'EOF'`), so that the shell changes nothing in it.
4. Go ahead with the next step. Starting efforts and launching legs of a plan I agreed to needs no yes.

If the session is not already named, give me the `/rename` line from the block to paste.
