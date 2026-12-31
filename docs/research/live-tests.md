# Live tests behind the design

Run on 2026-12-30 with Claude Code 2.1.358, tmux 3.6b and macOS, using Haiku sessions on a throwaway `tmux -L` server.

| Question | Setup | Result |
|---|---|---|
| Does a finished background command wake an idle session? | The session ran a wait script with `run_in_background` and ended its turn. An event file was then written from outside. | Yes. The next turn had finished within 3 seconds. |
| Does the wait survive `/clear`? | Same, with `/clear` sent before the event. | Yes. The process kept running and woke the cleared session, but the session did not know what the event meant. |
| Can hooks identify the pane? | `SessionStart`, `Stop` and `SessionEnd` hooks logged `TMUX_PANE` and a variable set at launch. | Yes, both were readable. `/clear` changed the session ID; the pane ID stayed the same. |
| Can a hook force an approval prompt? | A `PreToolUse` hook returned `permissionDecision: "ask"` for a command that was also in `--allowedTools`. | Yes, in `auto` and `acceptEdits` modes. The command did not run. |
| What happens in an untrusted folder? | A session was started in a new directory. | It stopped at the trust prompt, and no hook had run. |

Not tested: `bypassPermissions` mode, waits after a full restart, and versions other than 2.1.358.
