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

## Taking over and telling cooks

Run on 2026-12-31 with Claude Code 2.1.358, tmux 3.6b and macOS, using Haiku sessions on a private tmux server.

| Question | Setup | Result |
|---|---|---|
| Does SIGTERM end an idle session cleanly? | `kill -TERM` to the `claude` process after it had answered. | Yes, in about a second. `SessionEnd` ran with reason `other`, it exited with 143 and printed its resume command, and `--resume` knew its earlier answer. |
| And one at a permission prompt? | Same, with a Bash approval open. | Yes, in about a second. The command did not run, and the transcript was saved. |
| And a busy one? | Same, moments after its first prompt. | It exited in about a second and `SessionEnd` ran, but no transcript had been saved. |
| Does `additionalContext` from `PostToolUse` reach the model in the same turn? | A hook named a made-up orchestrator pane after a Bash call, in `claude -p`. | Yes. The answer in that turn named the pane. |
| And a busy one with an earlier turn? | Same, 3 seconds into its second turn. | It exited in about a second. `--resume` knew its first answer and the second request. |
| How does `claude` appear in `ps`? | `ps -o comm=` on the pane's process. | As `claude`. |
| Can a hook tell a cook from its subagents? | `PostToolUse` logged its input for both. | Yes. Only the subagent's calls had an `agent_id`; the session ID and pane were the same. |
| And from a nested `claude -p`? | `SessionStart` and `PostToolUse` logged the processes above them. | Yes. The nested one had a second `claude` above it. `CLAUDE_CODE_CHILD_SESSION` was 1 in every hook, so it does not help. |
| Does a `PreToolUse` hook see the `!` line of a slash command? | A plugin command with one such line, then a Bash call by Claude, in `claude -p` in `default` and `bypassPermissions` modes and in an interactive session. | No. The line ran and only Claude's own call reached the hook, so the guard can ask about takeovers without stopping `/soyer:orchestrator`. |

## Asking before a takeover

Run on 2027-01-01 with Claude Code 2.1.358, tmux and macOS, using Haiku sessions in auto mode on a private tmux server. Each was started as `claude /soyer:soyer`.

| Question | Setup | Result |
|---|---|---|
| Where does the model read what a `SessionStart` hook adds? | The recorded API request of a real session that was started with `/soyer:soyer`. | After the first prompt, and so after the output of the command's `!` line, although the hook ran 4 seconds earlier. |
| Does the approval box come up, although the command allows `Bash(bun:*)`? | A second session, while the first was Soyer. | Yes. It named the project, pane and window of the running Soyer, which went on running. |
| What does a no do? | Chose No, then asked the session whether it was Soyer. | The old Soyer kept its role. The new session said that it was not Soyer, and where Soyer was. |
| And a yes? | Typed `/soyer:soyer` again and chose Yes. | The old session exited and its pane stayed open, with its `--resume` command. The new one went on as Soyer and started its wait. |

## Commands that take typed text

Run on 2027-01-01 with Claude Code 2.1.358, tmux and macOS, using Haiku sessions and a stub plugin whose command allows `Bash(bun:*)`. The first three were run with `claude -p`, and the last one in interactive sessions too.

| Question | Setup | Result |
|---|---|---|
| May something follow the heredoc marker on a command's `!` line? | `bun … <<'MARK' 2>&1 \|\| echo …` | No. In `default` and `acceptEdits` modes the block is refused. |
| Can Claude pass JSON in a heredoc without an approval? | `bun … <<'EOF'` and `{"branch": …}` | No. The same two modes refuse "a quote after an opening brace". |
| And lines such as `branch: feat/x`? | `bun … 2>&1 <<'MARK'`, with quotes, `$(…)`, `&&` and a Markdown code block with braces | Yes, in `default`, `acceptEdits` and `auto` modes. |
| Does an approval prompt appear in an interactive session? | The command's own block in that shape, then such a call by Claude, in the same three modes | No. Typed text with both kinds of quotes, `$(x)`, `$1`, backticks and `<c>` arrived as typed. |

## Starting cooks with /soyer:cook

Run on 2027-01-01 with Claude Code 2.1.358, tmux and macOS, using Haiku sessions in a throwaway project on a private tmux server, with the finished command. Its remote was not on GitHub, so Claude always had to give a check.

| Question | Setup | Result |
|---|---|---|
| Does an approval prompt appear? | A prompt of three lines in `default` and `acceptEdits` modes, and one of one line in `auto` mode, in hand-opened sessions. | No. All three cooks started, and the saved prompts were exactly as typed, with both kinds of quotes, `$(whoami)`, `$1`, a backtick, `&` and `<`. |
| Does it work when pasted? | The whole message of three lines was pasted; then only the text after a typed `/soyer:cook`; then a whole message of one line. | The first was not run as a command, so Claude did the work itself. The other two worked. |
| Does `--handoff < do the second option` name that option? | After Claude had offered two options, in `default` mode. | Yes, and the cook had the brief's text in its own prompt, so it did not have to read the file. The cook itself ran in `auto` mode. |
| Does `^` work after a suggested slash command? | After Claude had suggested `/mk hello` for a file. | Yes. The cook ran `/mk hello` and knew its leg and check, also after `/clear`. When Claude had only been told to repeat such a line, it started nothing and said why. |
| And `< /command`? | One that answers with a `/goal` line, and one that takes over two minutes. | Both started. The first cook had its goal set and reached it. Claude Code moved the second command to the background, and Claude went on when it ended. |
| Does `< do that` start something in a new session? | As the first message. | No. Claude asked what to do. |
| What does `/soyer:cook /mk hi` do? | In `auto` mode with Haiku and `default` mode with Sonnet. | Claude Code ran `/soyer:cook hi` and `/mk hi`. The command now tells Claude to start nothing then and to say what to type instead, and both did. With a flag in between, `/mk hi` became the cook's prompt. |
| How does Claude Code read a first prompt that begins with a folder in `/`? | `claude -- "/dev start"` with a project command `/dev`, and `/tmp is full…`, `/home` and `/nosuch is odd…` without one. | The command ran. `/tmp …` and `/home` were plain text. `/nosuch …` was an unknown command. So Soyer passes such a prompt on as it is. |
| Does `< /usr needs a note, so create …` do that work itself? | In `default` mode. | No. Nothing was started or written, and the reply said how to type it. |
