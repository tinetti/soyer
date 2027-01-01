# Implementation Spec: Soyer Board - Phase 1: States and count

**Contract**: ./contract.md
**Estimated Effort**: L

## Technical Approach

Every cook's pane gets enough tags to say why it needs the user and since when. One pure function, `cookStatus()` in `src/board.ts`, turns a pane into a status. The count here and the popup in phase 2 both use it, and nothing else may decide what needs the user.

The count is printed by one small process, `soyer count`, that tmux itself starts from the session's `status-right` with `#( )`. It looks at the panes every second and prints a line when something changed. tmux shows the last line of a command that is still running, and ends it when the client detaches, so there is no daemon to manage. It also notices which pane the user is looking at.

Soyer sets this up in `takeOver()`. The base is `main` with soyer-cooks and PR #4 merged, as it has been since `1d54e08`. If `src/lead.ts` is missing, or `tests/wording.test.ts` is, the base is wrong. The files and functions named here were checked against `main` at `f24f283`.

`tests/wording.test.ts` fails if the README, a command, a hook description or a message in `src` says "orchestrator". Everything that people or sessions read says Soyer instead. Names inside the code, such as `src/orchestrator.ts`, the role tag and the CLI subcommand, keep the word, and so do these specs when they mean the code.

Tested in tmux 3.6b on 2026-12-31: a long-running `#( )` command updated the status line in under a second with `status-interval` at 15, and was ended on detach; `list-clients` gives each client's pane and a `focused` flag; `#{pane_dead_time}` is set for a dead pane. Tested with Claude Code 2.1.358: approving a prompt fires no hook until the tool ends, and denying one or pressing Escape on a running command fires none at all, nor an idle notification within 72 seconds.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **tmux is the board: a status-line count and a popup** — rejected: a pane inside Claude Code, or Soyer as its own program. It is visible from every window of the session, outlives each Claude session and leaves approvals alone.
- **The count goes in the status line** — rejected: naming the window `Soyer !2`. Takeover and organize look for a window named exactly `Soyer` (`WINDOW` in `src/tmux.ts`) and rename it back.
- **The count covers one Soyer, in its own tmux session** — rejected: one total in every tmux session, or a marker for the others. The user's choice.
- **Count launched and hand-opened sessions** — rejected: only launched ones. Either can get stuck.
- **Anything that needs the user counts until they visit its pane** — rejected: counting prompts until Claude Code reports an answer. It reports none when a prompt is denied. Visiting without answering therefore lowers the count, and the popup still lists it as seen.
- **The count works out exits and failed starts from tmux itself** — rejected: relying on the background wait, which is often not running.
- **Soyer sets up the status line and key at takeover** — rejected: lines the user pastes into their tmux config. The config file is never touched.
- **Build on main, once soyer-cooks and PR #4 are merged there** — rejected: merging both branches into this one, which a squash merge would turn into conflicts.
- **One Soyer per plan; the work plan will live in the main work repo** — rejected: a plan in a folder above the repos. Multi-repo plans come later, so group by the plan's root and never assume that an effort's repo is that root in new names or texts.

Out of scope: a count across several Soyers, sounds and notifications, and noticing at once that a prompt was approved or a command interrupted.

## State Table

The user approved this table on 2026-12-31, so ask before changing what counts. On 2027-01-01 the user decided that every new permission prompt counts again, also right after one that was visited and denied, in sessions opened by hand as in launched cooks. `cookStatus()` implements it row by row, and `tests/board-states.test.ts` has one case per row.

- **Needs** counts as "need you" until seen. Once seen it counts as nothing, keeps its reason and is marked `seen`.
- **Running** counts as "running". **Quiet** counts as nothing.
- A need is _seen_ when `@soyer_seen` equals its `<reason>:<since>`. A new need has a new time, so it is unseen again.
- "Fresh" means within `SETTLE_LIMIT_S` (11 minutes) of `@soyer_settling`; "overdue" means later.

### Cooks that Soyer launched, pane alive

