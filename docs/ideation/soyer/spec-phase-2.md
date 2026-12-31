# Implementation Spec: Soyer - Phase 2: Approved launches and hard stops

**Contract**: ./contract.md
**Estimated Effort**: L

## Technical Approach

This phase lets the orchestrator act. It adds three subcommands: `start` (create an effort's worktree and window, and launch its first leg), `launch` (launch the current leg of a started effort) and `finish` (remove the worktree and close Soyer's panes).

Approval uses Claude Code's own permission prompt. A `PreToolUse` hook recognises these subcommands, plus PR merges and worktree deletions, and returns `permissionDecision: "ask"`. A live test showed that this prompts in `auto` and `acceptEdits` modes even for an allow-listed command (`docs/research/live-tests.md`). In `bypassPermissions` and `dontAsk` modes, where nobody would be asked, the hook returns `deny`.

It is a guardrail, not a security boundary: it matches known command forms, and a script that merges internally is not caught.

Phase 1 provides `src/contract.ts`, `src/state.ts`, `src/tmux.ts`, `src/git.ts`, `src/run.ts` and the test fixture. Reuse them.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **Claude Code's own permission prompt, forced by a hook** — rejected: a separate approval command with stored tokens. There is no approval system to build.
- **Active worker large on the left, finished legs stacked on the right** — rejected: active worker only, or even columns. Keeps history visible while leaving most of the width to current work.
- **Finished panes stay until the effort ends** — rejected: closing at the next launch or when the check passes. The user closes them by hand when they choose.
- **Keep a crashed or exited worker's pane, and relaunch in the same spot** — rejected: letting tmux close it. Its last output is often the only clue.
- **An effort's window closes only with its worktree, after approval** — rejected: closing on merge. The user may still be reading a pane.
- **Workers are named `<effort>/<number>-<leg>`** — rejected: a project prefix. The tmux session and status line show the project.
- **Tag each worker's pane with its effort and leg** — rejected: pane IDs in the contract. The tag disappears with the pane.
- **No auto mode or helper panes in this version** — rejected: including them now. The user chose only several efforts and hard stops.

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/<component>.test.ts`

**Playground**: the phase 1 fixture. Its stub `claude` records its arguments and environment, then waits.

**Why this approach**: pane layout and hook decisions can be read back as text from tmux and stdout.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `bin/worker.sh` | Runs inside the new pane and becomes the `claude` process |
| `src/names.ts` | Effort ids, window names and session names |
| `src/layout.ts` | Adds a worker pane and arranges the window |
| `src/launch.ts` | `start` and `launch` |
| `src/finish.ts` | `finish` |
| `src/overlap.ts` | Finds efforts with shared files |
| `src/guard.ts` | Decides ask, deny or nothing for a tool call |
| `src/hooks/pre-tool-use.ts` | Hook entry for the guard |
| `hooks/guard.sh` | Cheap filter in front of the guard |
| `tests/names.test.ts` | Naming |
| `tests/layout.test.ts` | Pane arrangement, focus and the user's own panes |
| `tests/launch.test.ts` | Start and launch |
| `tests/finish.test.ts` | Finish |
| `tests/overlap.test.ts` | Overlap warnings |
| `tests/guard-launch.test.ts` | Approval for start and launch |
| `tests/guard-stops.test.ts` | Merges and worktree deletion |

### Modified Files

| File Path | Changes |
| --- | --- |
| `hooks/hooks.json` | Register `PreToolUse` for `Bash` and `ExitWorktree` |
| `src/cli.ts` | Add `start`, `launch` and `finish` |
| `src/tmux.ts` | Add pane creation, tagging, swapping and closing |
| `src/git.ts` | Add worktree creation and removal |
| `src/render.ts` | Role text and next steps mention the new subcommands |
| `tests/helpers/fixture.ts` | Recording `claude` stub, pane geometry reader |
| `README.md` | Launching, approvals and their limits |

## Implementation Details

### Names

```typescript
function effortId(branch: string): string;                 // feat/login -> feat-login
function sessionName(effort: Effort, legNumber: number, attempt: number): string;
// feat-login/3-build, then feat-login/3-build.2
```

`3-build` is the leg's position and `id`. The attempt comes from `@soyer_attempt` on the leg's existing pane, plus one. If that pane is gone, start again at 1.

**Feedback loop**:

- **Playground**: `tests/names.test.ts`, reading the recorded stub arguments
- **Experiment**: `feat/login`, `fix/a/b`, a relaunch, and a relaunch after its pane was closed; assert the window name equals the effort part
- **Check command**: `bun test ./tests/names.test.ts`

### Launching

`start <effort>`:

1. Refuse if the effort is not `not-started`, or no orchestrator pane exists.
2. Create the worktree with plain `git worktree add` at `<main checkout>/.worktrees/<effort id>`, on a new branch from the freshly fetched `origin/<default>`, with `--no-track`. With no remote, use the local default branch.
3. If `.worktrees/` isn't already ignored, add it to `.git/info/exclude`. Never edit the project's `.gitignore`.
4. Open a window after the orchestrator's with `new-window -d`, named with the effort id and with `automatic-rename` off, and launch leg 1 in it.

If opening the window fails, leave the worktree in place and say so; `launch` can continue from there.

`launch <effort>`: launch the current leg. Refuse if its worker is already `starting`, `working` or `attention`, naming the pane. If the effort's window is gone, recreate it.

`bin/worker.sh <session name> <brief file>`:

1. Set `remain-on-exit on` for its own pane, before anything can exit.
2. Unset `CLAUDECODE` and `CLAUDE_CODE_CHILD_SESSION`.
3. `exec claude --name "$1" -- "$(cat "$2")"`.

The brief file is `.soyer/briefs/<effort>-<leg>.md`: the effort's goal, the leg's title and prompt, relevant decisions, and its check. Passing a file path to the script avoids tmux's command length and quoting limits. Pass `SOYER_ROOT`, `SOYER_EFFORT` and `SOYER_LEG` with `-e`, and tag the pane `@soyer_state=starting` with `@soyer_started_at` in seconds.

**Pattern to follow**: `/Users/tinetti/Projects/claude-tmux/bin/pane:412-474` for resolving window ids and in-pane `remain-on-exit`. Copy the technique; do not depend on the plugin.

**Feedback loop**:

- **Playground**: `tests/launch.test.ts`
- **Experiment**: a branch with slashes; a repo with and without a remote; a brief containing quotes, `$(...)`, `#` and a trailing `;`; a leg that is already running; a `claude` that exits at once
- **Check command**: `bun test ./tests/launch.test.ts`

