# Implementation Spec: Soyer Cooks - Phase 3: Lead cooks

**Contract**: ./contract.md
**Estimated Effort**: L

## Technical Approach

This is the riskiest phase, because it changes who launches, watches and approves. A lead is a Claude session in the effort's window that runs that one effort: it launches legs, keeps a wait running and proposes the next step to the user in its own pane. Soyer starts it and hears only from it.

Almost everything exists already. The approval hook asks in whichever session runs the command, so launches by a lead are approved in its pane without new code. The existing wait is limited to one effort. The new parts are the lead's brief, its states, and deciding who hears each event.

**Who hears an event is worked out when it is read, never stored.** An event about a leg belongs to the effort's live lead, or to Soyer if there is none. So nothing is lost when a lead exits.

An effort without a lead must work exactly as it does now.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **A sub cook is a leg cook under a lead that runs the effort** — rejected: splitting a leg into parts, or a hierarchy for display only. Keeps Soyer's own context small when many efforts run.
- **The user chooses per effort whether it gets a lead** — rejected: a lead for every effort. A one-leg fix does not need two Claude sessions.
- **Launches by a lead are approved in the lead's pane** — rejected: one approval per effort, or only Soyer launching. Nothing launches without the user's yes, and Soyer stays out of each leg.
- **Use the existing wait for leads, limited to one effort** — rejected: a second wait written for leads. Only its pid file, its owner and its choice of events are fixed to the project.
- **One window per effort, one for Soyer and one for hand-opened cooks** — rejected: Soyer beside the leads, or one window per cook.
- **A cook that Soyer launched cannot become the orchestrator.** This includes leads.
- **Say cook instead of worker in everything the user or a session reads; names inside the code stay** — rejected: keeping worker.