| `@soyer_state` | Condition | Leg cook | Lead | Since |
| --- | --- | --- | --- | --- |
| `starting`, empty or unknown | up to 20 s after `started_at` | Running: starting | Running: starting | |
| `starting`, empty or unknown | later than 20 s | Needs: never started | Needs: never started | `started_at` + 20 |
| `working` | not settling | Running: working | Running: working | |
| `working` | settling, fresh | Running: checking | Running: checking | |
| `working` | settling, overdue | Needs: its check result never came | the same | `settling` + 660 |
| `attention` | any | Needs: the reason in `@soyer_need` | the same | `@soyer_since` |
| `idle` | any | Quiet: idle (no code sets this) | Quiet: waiting for its legs | |
| `done` | any | Quiet: done | Quiet: every leg done | |

### Cooks that Soyer launched, pane dead

| `@soyer_state` | Condition | Leg cook or lead | Since |
| --- | --- | --- | --- |
| `done` | any | Quiet: done, exited | |
| `working` | settling, fresh | Running: checking | |
| anything else | any, including overdue | Needs: exited | `pane_dead_time` |

### Sessions opened by hand

Only if the claude in `@soyer_cook` is still alive and the pane is in a tmux session of this board. Otherwise they are not listed.

| `@soyer_state` | Status | Since |
| --- | --- | --- |
| empty (new, resumed or cleared) | Quiet: open | |
| `working` | Running: working | |
| `attention` | Needs: the reason in `@soyer_need` | `@soyer_since` |
| `stopped` | Needs: stopped | `@soyer_since` |

### Never counted or listed

| What | Why |
| --- | --- |
| The session that is Soyer: a pane with the role whose `@soyer_cook` is the pid in `@soyer_orchestrator`, or where that is empty because `ps` could not tell | The user talks to it, and it speaks for the plan. Another claude that later runs in that pane is a hand-opened cook |
| Cooks that another project's Soyer launched, in the same tmux session | They belong to that Soyer's count |
| A pane that was closed | The user or Soyer closed it on purpose |
| Claude sessions that have not registered | Unknown until their next prompt; `/soyer:status` already warns about them |
| Subagents and claude processes nested in a cook | They share the cook's pane |

### Reasons

`@soyer_need` holds a code, because `listPanes()` splits on tabs and newlines.