### Layout

1. Split the effort's window with `split-window -d`.
2. `swap-pane -d` so the new pane is first.
3. Set `main-pane-width` to `66%` and apply `main-vertical`, both on that window only.

For a relaunch, use `respawn-pane` on the leg's exited pane so it keeps its spot. If that pane isn't the main one, swap it there.

Set `pane-border-status top` and a `pane-border-format` on the effort's window only. The format shows the leg number, id and a label chosen from `@soyer_state`. For panes without a Soyer tag, show the tmux default title.

The user's own panes join the right-hand stack and are never closed. No operation may change the active window or active pane of any client.

**Feedback loop**:

- **Playground**: `tests/layout.test.ts`, reading `#{pane_id} #{pane_left} #{pane_width} #{pane_active}`
- **Experiment**: 1, 2 and 4 legs; a pane the user split; the user focused on the soyer window, on the effort's old worker, and on their own pane; an 80-column and a 200-column window. The main pane is 60-70% wide at 200 columns
- **Check command**: `bun test ./tests/layout.test.ts`

### Overlap

Two entries overlap when they are equal, or when one is a directory (trailing slash) containing the other. Compare against every effort that is `active`, `legs-done` or `worktree-missing`. Skip `not-started` and `finished` ones.

The guard puts the warning in the approval prompt itself, so the user sees it while deciding: `Start feat-login? Overlaps fix-nav: src/nav.ts`. `start` also prints it.

**Feedback loop**:

