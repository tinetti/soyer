# Soyer

A Claude Code plugin that turns one session into the orchestrator of a tmux session. The orchestrator holds the plan for a project, and always knows where each piece of work stands, even after `/clear`.

Soyer can keep the plan and report progress. It cannot launch workers yet.

## How it works

- A plan has **efforts**, one per branch. Each effort has **legs**, done in order.
- Each leg has a **check**: a shell command, run in the effort's worktree, that exits 0 once the leg is done. The current leg is the first one whose check does not pass.
- The plan is stored in `.soyer/contract.json` in the main checkout, and git ignores it. Progress is never stored. It is worked out each time from git, GitHub, tmux and the checks, so it stays right when you merge a PR or close a pane yourself.

## Prerequisites

- [bun](https://bun.sh), git 2.36 or later, tmux and Claude Code
- `gh`, logged in, to see pull requests. Without it, Soyer works but reports them as unknown

## Install from this folder

In Claude Code:

```
/plugin marketplace add /path/to/soyer
/plugin install soyer@soyer
```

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
