# Implementation Spec: Soyer Board - Phase 3: Saved progress and the full plan

**Contract**: ./contract.md
**Estimated Effort**: L

## Technical Approach

The check that already runs when a cook stops saves its result under `.soyer/progress/`. The popup reads those files and the plan, and shows every effort and leg at once, with the age of what it shows. Then it refreshes in the background what is out of date, and redraws as results arrive.

Working out the plan from saved results is a pure function in `src/plan.ts`. Refreshing is separate, in `src/progress.ts`. `deriveState()` stays as it is: start, launch, finish and `/soyer:status` still run the checks live, because they decide things and the board only shows them.

`tests/wording.test.ts` fails if the README, a command, a hook description or a message in `src` says "orchestrator". Everything that people or sessions read says Soyer instead. Names inside the code, such as `src/orchestrator.ts`, the role tag and the CLI subcommand, keep the word, and so do these specs when they mean the code.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **Progress may be stored** — rejected: working it out afresh every time. A full board would otherwise be slow.
- **PRs are looked up when the popup opens and on refresh** — rejected: every minute. The popup is open briefly, and the age of the results is shown.
- **Cooks that need the user come first in the popup, then the plan** — rejected: plan order only.
- **One Soyer per plan; the work plan will live in the main work repo** — rejected: a plan in a folder above the repos. Multi-repo plans come next, so key saved results by effort and leg, never by repo.
- **tmux is the board** — rejected: a pane inside Claude Code, or Soyer as its own program.

Out of scope: a live HTML page, actions in the popup other than jumping and refreshing, and a faster `/soyer:status`.

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/progress.test.ts`

**Playground**: the fixture's repo, worktrees and `gh` stub, with checks that append a line to a file so that runs can be counted.

**Why this approach**: the risk is running a check too often or at the wrong time, which a count of runs shows directly.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/progress.ts` | Saves, reads and refreshes results |
| `src/plan.ts` | The whole plan from saved results and panes |
| `tests/progress.test.ts` | When checks and lookups run |
| `tests/board-plan.test.ts` | What the popup shows |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/settle.ts` | Save the result of its check |
| `src/git.ts` | `headOf(worktree)` |
| `src/run.ts`, `src/checks.ts` | An optional `AbortSignal` that ends the process group, for a popup that closes: SIGTERM, then SIGKILL after 5 seconds |
| `src/popup.ts`, `src/render-board.ts` | The plan section, the refresh key, ages and errors |
| `README.md` | What is stored, when it is refreshed, and that deleting it is safe |

### Deleted Files

None.

## Data Model

Git already ignores `.soyer/`. Each result has its own file, written beside it and renamed, so that processes that save at the same time never lose each other's work.

```typescript
// .soyer/progress/checks/<effort>/<leg>.json
interface SavedCheck {
  /** The command that ran. Another one makes this out of date. */
  check: string;
  /** HEAD of the worktree before the check started. */
  commit: string;
  result: "pass" | "fail" | "timeout";
  at: number; // ms
}
// .soyer/progress/prs/<effort>.json
interface SavedPr { pr: PullRequest | "none"; at: number }
```

A file that is missing or damaged counts as no result. Files of efforts that left the plan are ignored.

## Implementation Details

### Saving

**Pattern to follow**: `writeEvent()` in `src/events.ts`

- `settle()` reads HEAD before the check and saves after it, before it changes the pane's state. Saving must never stop the state change or the event, so a failure to save is ignored.
- A check that could not run at all saves nothing.
- If `.soyer/` is gone, save nothing and do not create it, as `writeEvent()` does.

### When a check runs again

| Situation | On opening | On `r` |
| --- | --- | --- |
| No saved result for the current leg | Run | Run |
| Its command or the commit has changed | Run | Run |
| Same command and commit | Keep | Run |
| An earlier leg that passed, same command and commit | Keep | Keep |
| The effort has a cook that may be working: starting, working, checking, or showing a prompt | Do not run | Do not run, and say why |
| The effort is merged, not started, or has no worktree | Do not run | Do not run |
| A refresh of this popup is still running | | Do nothing |

The current leg is the first whose result is not a pass. Legs run in order, stopping at the first that does not pass, as in `deriveEffort()`. Efforts run at the same time, and share a budget of 60 seconds like `/soyer:status`.

PRs of all efforts are looked up on opening and on `r`. If a lookup fails, the saved one stays and the popup shows the reason.

**Key decisions**:

- Look at the panes again right before each check, because a cook may have started since.
- Uncommitted changes do not make a result out of date, because then every edit would re-run the check. The next stop of a cook, a commit or `r` does.
- When the popup closes, for any reason, stop the checks that it started. Save nothing for them.

**Feedback loop**:

- **Playground**: `tests/progress.test.ts`
- **Experiment**: every cell of the table above, with the number of runs; a cook that stops while the popup is open; closing the popup during a check that starts a child process
- **Check command**: `bun test ./tests/progress.test.ts`

### The plan

```typescript
export type LegState = "done" | "current" | "to-come" | "unknown";
export interface PlanLeg { number: number; title: string; state: LegState; cook?: BoardCook; at?: number }
export interface PlanEffort {
  id: string;
  phase: "not-started" | "active" | "legs-done" | "merged" | "worktree-missing";
  pr: PullRequest | "none" | "unknown";
  legs: PlanLeg[];
}
export function planView(facts: PlanFacts): PlanEffort[]; // pure, in plan order
```

| Saved result of the leg | Earlier legs | Shown as |
| --- | --- | --- |
| pass, even if out of date | all done | `✓` done |
| fail or timeout | all done | `▸` current; `check failed` or `check did not finish`, unless its cook says more |
| none | all done, effort started | `?` not checked yet, until the refresh |
| any | one is not done | `○` to come |

A cook's own status wins over the saved result for the words behind a leg, and `!` marks one that needs the user. A cook on a leg that is done or to come is still shown there.

```
Soyer: my-app                     1 needs you · 1 running