| Code | Text | Set by |
| --- | --- | --- |
| `question` | asked a question | `PreToolUse` or `PermissionRequest` for `AskUserQuestion` |
| `permission` | wants permission | other `PermissionRequest`, `Notification: permission_prompt` |
| `dialog` | shows a dialog | `Notification: elicitation_dialog` |
| `check-failed` | check failed | `settle` |
| `check-slow` | check did not finish | `settle` |
| `check-broken` | check could not run | `settle` |
| `no-wait` | stopped, and nothing will wake it | `settleLead` |
| `lost` | its effort's state is unknown | `settleLead` |
| `overdue`, `never-started`, `exited`, `stopped` | as in the tables | worked out, except `overdue` when a wait has already changed the state |

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/board-states.test.ts`

**Playground**: the fixture's private tmux server, plus a real client attached by the new helper.

**Why this approach**: the table is pure logic and runs in well under a second; only the drawn status line needs a client.

**Whole suite**: `bun run test` takes about 90 seconds. Use single files while building, and run the whole suite at the end.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/board.ts` | `cookStatus()`, the cooks of a board, its counts, and marking what is in view |
| `src/count.ts` | The process behind the status line |
| `src/board-setup.ts` | Adds the count to a tmux session and takes it away again |
| `src/hooks/hand-state.ts` | The state of a session opened by hand |
| `hooks/hand.sh` | Starts it only when there is something to change |
| `tests/board-states.test.ts` | The state table |
| `tests/board-hand-opened.test.ts` | Hook events of hand-opened sessions, and visits |
| `tests/board-count.test.ts` | The drawn count |
| `tests/board-setup.test.ts` | Setup, repeats, takeover and removal |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/tmux.ts` | Fields `sessionId`, `need`, `since`, `seen`, `deadAt`; `changeState()` sets or clears `need` and `since`; `registerCook()` also clears `state`, `need` and `since`, but only in a pane without `@soyer_effort`, because a launched cook has its state before it registers; `listClients()` |
| `src/checks.ts` | Export `SETTLE_LIMIT_S`, and `START_LIMIT_S` moved from `wait.ts` |
| `src/settle.ts`, `src/lead.ts` | Pass the reason code to `endTurn()` |
| `src/wait.ts` | `reportOverdue()` passes `overdue` and the original time |
| `src/hooks/worker-state.ts` | Pass the reason code |
| `src/orchestrator.ts` | Set up the board at the end of every `takeOver()`, also when `claim()` was not needed, and remove this project's board from any other tmux session |
| `src/hooks/session-start.ts` | Refresh the setup once `orchestratedRoot()` has returned a root, because a plugin update moves the folder |
| `src/cli.ts` | The internal command `count` |
| `hooks/hooks.json` | `hand.sh` on SessionStart, UserPromptSubmit, PreToolUse (AskUserQuestion), PostToolUse, PostToolUseFailure, PermissionRequest, Notification, Stop and StopFailure |
| `tests/helpers/fixture.ts` | `attachClient()` |
| `README.md` | The count, what it covers, and that a visit clears it |

The prefix S key is added in phase 2, with the popup that it opens.

### Deleted Files

None.

## Implementation Details

### Attached client helper

**Overview**: a second private tmux server whose only pane runs `tmux attach` to the fixture's server. Build it first.

```typescript
interface Client {
  name: string; // as in #{client_name}
  screen(): string; // capture-pane of the outer pane
  statusLine(): string;
  keys(...keys: string[]): void;
  close(): void;
}
attachClient(options?: { session?: string; width?: number; height?: number }): Client;
```

**Implementation steps**:

1. Start the outer server with its own `-L` name inside the fixture's `TMUX_TMPDIR`, and unset `TMUX` and `TMUX_PANE` for the attach.
2. Wait until `list-clients` on the inner server shows the client.
3. Close every client and the outer server in `close()`, before the inner server.

**Feedback loop**:

- **Playground**: `tests/fixture.test.ts`
- **Experiment**: attach two clients of 100x30 and 80x24; type into one and see only that one change; close the fixture and check that no process is left
- **Check command**: `bun test ./tests/fixture.test.ts`

### Reasons and times

**Pattern to follow**: `changeState()` in `src/tmux.ts`

```typescript
interface StateChange {
  when?: string;
  sameTurn?: boolean;
  settling?: string;
  /** Why it needs the user now. Without one, an earlier reason is cleared. */
  need?: { code: string; since: number };
}
```

**Key decisions**:

- `need` and `since` change in the same tmux step as the state, so no reader sees one without the other.
- `worker-state.ts` keeps its `when` guards. An event that repeats a prompt must not move `since`.
- `seen` is never cleared. It stops matching when a new need has another time.

**Implementation steps**:

1. Add the fields after `follows`, at the end of `FIELDS` and of the parser, in the same order.
2. Extend `changeState()` and pass codes from `worker-state.ts`, `settle.ts`, `lead.ts` and `wait.ts`. `check()` in `settle.ts` returns the code along with its text.

**Feedback loop**:

- **Playground**: `tests/board-states.test.ts`
- **Experiment**: fire PermissionRequest and then its Notification, and see `since` stay; fire a second question and see it move; finish a turn and see both empty
- **Check command**: `bun test ./tests/board-states.test.ts`

### Cook status

```typescript
export type Need = { code: string; text: string; since: number; seen: boolean };
export interface CookStatus {
  kind: "needs" | "running" | "quiet";
  text: string;
  need?: Need;
}
/** The only place that decides whether a cook needs the user. */
export function cookStatus(pane: Pane, now: number): CookStatus;

