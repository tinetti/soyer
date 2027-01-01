# Implementation Spec: Soyer - Phase 3: Noticing workers and checking legs

**Contract**: ./contract.md
**Estimated Effort**: L

## Technical Approach

This is the riskiest phase. It connects three pieces:

1. **Worker hooks** keep each pane's `@soyer_state` current as the worker works, stops or waits for the user.
2. **Settling**: when a worker's turn ends, a detached process runs the leg's check, updates the pane label and writes an event.
3. **The wait**: the orchestrator runs `soyer wait` as a background command. It exits when there is an event, which wakes the idle orchestrator.

A live test proved the wake: an idle session's next turn had finished within 3 seconds, and the wait survived `/clear` (`docs/research/live-tests.md`). After `/clear` the session didn't know what the event meant, so the phase 1 re-brief must also say whether a wait is running.

Events are notifications, not records of progress. Losing one must never make status wrong, because status always works out state afresh.

Phase 1 provides `src/checks.ts`, `src/state.ts` and the `SessionStart` hook. Phase 2 provides launching, pane tags and the border format.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **Wake the orchestrator with a background wait** — rejected: cross-session messaging, channels or tmux send-keys. Messages can be held for approval, and channels are a research preview.
- **Each leg's check runs when the worker's turn ends** — rejected: the worker reporting done, or the user confirming. Workers can forget or be wrong.
- **Finished panes stay open, clearly labelled done and safe to close** — rejected: closing them automatically. The user wants to read them and close them by hand.
- **Keep an exited worker's pane, labelled as needing attention** — rejected: letting tmux close it. Its last output is often the only clue.
- **Identify workers by tmux pane** — rejected: session ID. `/clear` changes it.
- **Store the plan, derive progress** — rejected: recording progress. It goes stale.
- **Workers keep running when the orchestrator closes** — rejected: closing them with it. Losing the orchestrator must not lose work.

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/watch.test.ts`

**Playground**: the phase 1 and 2 fixture. The stub `claude` fires the hooks registered in `hooks/hooks.json` when told to.

**Why this approach**: timing and races are the risk here, and a scripted worker reproduces them in seconds.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `hooks/worker.sh` | Exits 0 at once unless `SOYER_EFFORT` is set |
| `src/hooks/worker-state.ts` | Turns a worker's hook event into a pane state |
| `src/settle.ts` | Runs the check, sets the label, writes the event |
| `src/events.ts` | Writes and takes event files |
| `src/wait.ts` | `wait` |
| `tests/watch.test.ts` | From a worker stopping to the wait exiting |
| `tests/pane-labels.test.ts` | Every label and every change between them |

### Modified Files

| File Path | Changes |
| --- | --- |
| `hooks/hooks.json` | Register the worker events below |
| `src/cli.ts` | Add `wait` and the internal `settle` |
| `src/tmux.ts` | Set pane state; read dead panes |
| `src/layout.ts` | Final label text and colours in the border format |
| `src/render.ts` | Re-brief says whether a wait is running, and when to start one |
| `tests/helpers/fixture.ts` | Scripted worker that fires registered hooks |
| `tests/rebrief.test.ts` | Covers the wait line, with and without a running wait |
| `README.md` | Labels, waiting, and what "safe to close" means |

## Implementation Details

### Worker states

| Hook event | New state |
| --- | --- |
| `SessionStart` | `working` for `startup`; unchanged for `clear` and `resume` |
| `UserPromptSubmit` | `working` |
| `PostToolUse` | `working`, only if the state is `attention` |
| `PermissionRequest`; `Notification` for `permission_prompt` and `elicitation_dialog` | `attention`, plus an event saying it is waiting for an answer |
| `Stop`, `StopFailure` | Start settling |
| `SessionEnd` | No change; the pane becoming dead is the signal |

Hooks find their pane from `TMUX_PANE` and must confirm that its tags match `SOYER_EFFORT` and `SOYER_LEG`. They must return quickly: `Stop` starts `settle` as a detached process and exits.

Check in a live session that an open `AskUserQuestion` dialog triggers one of the `attention` events. If it doesn't, also register `PreToolUse` for `AskUserQuestion`.

### Settling

1. Note the pane's `@soyer_turn` counter, which `UserPromptSubmit` increases.
2. Run the check with a 10-minute limit. If it is still running after 20 seconds, write one `still-checking` event, so the orchestrator hears something within 30 seconds.
3. If the counter changed meanwhile, the worker has started again: discard the result.
4. Pass: state `done`, event `done`. Fail or timeout: state `attention`, event `needs-attention` with the last lines of output.

### Labels

| State | Border label |
| --- | --- |
| `starting` | `leg 3 build · starting` |
| `working` | `leg 3 build · working` |
| `attention` | `! leg 3 build · needs attention` |
| `done` | `✓ leg 3 build · done, safe to close` |
| pane dead | `✗ leg 3 build · exited` |

"Safe to close" is a promise: show it only in state `done`, which needs both a passing check and an idle worker. Typing a new prompt into that worker removes it at once. Colour supports the words and never replaces them. Work out "exited" from `#{pane_dead}` in the format itself, so it is right even with no Soyer process running. A dead pane whose leg was `done` keeps the done label.