NEEDS YOU
> ! feat-login / 3 build   asked a question        4m

PLAN                                       checked 2m ago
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

Enter go to pane   r refresh   Esc close
```

**Key decisions**:

- The PLAN section takes the place of COOKS from phase 2. Cooks whose effort or leg is no longer in the plan go under OTHER COOKS, so none is hidden.
- A lead is shown on its effort's line.
- Rows without a pane are shown but the cursor skips them. When the list has nothing to select, Up and Down scroll it.
- `checked 2m ago` is the age of the oldest result on show, and reads `checking…` during a refresh.
- A merged effort is one line, whatever its checks say, as in `deriveEffort()`.
- If the contract can't be read, show the cooks as in phase 2 and the reason.

**Implementation steps**:

1. Write `planView()` and its tests from the table.
2. Draw it from saved files before starting any check or `gh`.
3. Start the refresh, and redraw after each result.
4. Add `r`.

**Feedback loop**:

- **Playground**: renderer tests first, then an attached client with a `gh` stub and a check that hang
- **Experiment**: no saved results; all passed; the first leg failing after a later one passed; an effort with no legs left to do; a plan with 10 efforts of 6 legs at 80x24; `gh` missing
- **Check command**: `bun test ./tests/board-plan.test.ts`

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/progress.test.ts` | Contract criterion 7 |
| `tests/board-plan.test.ts` | Contract criterion 6 |

**Key test cases**:

- A cook stops: its check runs once, and opening the popup does not run it again
- A new commit, and an edited check, each cause one run
- No check starts while the effort's cook works, also if it starts between opening and the check
- The plan is on screen while a check and `gh` are still running
- `gh` fails after it once worked: the old PR, its age and the reason are shown
- Deleting `.soyer/progress` and opening the popup gives the same view after the refresh
- Two processes save at the same time, and both results are kept

### Manual Testing

- [ ] With a real plan of at least two efforts, compare the popup with `/soyer:status`

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| A check takes longer than the budget | Save `timeout`, show `check did not finish`, and offer `r`. A pass of the same command stays instead, with its age |
| `gh` fails or is missing | Keep the saved PR and show the reason |
| The disk is full or not writable | Show what was found now; nothing is saved |
| git cannot list worktrees | Keep the saved results, run no checks and show the reason |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Saved checks | Old pass shown | Uncommitted work breaks a leg that is done | `✓` until a commit, a stop or `r` | Accept: a check must stay true once passed, and the age is shown |
| Saved checks | Depends on something outside git | A check that looks for a PR | Out of date until `r` | The refresh key |
| Refresh | Runs beside a cook | The user types a prompt just after the check began | Both use the worktree | Accept: `/soyer:status` does the same today |
| Refresh | Check left running | The popup is killed with SIGKILL | It runs until its time limit | Accept |
| Plan | Differs from `/soyer:status` | Status runs the checks live and the popup shows saved ones | The user may doubt either | Show the age; `r` brings them together |

## Validation Commands

```bash
bun run typecheck
bun run lint
bun run format:check
bun test ./tests/progress.test.ts
bun test ./tests/board-plan.test.ts
bun test ./tests/wording.test.ts
bun run test
```

## Rollout Considerations

The first opening has no saved results, so legs show `?` until their checks have run. Cooks that Soyer launches use the installed plugin and not `--plugin-dir`, so the trial on a real plan needs a release (see Releasing in the README). Before one, only Soyer's own session and hand-opened sessions can be tried, each started with `--plugin-dir`. Until 1.x there is no upgrade path between versions, so do not recognize or convert anything of an earlier build.
