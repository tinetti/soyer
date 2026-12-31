# Soyer

A Claude Code plugin that turns one session into the orchestrator of a tmux session. The orchestrator holds the plan for a project, launches workers for it, and always knows where each piece of work stands, even after `/clear`.

Soyer launches a worker only after you approve it. It does not notice yet when a worker stops: ask for the status to find out.

## How it works

- A plan has **efforts**, one per branch. Each effort has **legs**, done in order.
- Each leg has a **check**: a shell command, run in the effort's worktree, that exits 0 once the leg is done. The current leg is the first one whose check does not pass.
- The plan is stored in `.soyer/contract.json` in the main checkout, and git ignores it. Progress is never stored. It is worked out each time from git, GitHub, tmux and the checks, so it stays right when you merge a PR or close a pane yourself.

## Launching

The orchestrator proposes each step, and runs one of these when you agree:

| Action            | What it does                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start <effort>`  | Creates a worktree in `.worktrees/`, on a new branch from the remote's default branch, opens a tmux window for the effort and launches its first leg |
| `launch <effort>` | Launches the current leg, or relaunches it in the same pane if its worker exited                                                                     |
| `finish <effort>` | Removes the worktree and closes Soyer's panes. The branch is kept                                                                                    |

- The newest worker is large on the left, and earlier legs stack on the right until the effort is finished. Close them yourself whenever you like. Soyer never closes a pane it did not create, and never moves your focus.
- Workers are named `<effort>/<number>-<leg>`, such as `feat-login/3-build`, with `.2` and so on for relaunches.
- If a worker stays at `starting`, look at its pane. Claude Code may be asking whether you trust the new folder.
- `start` warns when the effort plans to touch the same files as an unfinished one.
- `finish` stops if there are uncommitted changes or untracked files. Files that git ignores, such as `.env.local`, are deleted with the worktree.
- For now a worker counts as busy for as long as its Claude session is open, so quit it before `finish`.

## Approvals

In a project with a Soyer plan, Claude Code asks you before any session, not only the orchestrator:

- starts, launches or finishes an effort
- merges a pull request, with `gh pr merge` or the merge endpoint through `gh api`
- deletes a worktree, with `git worktree remove`, `rm -r` under `.worktrees/`, or the `ExitWorktree` tool

This holds in auto mode, and for commands you have allow-listed. In `bypassPermissions` and `dontAsk` modes, where Claude Code would not ask, they are denied.

**This is a guardrail, not a security boundary.** It recognises these forms of the commands. A script, an alias or another tool that merges or deletes is not caught. If the check itself fails, the call is blocked.

## Prerequisites

- [bun](https://bun.sh), git 2.36 or later, tmux (tested with 3.6) and Claude Code
- `gh`, logged in, to see pull requests. Without it, Soyer works but reports them as unknown

## Install from this folder

In Claude Code:

```
/plugin marketplace add /path/to/soyer
/plugin install soyer@soyer
```

Install it for your user, not for one project, so that it is also active in the worktrees where workers run.

## Commands

| Command          | What it does                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `/soyer:promote` | Makes this session the orchestrator, names its tmux window `soyer`, and turns the conversation so far into a plan |
| `/soyer:status`  | Shows every effort, its current leg, the next step, past decisions and warnings                                   |

Run them inside tmux, in a git repo. A project has one orchestrator at a time. After `/clear` or a resume, the orchestrator is briefed again automatically.

## Safety

Checks are shell commands that run without asking, so Soyer refuses a contract that git tracks: it could have come from someone else's repo. For the same reason, its commands and hooks start bun with Soyer's own settings, so the project's `bunfig.toml`, `tsconfig.json` and `.env` are never loaded. A check that needs a value from `.env` must load it itself.

## Development

```bash
bun install
bun run check
```

The tests use real git and a private tmux server, and need tmux installed.