Out of scope: messages between cooks, auto mode, and any level below a leg.

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/leads.test.ts`

**Playground**: the fixture; the stub claude plays the lead and its legs, and fires registered hooks.

**Why this approach**: the risk is events reaching the wrong session, which scripted sessions show in seconds.

**Whole suite**: `bun run test` runs the files on 4 workers and takes about 90 seconds. Use single files while building, and run the whole suite at the end.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/lead.ts` | The lead's brief, and what the end of its turn means |
| `tests/leads.test.ts` | Everything below |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/cli.ts` | `--lead` for `start` and `launch`; the internal `settle-lead`; who may run what |
| `src/launch.ts` | Launch a lead; ignore it when looking for busy legs |
| `src/names.ts` | `<effort>/lead`, with `.2` and so on for relaunches |
| `src/layout.ts` | The lead's label and its place |
| `src/organize.ts` | The lead's place |
| `src/state.ts` | `EffortView.lead` |
| `src/events.ts` | Events about a lead; who hears an event |
| `src/wait.ts` | Limit a wait to an effort |
| `src/settle.ts` | Share how a settled state is set |
| `src/finish.ts` | Close the lead too |
| `src/cooks.ts` | The lead in the tree and in a cook's place |
| `src/render.ts` | Leads in the role text, status, next steps and events |
| `src/guard.ts` | Say when a lead is meant |
| `src/tmux.ts` | `isLead` |
| `src/hooks/worker-state.ts` | The lead's states |
| `src/hooks/session-start.ts` | Brief a lead again |
| `hooks/hooks.json` | Only if a lead needs an event that legs do not |
| `tests/helpers/fixture.ts` | Record `SOYER_LEAD`; run the CLI inside a cook's pane |
| `tests/guard-launch.test.ts` | The new wording |
| `tests/organize.test.ts` | Windows with a lead |
| `tests/tree.test.ts` | The lead above its legs |
| `README.md` | Leads, their labels and approvals |

## Implementation Details

### Launching

- `start <effort> --lead` creates the worktree and window, and opens the lead there instead of leg 1. `launch <effort> --lead` opens one for a started effort, or relaunches one that exited. The effort always comes first, since the guard reads it there; reject any other order.
- Environment: `SOYER_ROOT`, `SOYER_EFFORT` and `SOYER_LEAD=1`, without `SOYER_LEG`. Tags: `role` `lead`, `root`, `effort`, `attempt`, `state`, `started_at`, and empty `leg`, `settling` and `reported`.
- Leg cooks must not inherit `SOYER_LEAD`. Commands run from a lead's shell have it, so clear it in the new pane's environment.
- Soyer's role text: when proposing to start an effort with more than one leg, offer a lead and say why; the user decides.

| Command | Lead live | Lead exited | Never had one |
| --- | --- | --- | --- |
| Soyer: `launch X` | Refuse: the lead runs it | Launch the leg; Soyer runs the effort again | As now |
| Soyer: `launch X --lead` | Refuse: already has one | Relaunch in the same pane | Open one |
| Lead of X: `launch X` | Launch the leg | — | — |
| Lead of X: `launch Y`, `launch X --lead`, `start`, `finish`, `apply` | Refuse: ask the user to do it in Soyer's pane | — | — |
| Any: `start X --lead` when X is started | Refuse, and suggest `launch X --lead` | Same | Same |
| Lead of X: `launch X` when X's legs are done or its PR is merged | Refuse, as now | — | — |

Leg cooks and hand-opened cooks keep what they can do now. The refusals guide sessions; they are not a security boundary.

`launchLeg` treats a live pane whose leg is not in the plan as an obstacle unless it is done. Leave leads out before that check.

### The lead's brief

It says: you are the lead cook of this effort, under Soyer; the goal, each leg with its check, the decisions that apply; the commands `status`, `launch <effort>` and `wait`, and that `wait` runs in the background after every launch and every wake; propose one step at a time and wait for the user's yes; do not do legs yourself; never merge or delete a worktree; when every leg is done, say so and stop. Changes to the plan go through Soyer.

`SessionStart` gives it again after `clear`, `compact` and `resume`, with the effort's live state and whether its wait is running, as the re-brief does for Soyer. `startup` already has it as the prompt. On `startup` and `resume`, release the effort's wait.

### The lead's states

| Hook event | State | Event for Soyer |
| --- | --- | --- |
| `SessionStart`, `UserPromptSubmit`, `PostToolUse` | `working`, as for legs | None |
| A question or permission prompt | `attention` | `waiting` |
| `Stop`, `StopFailure` | See below | See below |

When a lead's turn ends, `settle-lead` runs detached and uses the turn counter as `settle` does:

| The effort | Lead's wait running | State | Event for Soyer |
| --- | --- | --- | --- |
| Every check passes | Either | `done` | `done`, saying that the effort's legs are done |
| Not done | Yes | `idle` | None; this is normal while a leg runs |
| Not done | No | `attention` | `needs-attention`: nothing will wake the lead |

Give a wait that is just starting 3 seconds to write its pid file before deciding that none runs.

Labels: `lead · working`, `lead · waiting for its legs`, `! lead · needs attention`, `✓ lead · every leg done`, `✗ lead · exited`. Never say "safe to close" for a lead.

### Waits and events

- A wait started in a live lead's pane is limited to that effort. Its pid file is `.soyer/wait-<effort>.pid`, its owner is the lead's pane, and it looks only at that effort's legs. It takes no argument, so `isWaiting` still recognises its command line.
- Soyer's wait looks at leads, and at the legs of efforts without a live lead.
- Both work out the live leads again on each loop. A lead that exits hands its legs' events to Soyer from then on; a lead that is relaunched takes them back.
- Each wait reads, prints and removes only its own events. Status shows Soyer all of them, marked with who will be told.
- An event about a lead has an empty `leg` and `lead: true`. Check that events written by version one still parse.

**Feedback loop**:

- **Playground**: `tests/leads.test.ts`
- **Experiment**: both waits running while a leg finishes, fails, asks and exits; the lead exits with an event unread; two led efforts; one led and one not
- **Check command**: `bun test ./tests/leads.test.ts`

### Layout

The active leg is large on the left. On the right, the lead is on top and the other legs are below it in descending order. Before the first leg the lead fills the window. Use one function for the order of an effort's panes in both `layout.ts` and `organize.ts`. Keep what version one promises: launching never moves the focus, and zoom is kept.

### Status, tree and finish

- Soyer's next step for a led effort: nothing while the lead works or waits; look at its pane if it needs attention; if it exited, propose `launch X --lead`, or `launch X` to go on without one; when every leg is done, the PR steps as now.
- The tree puts legs under `lead: pane %4, waiting for its legs`.
- `finish` stops while the lead is `starting`, `working` or `attention`, as for other cooks. A lead that is `idle`, `done` or exited is closed with the other panes. Remove its pid file.
- A takeover leaves leads and their waits alone. They are told of the new orchestrator through phase 1's hooks.

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/leads.test.ts` | Starting with and without a lead; every row of the three tables; approval asked for in the lead's session and denied in bypassPermissions mode; who hears each event, including that Soyer's wait stays silent about a led effort's legs; the brief after `clear`; a takeover with a lead running; the lead's place after each launch and after organize; finish |
| `tests/organize.test.ts` | A window with a lead, and a second run |
| `tests/tree.test.ts` | Legs under their lead |

Keep the file under 100 seconds, because acceptance checks are cut off at 120. Run slow cases at the same time, and split the file's fixtures, not its assertions.

### Manual Testing

Covered by the contract's second trial. List it in the PR as outstanding.

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Events | Nobody hears | Lead exits with events unread | A leg looks stuck | Who hears is worked out when reading, so Soyer gets them |
| Events | Both hear | A lead is relaunched between two looks | One repeated line | Accepted; better than a lost one |
| Lead | Stops without a wait | It forgets | Its effort stands still | `needs-attention` to Soyer |
| Lead | Does the legs itself | It ignores its brief | Conflicts in the worktree | The brief forbids it; accepted otherwise |
| Lead | Shares the worktree with a leg | By design | Both could write | The brief says to read only |
| Wait | Two for one effort | Lead started twice | Lost events | The pid file decides, as now |
| Launch | Leg inherits `SOYER_LEAD` | Launched from the lead's shell | A leg behaves as a lead | Cleared in the new pane, and tested |

## Validation Commands

```bash
bunx tsc --noEmit
bun run lint
bun run format:check
bun run test
node /Users/tinetti/.claude/plugins/cache/nicknisi/ideation/0.26.1/scripts/verify.mjs docs/ideation/soyer-cooks/contract-data.json
```