- **Playground**: `tests/overlap.test.ts`
- **Experiment**: same file; directory and file inside; `src/a/` and `src/ab.ts` (no overlap); a finished effort; an empty file list
- **Check command**: `bun test ./tests/overlap.test.ts`

### Guard

```typescript
type Verdict = { decision: "ask" | "deny"; reason: string } | null;
function judge(input: PreToolUseInput, project: { root: string } | null): Promise<Verdict>;
```

| Recognised | Examples |
| --- | --- |
| Soyer actions | this plugin's `src/cli.ts` with `start`, `launch` or `finish` |
| PR merge | `gh pr merge`, `gh api .../pulls/N/merge` |
| Worktree deletion | `git worktree remove`, including `git -C dir worktree remove`; `rm -r` on a path under `.worktrees/`; the `ExitWorktree` tool with its remove action |

- Match anywhere in a compound command (`a && gh pr merge 3`).
- Outside a project with a Soyer contract, return nothing.
- Apply in every session in the project, workers included, and from linked worktrees.
- `hooks/guard.sh` reads stdin and exits 0 at once unless it contains `merge`, `worktree`, `ExitWorktree` or `src/cli.ts`. Only then does it start bun. Check the first two loosely; the TypeScript code makes the real decision.
- If bun fails after the filter matched, exit 2, which blocks the call. A crash must not become an approval.

Both guard test files must run the command registered in `hooks/hooks.json`, and assert that its matcher covers `Bash` and `ExitWorktree`.

**Feedback loop**:

- **Playground**: `tests/guard-launch.test.ts` and `tests/guard-stops.test.ts`
- **Experiment**: every row above in `default`, `auto`, `acceptEdits`, `bypassPermissions` and `dontAsk`; from a linked worktree; in a project without a contract; and `git status`, `git worktree list`, `git merge-base` and `gh pr view`, which must not prompt
- **Check command**: `bun test ./tests/guard-launch.test.ts ./tests/guard-stops.test.ts`

### Finish

`finish <effort>` refuses if any of its workers is `starting`, `working` or `attention`. It removes the worktree with plain `git worktree remove`, never `--force`, so git refuses when there are uncommitted changes. Only after that succeeds does it close Soyer's panes. The window closes by itself unless the user has their own panes in it. The branch is kept.

**Feedback loop**:

- **Playground**: `tests/finish.test.ts`
- **Experiment**: clean; uncommitted changes (nothing closes); a working worker; a pane the user split
- **Check command**: `bun test ./tests/finish.test.ts`

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/names.test.ts` | Session and window names, relaunches |
| `tests/layout.test.ts` | Widths, stack order, focus, the user's panes |
| `tests/launch.test.ts` | Worktree, window, pane, brief and refusals |
| `tests/finish.test.ts` | Order of operations and refusals |
| `tests/overlap.test.ts` | Overlap and no overlap |
| `tests/guard-launch.test.ts` | Ask and deny for Soyer actions |
| `tests/guard-stops.test.ts` | Ask and deny for merges and deletions, no false prompts |

### Manual Testing

- [ ] In a real session in auto mode, ask the orchestrator to start an effort, and answer the prompt
- [ ] Decline a `gh pr merge` prompt and confirm nothing was merged

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Guard | Merge not recognised | A script or alias that merges | Merge without a prompt | Accepted; documented in the README |
| Guard | Slow tool calls | Runs before every Bash call | Every session feels slower | The shell filter exits before bun starts |
| Launch | Trust prompt | Claude Code doesn't trust the worktree | Worker waits silently | Stays `starting`; phase 3 reports it |
| Launch | Plugin not enabled in the worker | Installed for one project only | No worker events | Stays `starting`; phase 3 reports it; README says to install for the user |
| Launch | Branch already exists | Earlier attempt | `git worktree add -b` fails | Use the existing branch if it has no worktree; otherwise report it |
| Layout | Cramped stack | Four or more finished legs | Hard to read | Accepted; the user closes panes marked safe |
| Finish | Uncommitted work | Worker left changes | Work could be lost | Never use `--force` |

## Validation Commands

```bash
bunx tsc --noEmit
bun run lint
bun run format:check
bun test
```