export interface BoardCook { pane: Pane; kind: "leg" | "lead" | "hand"; status: CookStatus }
export function boardCooks(root: string, sessionId: string, panes: Pane[], now: number): BoardCook[];
export function counts(cooks: BoardCook[]): { needs: number; running: number };
```

**Key decisions**:

- Reuse `isLaunched`, `isLead`, `unique`, `isSettling` and `isOverdue`. Launched cooks belong by `root`, in any tmux session; hand-opened ones by tmux session. A resumed session may follow a project in another tmux session (`@soyer_follows`); that changes what it is told, not which count it is in.
- A hand-opened cook is alive if `kill -0` on `@soyer_cook` succeeds. `ps` every second would be wasteful, and takeover still uses the strict check.
- Hand-opened panes reuse `@soyer_state`. `paneState()` is called only for launched cooks, and the pane label in `layout.ts` shows a state only for a lead or a leg; keep both so.
- `/soyer:status` keeps its own words and is not changed in this phase.

**Feedback loop**:

- **Playground**: a table test that builds `Pane` objects
- **Experiment**: every row of the state table, each need both seen and unseen, and one second either side of the 20-second and 660-second limits
- **Check command**: `bun test ./tests/board-states.test.ts`

### States of hand-opened sessions

**Pattern to follow**: `hooks/worker.sh`, `src/hooks/cook.ts` and `ownCook()` in `src/hooks/input.ts`

| Event | New state |
| --- | --- |
| SessionStart: startup, resume, clear | empty |
| SessionStart: compact | unchanged |
| UserPromptSubmit | `working` |
| PreToolUse: AskUserQuestion | `attention`, `question` |
| PermissionRequest, `Notification: elicitation_dialog` | `attention`, with its code and a new time, because nothing fires when the prompt before it was denied |
| `Notification: permission_prompt`, PermissionRequest for AskUserQuestion | The same, unless it is already `attention`: they repeat a prompt that another event has reported |
| PostToolUse, PostToolUseFailure | `working`, if it is not already |
| Stop, StopFailure | `stopped` |

**Key decisions**:

- `hand.sh` exits at once if `SOYER_EFFORT` is set or outside tmux. For PostToolUse it first asks tmux whether the state is already `working`, so bun starts only when something changes.
- `ownCook()` already leaves out subagents and nested claude processes. Also leave out a launched pane and the session that is Soyer, as the state table defines it. Share that test with `boardCooks()`.
- The hook registers the claude itself if `cook.sh` has not done so yet, because hooks of one event run at the same time.
- It prints nothing and always exits 0.

**Feedback loop**:

- **Playground**: `fx.openCook()` and `fx.fire()`, which run the hooks that `hooks.json` registers
- **Experiment**: each row above; the same events with `agent_id`; a claude nested in the pane; a claude replaced by another in the same pane
- **Check command**: `bun test ./tests/board-hand-opened.test.ts`

### Count process and visits

**Overview**: `count <session-id>` prints one line whenever the counts change.

```typescript
/** Marks the needs of panes that a focused client shows. Returns the panes as they are now. */
export async function markSeen(cooks: BoardCook[], clients: TmuxClient[]): Promise<void>;
```

**Key decisions**:

- Each second: read the session's `@soyer_board_root`, the panes and the clients; mark what is in view; then count. Marking comes first, so a cook that stops while the user looks at it never raises the count.
- In view means that it is the active pane of a client that is attached, has the `focused` flag and is not in control mode. With `focus-events` off the flag stays set, which is good enough.
- The line is `2 need you · 1 running`. The first number is bold yellow when it is above 0. Both are always shown, so a quiet line can be told from a missing one.
- It exits with 0 when the session is gone, has another or no `@soyer_board_root`, or when tmux has gone (`process.ppid === 1` or a failed write). If tmux does not answer in time, it keeps the last line and tries again.
- Each attached client has its own process. They write the same marks, so they do not disturb each other.

**Feedback loop**:

- **Playground**: `tests/board-count.test.ts` with an attached client and no wait running
- **Experiment**: each change in contract criterion 1, asserting both numbers on the drawn line within 5 seconds; start the "never started" case with `started_at` 18 seconds ago
- **Check command**: `bun test ./tests/board-count.test.ts`

### Setup

```typescript
export async function setUpBoard(orchestratorPane: string, root: string): Promise<string[]>; // warnings
export async function removeBoard(sessionId: string): Promise<void>;
```

Session options:

| Option | Value |
| --- | --- |
| `@soyer_board_root` | The plan's root |
| `@soyer_board_command` | The full path to bun (`process.execPath`) and the rest of `COMMAND` |
| `@soyer_board_right`, `@soyer_board_length` | The session's own earlier `status-right` and `status-right-length`, set only if it had its own |
| `status-right` | The earlier or global value, followed by the segment |
| `status-right-length` | The value in force before, plus 40 |

The segment is always this text, so Soyer can recognize it:

```
 #(#{@soyer_board_command} count '#{session_id}' || echo 'Soyer: count stopped')
