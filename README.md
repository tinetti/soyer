# Soyer

A Claude Code plugin that turns one session into Soyer, the orchestrator of a tmux session. Soyer holds the plan for a project, launches cooks for it, and always knows where each piece of work stands, even after `/clear`.

You agree on the plan, and Soyer launches the cooks for it. When a cook stops, its work is checked and Soyer hears the result within 30 seconds.

## How it works

- A plan has **efforts**, one per branch. Each effort has **legs**, done in order.
- Each leg has a **check**: a shell command, run in the effort's worktree, that exits 0 once the leg is done. The current leg is the first one whose check does not pass.
- The plan is stored in `.soyer/contract.json` in the main checkout, and git ignores it. Before Soyer decides anything, it works progress out afresh from git, GitHub or GitLab, tmux and the checks, so it stays right when you merge a PR or close a pane yourself.
- Soyer also keeps one **note** in the plan on where things stand, because `/clear`, compaction and a takeover lose what was only said. It holds what Soyer is waiting for, what it agreed with sessions that it did not launch, approvals you gave that it has not used yet, and questions that you still have to answer. Each new note replaces the last one, and its age is shown with it. Cooks and leads do not get it.
- **What survives `/clear`:** the goal, the efforts and their legs, the decisions, the note, and progress, which is worked out afresh. Anything else that was only said in the conversation is lost, so ask Soyer to put it in the note if it matters.
- The last result of each check and the last known PR of each effort are kept in `.soyer/progress/`, only so that [the plan and its cooks](#the-plan-and-its-cooks) show at once. They are refreshed when a cook stops and when you open that list. Deleting the folder is safe: the checks run again, and nothing else is lost.

## Cooks

Every Claude session under Soyer is a **cook**. Some are launched by Soyer to do one leg of an effort, or to [lead](#lead-cooks) one. Any other Claude session in Soyer's tmux session, which you opened by hand, is a cook too. `/soyer:status` shows them as a tree:

```
Cooks:
- Soyer: pane %1 (this project)
  - feat-login
    - lead: pane %4, waiting for its legs
      - leg 3, build: pane %7, working
      - leg 2, plan: pane %5, idle
  - opened by hand: pane %9 in window notes, open
```

Each cook is told which pane Soyer is in and where the cook itself belongs: when its session starts, and after `/clear` or compaction. A session that you opened by hand hears it with its first prompt. If that prompt is `/soyer:soyer`, it is not told, because it is about to become Soyer. If another session becomes Soyer, cooks hear it at their next prompt, or after their next tool call if they are busy, once per change. Subagents, and a `claude` that runs inside a cook, are not cooks.

A session that started before Soyer was installed or updated becomes a cook at its next prompt. Until then, status counts it in a warning.

## Taking over

A tmux session has one Soyer, and so does a project. `/soyer:soyer` makes the session you type it in Soyer, and replaces any other that is in the way. If that would end a running Claude session, the new session asks you first and names the Soyer that would end: its project, pane and window. Nothing changes before your yes. After a no, the old Soyer stays and the new session does not become Soyer. Once you agree, it takes up to 10 seconds:

- The old Soyer's Claude session exits, even if it is busy. Its pane stays open, and `claude --resume` in the project's folder brings its conversation back, as a cook. If its window was called `Soyer`, and the pane does not go back to a shell, the window is now called `Previous Soyer`. At its next prompt, the resumed session is renamed from `Soyer (<project>)` to `Previous Soyer (<project>)`.
- Its background wait ends. News that it had not reported yet goes to the new Soyer.
- Cooks that Soyer launched stay with their project. If the takeover leaves another project's cooks without a Soyer, you get a warning.

Soyer only stops the Claude session that took the role, or one that started in its pane later and was briefed as Soyer. Any other session that you start there is left alone. If Soyer cannot tell, several run side by side in the pane, or the old one does not exit, the command fails, names the pane and says what to do. A cook that Soyer launched cannot become Soyer itself.

A conversation that you resume in a project with a Soyer plan, in any pane, is told which session is Soyer now, in case it used to be Soyer itself.

After updating Soyer from a version without this, run `/soyer:soyer` once more in Soyer's pane, so that the plugin knows which session it is.

## Launching

Once you have agreed to the plan, Soyer runs these as it goes along. It asks you before `finish`, unless you [turned that off](#settings) for merged efforts, and before it relaunches a cook that exited:

| Action            | What it does                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start <effort>`  | Creates a worktree in `.worktrees/`, on a new branch from the remote's default branch, opens a tmux window for the effort and launches its first leg |
| `launch <effort>` | Launches the current leg, or relaunches it in the same pane if its cook exited                                                                       |
| `finish <effort>` | Removes the worktree and closes Soyer's panes, the lead's too. The branch is kept                                                                    |

- The newest cook is large on the left, and earlier legs stack on the right until the effort is finished. Close them yourself whenever you like. Soyer never closes a pane it did not create, and launching never moves your focus.
- Launched cooks are named `<effort>/<number>-<leg>`, such as `feat-login/3-build`, with `.2` and so on for relaunches.
- If a cook stays at `starting`, look at its pane. Claude Code may be asking whether you trust the new folder.
- `start` warns when the effort plans to touch the same files as an unfinished one.
- `finish` stops if there are uncommitted changes or untracked files. Files that git ignores, such as `.env.local`, are deleted with the worktree.
- `finish` also stops while a cook is still open, unless its leg is done. A lead that only waits for its legs does not stop it.

## Starting a cook yourself

`/soyer:cook <prompt>` starts a cook for one piece of work at once, without a plan to agree on first. Type it in any Claude session of a project that has a running Soyer: Soyer's own, a cook's, or one that you opened by hand.

```
/soyer:cook --opus --high send people back to the page they came from after they log in
```

Claude picks a branch name, a goal, the files it will probably touch and perhaps a check, and starts an effort with one leg. Your prompt reaches the cook as you typed it. From then on it is an effort like any other, and Soyer hears of it. The cook starts from the remote's default branch, wherever you type the command.

| Option                                            | What it does                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| `--name <branch>`                                 | Uses exactly this branch name. Without it, Claude picks one       |
| `--focus`                                         | Goes to the cook's pane. Without it, your focus stays where it is |
| `--handoff`                                       | Claude also writes the cook a brief from this conversation        |
| `--opus`, `--sonnet`, `--haiku`, `--fable`        | The cook's model, also when it is relaunched                      |
| `--low`, `--medium`, `--high`, `--xhigh`, `--max` | How much the cook reasons, also when it is relaunched             |

Options come first. The first other word starts the prompt, and everything from there on belongs to it:

| Typed                    | The cook's prompt                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `--opus fix it`          | `fix it`, with Opus                                                                     |
| `fix it --opus`          | `fix it --opus`                                                                         |
| `'fix it'` or `"fix it"` | `fix it`. Double quotes stay if there is a `"`, a backtick, a `$` or a `\` between them |
| `<Header> is too wide`   | `<Header> is too wide`, because a tag is not a request                                  |
| `claude fix it`          | `fix it`, and the reply shows that                                                      |
| `< do the second option` | What Claude writes from this request and your conversation                              |
| `< /command`             | The output of that command                                                              |
| `^`                      | The command that Claude suggested last                                                  |

`<` with a request, `^` and `--handoff` use the conversation that you type them in. `< /command` cannot see it:

- **`<` with a request.** The cook cannot see your conversation, so Claude writes a prompt that names what "it" or "the second option" is. If Claude cannot tell, it asks you and starts nothing. The reply shows the prompt.
- **`< /command`.** The command really runs, in a Claude session of its own in the main checkout, so it can change files there. It cannot ask for a permission, and fails if it needs one. Nothing is saved until it ends, and it gets at most 10 minutes. If you stop `/soyer:cook`, it is stopped too. Claude Code may stop waiting for a command that takes over two.
- **`^`.** This is for a slash command, or `claude` with a prompt. It takes the model and reasoning from the suggestion too, unless you give your own. For any other shell command, use `/tmux:pane ^`.
- **`--handoff`.** It goes with a prompt, `<` or `< /command`, but not with `^`. The brief has the goal, paths, decisions and pitfalls from your conversation. The cook gets it with its own brief, also when it is relaunched, and it is kept in `.soyer/handoffs/`.

If the prompt is a slash command, such as `/goal the tests pass`, the cook runs it, and gets its brief beside it. This is so for the legs of a plan as well. The command must exist in the cook's worktree: one that is only on your branch is unknown there.

If Claude asks you something first, Claude Code may ask you to approve the call that starts the cook after you answer.

- **The check.** If Claude finds a command that shows when this work is done, and that fails in the new worktree, that is the leg's check. Otherwise the leg is done once its branch has a pull request that is open or merged. Without a working `gh`, or `glab` on GitLab, you have to say how to tell that the work is done.
- The name is taken if an effort, a branch here or on `origin`, a pull request or a folder in `.worktrees/` has it, or if git could not have both, such as `feat` and `feat/x`.
- If the worktree or the cook cannot be started, the effort stays in the plan, and the reply says how to go on.

It differs from `/tmux:pane` in a few ways:

- It always makes a branch, a worktree and a window, so `--here`, `--worktree`, `--window` and the sides, such as `--left`, are errors.
- It only opens cooks, so `--sh` and `--` are errors, and so are claude's own options.
- No shell reads your text, not even the value of `--name`.
- A `/command` directly after `/soyer:cook` does not work, because Claude Code runs it separately. Put a flag between them, as in `/soyer:cook --opus /command`, or type `/soyer:cook < run /command`.
- Type `/soyer:cook` yourself. Claude Code does not run it as a command if you paste it along with a text of several lines. Pasting the text after it is fine.

Your text can have about 9,000 characters. Claude Code cannot read a longer command, and stops with `Parser aborted` before Soyer sees it. Put a long spec or log in a file and refer to that. What Claude writes, which is the prompt for `<` and `^` and the brief, is kept under 7,000 characters for the same reason.

Claude Code changes three things before Soyer sees your text. `!` directly before a backtick gets a backslash and a space, `${CLAUDE_PLUGIN_ROOT}` is filled in, and three backticks cut the text short, which is an error. Put such text in a file and refer to that. Never use a line that is exactly `SOYER_COOK_ARGS_END_5c1e8b`: it ends the text, and a shell would run what follows.

## Lead cooks

An effort can have a **lead**: a cook that runs the effort instead of Soyer. It launches the legs, keeps watch over them and talks to you in its own pane. Soyer hears only about the lead, so its own context stays small when many efforts run. For an effort with one leg, a lead is not worth a second Claude session. Soyer offers one when an effort has more legs, and you decide.

- `start <effort> --lead` opens the lead instead of the first leg. `launch <effort> --lead` opens one for an effort that has started already, or relaunches one that exited. The effort always comes first.
- A lead can launch the legs of its own effort only, except when you type `/soyer:cook` in its pane. Starting, finishing and changes to the plan stay with Soyer. While the lead is open, no other session can launch its legs.
- A lead does no legs itself. It is told to only read in the worktree, because its legs work there.
- If the lead exits, Soyer runs the effort again, and gets the news that the lead had not read. Relaunch the lead, or go on without one.
- A takeover leaves leads and their waits alone.
- The lead's pane is at the top right, beside the current leg and above the earlier ones. Its session is named `<effort>/lead`.

## Tidying up

`/soyer:organize` puts every cook in the tmux session where it belongs. No session restarts, and the pane you are typing in keeps the focus. Any cook can run it, as long as Soyer is running in the session.

| Window       | What it holds                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| `Soyer`      | Soyer, alone                                                                                         |
| one each     | The cooks of an effort: the current leg large on the left, the lead and the others stacked beside it |
| `cooks`      | The cooks that you opened by hand, as tiles                                                          |
| as they were | Everything else                                                                                      |

- A cook that you opened by hand moves too, even out of a window that it shares with your editor or a server. Panes that do not run a cook stay where they are.
- Another project's cooks stay, and so does a cook whose effort has its window in another tmux session.
- A Claude session that has not registered yet stays, and is counted in a warning.
- If a pane cannot be moved, for example because the terminal is too small, it stays where it was and the command names it.

## Watching cooks

The border of each launched cook's pane says how it is doing:

| Label                                 | Meaning                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `leg 3 build · starting`              | Launched, but Claude Code has not started its session yet                                      |
| `leg 3 build · working`               | Busy, or stopped a moment ago and its check is running                                         |
| `! leg 3 build · needs attention`     | Waiting for your answer, or stopped without passing its check                                  |
| `✓ leg 3 build · done, safe to close` | Its check passed and it is idle. Closing the pane loses nothing but the conversation on screen |
| `✗ leg 3 build · exited`              | Its session ended before the leg was done. The pane stays, so that you can read what happened  |

A lead's pane has labels of its own:

| Label                         | Meaning                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `lead · starting`             | Launched, but Claude Code has not started its session yet                         |
| `lead · working`              | Busy, or stopped a moment ago and Soyer is working out why                        |
| `lead · waiting for its legs` | Idle, and its wait will wake it                                                   |
| `! lead · needs attention`    | Waiting for your answer, or stopped with legs left and no wait that would wake it |
| `✓ lead · every leg done`     | Every check of the effort passes                                                  |
| `✗ lead · exited`             | Its session ended before the effort was done                                      |

If you type into a cook that is done, its label goes back to `working` at once.

When a launched cook stops, Soyer runs its leg's check, for up to 10 minutes. Soyer keeps `soyer wait` running in the background. It exits, which wakes Soyer, when a cook:

- finishes its leg, or stops without passing the check
- asks a question or for a permission
- has stopped, but the result of its check never came
- exits, or has not started after 20 seconds
- is started with [`/soyer:cook`](#starting-a-cook-yourself) outside Soyer's pane
- has stopped, and its check is still running after 20 seconds

A lead runs its own wait, which reports the legs of its effort. Soyer's wait then leaves those out, and reports the lead: when every leg is done, when it needs you, or when it exits.

Soyer, or the lead, then tells you what happened, goes ahead with the next step and starts another wait. Nothing is lost while no wait is running: the news is kept in `.soyer/events/`, and the next wait or status shows it.

- If Claude Code asks before each wait, allow the command it shows, but only when it ends in `wait`.
- If you interrupt a cook with Esc, Claude Code tells nobody, so its label does not change until its next prompt.

## The count

When a session becomes Soyer, its tmux session gets a count at the end of the status line, after whatever you have there:

```
2 need you · 1 running
```

You see it from every window of that tmux session, and it is up to date within 5 seconds, even while no wait is running. It covers the cooks that Soyer launched, in any tmux session, and the Claude sessions that you opened by hand in Soyer's own. Soyer itself and other projects' cooks are left out.

| Counts as | When a cook                                                                                                           |
| --------- | --------------------------------------------------------------------------------------------------------------------- |
| need you  | asks a question or for a permission, stops without finishing, exits early or never starts. Opened by hand: also stops |
| running   | is starting or working, or its check is running                                                                       |
| neither   | is done, is a lead that waits for its legs, or was opened by hand and has had no prompt yet                           |

- **A visit clears it.** Once you have looked at a cook's pane, it no longer counts, whether or not you answered. It counts again when it needs you for something new. A cook that stops while you are looking at it never counts.
- Claude Code tells nobody when you approve or deny a prompt, or interrupt with Esc. So an approved command is not in the running count until it ends, and an interrupted session stays in it until its next prompt.
- Your tmux config file is not changed, nor the status line of other tmux sessions. If another tmux session takes over, this one gets its status line back. When Soyer only exits, the count stays, because the cooks go on.
- If it says `Soyer: count stopped`, for example after an update, run `/clear` in Soyer's pane or `/soyer:soyer` again.

## The plan and its cooks

Press your tmux prefix and then `S`, in any window of Soyer's tmux session, to see who needs you and how far the plan is, and to go to a cook or back to Soyer:

```
Soyer: my-app                     1 need you · 1 running

  Soyer

NEEDS YOU
> ! feat-login / 3 build   asked a question           4m

PLAN                                      checked 2m ago
  feat-login               no PR
    ✓ 1 design
    ✓ 2 tests
    ! 3 build              asked a question
    ○ 4 pr
  fix-cache                PR #42 open
    ✓ 1 repro
    ▸ 2 tests              working
  feat-search              not started
    ○ 1 plan
  ✓ feat-export            PR #40 merged

OTHER COOKS
    old-effort / 1 plan    done

OPENED BY HAND
    window notes           open

Enter go to pane   s Soyer   r refresh   Esc close
```

Soyer has the top row, and is in neither count. The cursor starts on the cook that has waited longest, so prefix, `S`, Enter takes you to it. If nothing needs you, it starts on Soyer. A cook that you have visited stays listed as `seen`, and no longer counts as needing you. Then comes the plan in its own order, with a lead on its effort's line. Cooks whose effort or leg is not in the plan any more, or whose effort is merged, are under `OTHER COOKS`. What the cooks do is up to date within a second or two.

| Mark | The leg                                                    |
| ---- | ---------------------------------------------------------- |
| `✓`  | is done: its check passed                                  |
| `▸`  | is the current one                                         |
| `!`  | has a cook that needs you                                  |
| `○`  | is to come                                                 |
| `?`  | has not been checked yet, which the refresh is about to do |

| Key                   | What it does                                                                        |
| --------------------- | ----------------------------------------------------------------------------------- |
| Up, Down, `k`, `j`    | Move to another row with a pane, or scroll if there is none in view that way        |
| Enter                 | Go to its pane, also in another window or tmux session                              |
| `s`                   | Go to Soyer, from anywhere in the list. If it has exited, the list says so          |
| `r`                   | Look up the PRs and check the current legs again                                    |
| Escape, `q`, `Ctrl-C` | Close the list, and stop the checks that it started. They get 5 seconds to clean up |

- **The plan shows saved results first**, and `checked 2m ago` is the age of the oldest one on show. Opening the list looks up every PR, and runs a check again only if the leg's command or the worktree's commit has changed since, or if it has no result yet. A check that waits for a pull request runs again until there is one. `r` also runs the check of each current leg again. A leg that passed is not checked again before the next commit, so `/soyer:status`, which runs every check, may know better.
- No check runs while a cook of that effort works, or shows you a prompt, because Claude Code doesn't tell when you have answered it. The cook's own check runs when it stops, and the list shows the result.
- All checks of a refresh share 60 seconds. One that takes longer shows as `check did not finish`, unless it passed before: then that result stays, with its age.
- These checks run with the environment of your tmux server, not that of the cook. If one fails only here, a tool may be missing from that `PATH`.
- If GitHub, GitLab, git or the plan cannot be read, the list says why and shows what it has.
- **The key belongs to your whole tmux server.** It works in the tmux session of every Soyer. In the others it only says that Soyer is not running there.
- If you use prefix `S` for something else, Soyer leaves it alone, and tells you the command that binds another key.
- The key stays when Soyer exits or moves. To remove it, run `tmux unbind-key S`. Soyer binds it again when it next starts.
- With tmux's status line off, there is no count, and the list does not open either.

## What Soyer asks you

Soyer is told to ask you, in its own pane, before it:

- finishes an effort, unless you [turned that off](#settings) and its PR is merged
- merges a pull request or deletes a worktree that you did not ask it to
- relaunches a cook that exited
- ends a running Soyer to take its place

Starting an effort and launching its legs do not ask, because they delete nothing.

**These are instructions, not a block.** Soyer adds no approval boxes of its own, so nothing stops a session that ignores them, and other sessions are not told them. What Claude Code asks depends on your permission mode and rules. To always be asked about a command, add a rule to `permissions.ask` in your Claude Code settings, such as `Bash(gh pr merge:*)`.

## Settings

`/soyer:config` shows Soyer's settings, and `/soyer:config <setting> on` or `off` changes one. They hold in all your projects, and are stored in `~/.config/soyer/settings.json`, or under `$XDG_CONFIG_HOME` if you set that.

| Setting              | While it is on                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `auto-finish-merged` | Once an effort's PR is merged, Soyer finishes it without asking: it removes the worktree and closes its panes |

It is off until you turn it on. Even then, `finish` refuses if the worktree has uncommitted changes or untracked files, or has no branch checked out (a detached HEAD). Soyer is told to bring a refusal to you, and never to force it. If another branch is checked out there, `finish` closes the panes and leaves the worktree alone. Commits made after the merge stay on the branch, which is kept, and `finish` says how many there are.

**Files that git ignores, such as `.env.local`, are deleted with the worktree, and with this setting on nobody asks you first.**

The setting only takes Soyer's own question away. Claude Code may still ask, depending on your permission mode and rules.

## Prerequisites

- [bun](https://bun.sh), git 2.36 or later, tmux (tested with 3.6) and Claude Code
- `gh`, logged in, to see pull requests. Without it, Soyer works but reports them as unknown
- `glab` instead, logged in to the project's host, if the project is on GitLab

To tell where the PRs are, Soyer looks at the hosts that the project's remotes fetch from. What it calls a PR is a merge request on GitLab.

- If any remote is on a host with `github` as a part of its name, such as `github.com` or `github.example.com`, it uses `gh`, even if `origin` is on GitLab.
- Otherwise the host of `origin` decides, or that of the first remote if there is no `origin`. Soyer uses `glab` if that host has `gitlab` as a part of its name, such as `gitlab.com` or `gitlab.example.com`, or if you have logged in to it with `glab auth login --hostname <host>`. For any other host it uses `gh`.
- If it cannot find out whether the host is a GitLab, the PRs are unknown, and the warning says why.
- **If these rules pick the wrong service, there is no warning.** PRs look as if there were none, or are those of the other project. That happens in these cases:
  - A project on GitLab has a mirror on GitHub that is a remote of its own. If you only push to the mirror, make it another push address of `origin` instead: `git remote set-url --add --push origin <url>`, once for each address, the first one too.
  - A project on GitLab fetches from a remote on GitHub, such as an `upstream`. Soyer does not support this, and a push address does not help. `gh` can find a stranger's PR there whose branch has the same name. If that one is merged, the effort looks finished, so don't turn on `auto-finish-merged` in such a project.
  - The PRs are on a GitHub Enterprise host without `github` in its name, while `origin` is on GitLab. Make the GitHub remote `origin`.
- An SSH alias from `~/.ssh/config` is not resolved, so it counts as a host of that name.
- A GitLab whose SSH host has another name than its web address is not recognised, so its PRs stay unknown. Fetch from its web address instead. The one exception is `altssh.gitlab.com`, which counts as `gitlab.com`, but `glab` itself has to know it too: `glab config set ssh_host altssh.gitlab.com --host gitlab.com`.

## Install

In Claude Code:

```
/plugin marketplace add tinetti/claude-plugins
/plugin install soyer@tinetti
```

Install it for your user, not for one project, so that it is also active in the worktrees where cooks run.

To get a new version, run `/plugin marketplace update tinetti` and `/plugin update soyer@tinetti`, then `/reload-plugins` in the sessions that are open. Run `/clear` in Soyer's pane too, because its brief names the folder of the version it was given by.

## Commands

| Command           | What it does                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `/soyer:soyer`    | Makes this session Soyer in place of any other, names its tmux window `Soyer`, and turns the conversation so far into a plan |
| `/soyer:cook`     | Starts a cook from a prompt, [in its own branch, worktree and window](#starting-a-cook-yourself)                             |
| `/soyer:status`   | Shows every effort, its current leg, the next step, the note on where things stand, past decisions, all cooks and warnings   |
| `/soyer:organize` | Moves every cook in this tmux session to the window where it belongs                                                         |
| `/soyer:config`   | Shows Soyer's [settings](#settings), or turns one on or off                                                                  |

Run the first four inside tmux, and the first three in a git repo. After `/clear` or a resume, Soyer is briefed again automatically.

## Safety

Checks are shell commands that run without asking, so Soyer refuses a contract that git tracks: it could have come from someone else's repo. For the same reason, its commands and hooks start bun with Soyer's own settings, so the project's `bunfig.toml`, `tsconfig.json` and `.env` are never loaded. A check that needs a value from `.env` must load it itself.

## Development

```bash
bun install
bun run check
```

The tests use real git and a private tmux server, and need tmux installed.

To try a change before it is released, start Claude Code with `--plugin-dir` and the path of your checkout. Cooks that Soyer launches do not get it that way, so releases are how those are tried.

### Releasing

Soyer is at 0.x: anything may change between minor versions. With [just](https://just.systems) and `gh`:

```bash
just release          # the version follows from the commits since the last release
just release 0.4.0    # or major, minor or patch
```

It runs every check, opens a PR that changes the version and merges it, then tags it and publishes a GitHub release. A `feat` or a breaking change (`!`) makes a minor version, and anything else a patch. [tinetti/claude-plugins](https://github.com/tinetti/claude-plugins) lists Soyer without a version, so it needs no change.

## License

MIT, see [LICENSE](LICENSE).