**Feedback loop**:

- **Playground**: `tests/pane-labels.test.ts`, reading the rendered border format with `display-message -p`
- **Experiment**: every row above; done then a new prompt; done then exit; a check that passes after the worker has started again
- **Check command**: `bun test ./tests/pane-labels.test.ts`

### Events and the wait

```typescript
type WorkerEvent = {
  kind: "done" | "needs-attention" | "waiting" | "still-checking" | "exited" | "never-started";
  effort: string; leg: string; pane: string; detail?: string;
};
```

Each event is one file in `.soyer/events/`, written to a temporary name and renamed. Files are used instead of one shared log so that writers never clash, and events that arrive with no wait running are kept.

`wait`:

1. If another live `wait` holds `.soyer/wait.pid`, print "already waiting" and exit 0. Replace a stale pid file.
2. Loop once a second. If there are event files, wait one more second to collect any others, print them all, delete them and exit 0.
3. On each loop, look for panes that have died without being `done` (`exited`), and panes in `starting` for more than 20 seconds (`never-started`, suggesting the trust prompt or a missing plugin). Report each only once, using a pane tag.
4. Exit 0 with a message if the orchestrator's pane is gone, so that no process is left behind.

Print what happened and the next command, for example `feat-login/3-build is done. Next: propose leg 4 (review).`

The re-brief and role text say: start `wait` with the Bash tool's `run_in_background` after every launch and after every wake; when it exits, tell the user what happened and propose the next step. The re-brief includes "a wait is already running" or "start a wait now", based on the pid file.

**Feedback loop**:

- **Playground**: `tests/watch.test.ts` with scripted workers
- **Experiment**: pass; fail; a check taking 25 seconds; two workers stopping together; an event before any wait; a second wait; a killed worker; a worker that never fires `SessionStart`; a permission prompt. Assert each arrives within 30 seconds
- **Check command**: `bun test ./tests/watch.test.ts`

Keep the file under 100 seconds, because acceptance checks are cut off at 120. Run the slow cases at the same time.

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/watch.test.ts` | Every event kind, timing, and one wait at a time |
| `tests/pane-labels.test.ts` | Every label and change |
| `tests/rebrief.test.ts` | Says whether a wait is running |

All tests fire hooks through `hooks/hooks.json`, and assert that every event in the table is registered.

### Manual Testing

- [ ] With real workers: finish one leg, leave one at a permission prompt, and quit a third. Confirm the orchestrator reports all three
- [ ] `/clear` the orchestrator with a wait running, then finish a leg. Confirm it reports the leg and proposes the next step
- [ ] Quit and resume the orchestrator. Confirm it starts a new wait

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Wait | Orchestrator doesn't restart it | Claude forgets | No wake | Events are kept; the next status, re-brief or wait shows them |
| Wait | Lost on restart | Claude Code quits | No wake | The re-brief on resume says to start one |
| Settle | Old result | User types while the check runs | Wrong "safe to close" | Turn counter |
| Settle | Worker has background work | Turn ends while its own background task runs | Reported as needing attention too early | Accepted; the event says "stopped, check not passing", and its next turn sets `working` |
| Hooks | Nested `claude -p` in a worker | Worker runs another Claude | It inherits the pane, so its stop triggers a check | Accepted for this version; the next worker event corrects the state |
| Hooks | Slow worker | Hook on every tool call | Lag | The shell filter exits first in other sessions; `PostToolUse` only reads one tag unless the state is `attention` |
| Events | Files pile up | No orchestrator for days | A long first report | Print one line per event |

## Validation Commands

```bash
bunx tsc --noEmit
bun run lint
bun run format:check
bun test
node /Users/tinetti/.claude/plugins/cache/nicknisi/ideation/0.26.1/scripts/verify.mjs docs/ideation/soyer/contract-data.json
```