```

**Key decisions**:

- Set every option with one `tmuxAll()` call.
- On a repeat, start again from the saved or the current global value. That adds nothing twice and picks up changes to the user's config.
- If `status` is off, change nothing and return a warning that the count cannot be seen.
- A problem here is a warning in the brief. It never makes a takeover fail.
- Removal restores or unsets both status options and unsets the rest. A takeover removes the board from every other tmux session whose `@soyer_board_root` is this project. Find them with `list-sessions`, not through the rivals: `endRole()` can take the role from a pane without a takeover, and its board would be left behind. The session being set up may hold another project's board, which is replaced in place, keeping the saved earlier `status-right`.
- When Soyer only exits, or `endRole()` ends its role, the board stays: the cooks go on, and that is when a count is needed most.

**Implementation steps**:

1. Try the segment by hand first, with a plugin path that holds a space, a `%` and a `#`. tmux expands `#{...}` inside `#( )`; that it does so for the value of an option was not tested.
2. Write the setup and removal, then call them from `takeOver()` and `session-start.ts`.

**Feedback loop**:

- **Playground**: `tests/board-setup.test.ts` with an attached client
- **Experiment**: no own `status-right`; an own one; one that fills `status-right-length`; setup twice; takeover within the session and from another one; takeover from another session after `endRole()`; another project taking over the same session; `/soyer:soyer` run twice in one session; two Soyers on one server; `status off`
- **Check command**: `bun test ./tests/board-setup.test.ts`

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/board-states.test.ts` | Every row of the state table, seen and unseen; codes and times from the real hooks |
| `tests/board-hand-opened.test.ts` | Every event; visits; in view while stopping; subagents and nested sessions |
| `tests/board-count.test.ts` | Each change in criterion 1, drawn in a real client, with no wait running |
| `tests/board-setup.test.ts` | Status line only: the key's cases are added in phase 2 |

Write each test first and see it fail. Keep each file under 100 seconds, because acceptance stops a command at 120. Since 2027-01-01 the two full-suite checks may take 300.

### Manual Testing

- [ ] In the user's own tmux, run `/soyer:soyer` and see the count after the existing status line
- [ ] Deny a permission prompt in a cook, leave its window, and see the count go down

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| tmux does not answer in time | The count keeps its last line and tries again in a second |
| bun has moved or the plugin folder is gone | The status line shows `Soyer: count stopped`; the next session start of the orchestrator repairs it |
| A pane closes between reading and marking | Ignore that pane and mark the rest |
| The setup fails | A warning in the brief; the takeover stands |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Visits | Looked at but not answered | The user visits a question and leaves | It no longer counts | Accepted by the user; the popup lists it as seen |
| Visits | Visit not noticed | Shorter than a second, or while no client has shown Soyer's session | It keeps counting until the next visit | Accept |
| Visits | Pane in view, user away | The terminal has focus but nobody is there | A stop counts as seen | Accept |
| Running count | Too high | Escape on a running command | Counts as running until the next prompt | Accepted in the contract |
| Running count | Too low | A prompt is approved for a long command | Not running until the tool ends | Accepted in the contract |
| Hand-opened states | Pid used again | The claude exits and another program gets its pid | Listed until the pane closes | Accept; takeover and status use the strict check |
| Status line | No room | A narrow terminal | tmux shortens the window list first | Accept |

## Validation Commands

```bash
bun run typecheck
bun run lint
bun run format:check
bun test ./tests/board-states.test.ts
bun test ./tests/board-hand-opened.test.ts
bun test ./tests/board-count.test.ts
bun test ./tests/board-setup.test.ts
bun test ./tests/wording.test.ts
bun run test
```

## Rollout Considerations

The count appears at the next `/soyer:soyer`, or when the orchestrator's session next starts. Until 1.x there is no upgrade path between versions: do not recognize or convert tags, options or state of an earlier build.
