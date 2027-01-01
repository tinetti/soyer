# Implementation Spec: Soyer Cooks - Phase 1: Takeover and awareness

**Contract**: ./contract.md
**Estimated Effort**: L

## Technical Approach

Four pieces, in build order:

1. **Processes and registration.** A hook in every Claude session in tmux tags its pane as a cook, with the pid of its `claude`. One `ps` table, joined with tmux's pane pids, says which claude really runs in a pane.
2. **Takeover.** `/soyer:orchestrator` replaces `/soyer:promote`. It ends whichever orchestrators are in the way, then takes the role.
3. **Telling cooks.** A takeover raises a counter on the tmux server. Each cook's hooks compare it with what that cook was last told, and add a short text to its context if something changed.
4. **The tree.** `status` and the re-brief list every cook under its parent.

Everything here rests on live tests in `docs/research/live-tests.md`: SIGTERM ends a session in about a second whether it is idle, busy or at a prompt; context from `PostToolUse` arrives in the same turn; a subagent's hook input has an `agent_id`; a nested `claude -p` has a second `claude` above it. Do not rely on `CLAUDE_CODE_CHILD_SESSION`, which is set in every hook.

Everything a user or session reads says "cook" instead of "worker". Names inside the code, such as `Worker`, `hooks/worker.sh` and `bin/worker.sh`, stay.

Run `bun install` first; this worktree has no `node_modules`.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **One orchestrator per tmux session and one per project; a takeover replaces whichever is in the way** — rejected: one per tmux session only, or one that spans projects. The plan must never have two writers, and it belongs to a project.
- **The old orchestrator's session exits and its pane stays** — rejected: closing the pane, or letting it step down. The screen stays readable and the conversation can be resumed.
- **End it with SIGTERM to its claude process** — rejected: typing /exit with send-keys, or a hook returning continue: false. Keys would go to an open dialog, and the hook ends only the turn.
- **Stop a busy orchestrator at once** — rejected: waiting for its turn to end. It may be stuck.
- **A cook is any Claude session with the plugin in the orchestrator's tmux session, or one that belongs to its project** — rejected: only launched sessions, or opt-in.
- **Tell cooks through additionalContext from hooks** — rejected: cross-session messaging. It needs approvals and causes extra turns.
- **Say cook instead of worker in everything the user or a session reads; names inside the code stay** — rejected: keeping worker.
- **A cook that Soyer launched cannot become the orchestrator.** It would abandon its leg, and its pane belongs to an effort.
- **A cook launched for another project stays with that project; the takeover warns when it leaves a project without an orchestrator** — rejected: treating those cooks as the new orchestrator's.
- **A takeover turns on remain-on-exit for the old pane and ends its background wait before it stops the session** — rejected: relying on the pane and the wait to behave.
- **A cook is the outermost claude process in its pane, and hook calls with an agent_id are ignored** — rejected: going by TMUX_PANE or CLAUDE_CODE_CHILD_SESSION alone.
- **Sessions that have not registered are left alone and counted in a warning** — rejected: guessing from process names.

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/takeover.test.ts` (or the test file of the piece being built)

**Playground**: the existing fixture, a private tmux server with a stub `claude` that fires the hooks registered in `hooks/hooks.json`.

**Why this approach**: signals, panes and hook timing are the risk, and the fixture reproduces them in seconds.

**Whole suite**: `bun run test` runs the files on 4 workers and takes about 90 seconds. Use single files while building, and run the whole suite at the end.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `commands/orchestrator.md` | The command, based on `commands/promote.md` |
| `src/orchestrator.ts` | Takeover; replaces `src/promote.ts` |
| `src/processes.ts` | One `ps` table, and the claude that runs in a pane |
| `src/cooks.ts` | Who is a cook, its orchestrator and place, the text it is told, and the tree |
| `hooks/cook.sh` | Exits at once unless the cook has something to hear |
| `src/hooks/cook.ts` | Registers and tells a cook |
| `tests/takeover.test.ts` | Who is replaced, timing, panes that stay |
| `tests/takeover-wait.test.ts` | The old wait and unreported events |
| `tests/takeover-safety.test.ts` | Unknown, missing and stubborn processes |
| `tests/takeover-refusal.test.ts` | Launched cooks are refused |
| `tests/awareness.test.ts` | Registering and telling |
| `tests/tree.test.ts` | The tree in status |

### Modified Files

| File Path | Changes |
| --- | --- |
| `hooks/hooks.json` | Register `cook.sh` for `SessionStart` (every source), `UserPromptSubmit` and `PostToolUse` |
| `src/tmux.ts` | Read the pane's pid, `@soyer_cook`, `@soyer_told`, `@soyer_told_who` and `@soyer_number`; an atomic claim |
| `src/cli.ts` | `orchestrator` replaces `promote`; `status` passes the tree |
| `src/render.ts` | The tree in status and the re-brief; "cook" in every text |
| `src/wait.ts` | Check who holds the pid file again before reporting; new command name |
| `src/contract.ts` | New command name in the error |
| `src/launch.ts` | New command name; "cook" in texts and the brief |
| `src/guard.ts` | "cook" in the approval text |
| `src/finish.ts` | "cook" in the error |
| `src/state.ts` | "cook" in the warnings |
| `src/hooks/prompt-submit.ts` | Match `/soyer:orchestrator`; never title a launched cook |
| `src/hooks/session-start.ts` | Ignore nested sessions |
| `src/hooks/input.ts` | Find the hook's own cook, or null for subagents and nested sessions |
| `tests/helpers/fixture.ts` | See "Fixture" |
| `tests/promote.test.ts` | Keeps its name, because version one's contract runs it. Every case moves to the new command, except the refusal of a second orchestrator |
| `tests/contract.test.ts` | New command name, where used |
| `tests/finish.test.ts` | Same |
| `tests/fixture.test.ts` | Same |
| `tests/guard-launch.test.ts` | Same, and the new wording |
| `tests/guard-stops.test.ts` | Same |
| `tests/launch.test.ts` | Same |
| `tests/layout.test.ts` | Same |
| `tests/names.test.ts` | Same |
| `tests/overlap.test.ts` | Same |
| `tests/pane-labels.test.ts` | Same |
| `tests/rebrief.test.ts` | Same |
| `tests/status.test.ts` | Same, and the new section |
| `tests/watch.test.ts` | Same |
| `README.md` | Commands, cooks, takeover and the tree |

### Deleted Files

| File Path | Reason |
| --- | --- |
| `commands/promote.md` | Replaced by `commands/orchestrator.md` |
| `src/promote.ts` | Replaced by `src/orchestrator.ts` |

## Implementation Details

### Processes

```typescript
interface Process { pid: number; parent: number; command: string }
function processes(): Promise<Map<number, Process>>;              // ps -axww -o pid=,ppid=,command=
function claudeIn(panePid: number, table): number | null;         // the outermost claude at or below the pane's process
function claudeAbove(pid: number, panePid: number, table): number[]; // claudes from a hook up to the pane's process
```

- A process is claude if the file name of its first word is `claude`, or if the first word is an interpreter and the second word's file name is `claude`. The second form also covers the test stub, a `#!/bin/sh` script.
- Always stop at the pane's pid (`#{pane_pid}`). If a hook's ancestors never reach it, the hook does not belong to the pane. This matters in tests, which may themselves run under a real claude.
- If two claudes are siblings in one pane, such as a background job, `claudeIn` returns null. Nothing may be signalled then.

### Registration

`hooks/cook.sh <event>` exits 0 at once outside tmux. For `PostToolUse` and `UserPromptSubmit` it asks tmux once and exits without starting bun if the pane has `@soyer_cook` and its `@soyer_told` equals the server's `@soyer_news`. Otherwise it runs `src/hooks/cook.ts`, like `hooks/run.sh` does. It must never fail a hook.

`cook.ts`:

1. Return if the input has an `agent_id`, or if `claudeAbove` does not hold exactly one claude.
2. Set `@soyer_cook` to that claude's pid. Do this whether or not an orchestrator exists.
3. Work out the cook's orchestrator and place, and tell it if needed.

An orchestrator's own pane is registered and never told. No `SessionEnd` hook is needed, because a pid that `claudeIn` does not return counts as gone.

### Takeover

The orchestrators in the way are the other panes with `@soyer_role` `orchestrator` whose `@soyer_root` is this project, or that are in this tmux session. tmux lists a pane once per session it is linked to, so remove duplicates by id only after comparing sessions.

Work out the case for every one of them before changing anything:

| Old orchestrator's pane | What happens |
| --- | --- |
| This pane, same project | No takeover; brief it again |
| This pane, another project | Take the new role; warn about the other project |
| Dead, or no claude in it | Nothing to stop; its role is cleared |
| Its claude's pid equals `@soyer_cook` | Stopped as below |
| A claude whose pid differs, or no `@soyer_cook` | Refuse, change nothing, and say: send one prompt in pane X so that it registers, or close it |
| More than one claude side by side | Refuse in the same way |

Then:

1. Do everything that can fail without touching others: prerequisites, `refuseTracked`, loading or creating the contract, as `promote` does now.
2. Delete the wait's pid file of each project involved (`releaseWait`), so that the old wait stops.
3. Set `remain-on-exit on` on each old pane, then send SIGTERM to its claude. Read the process table again just before, so a reused pid is never signalled.
4. Poll for up to 8 seconds until those pids are gone. If one remains, fail and name its pane. The role stays with it, so there are never two. Never use SIGKILL.
5. In one `tmuxAll`: clear `role` and `root` on the old panes, set them on this pane, and add 1 to the server's `@soyer_news`.
6. Name the windows: this one `soyer`. Turn automatic naming back on for an old window named `soyer`, if it is a different one.
7. Work out the status and print the brief. The time limit of 10 seconds covers steps 2 to 5; checks may take longer.

The brief starts with one line per replaced orchestrator, saying which pane it was and that `claude --resume` brings the conversation back. Warn for each other project that now has live cooks and no orchestrator.

**Refusal.** A launched cook has `SOYER_EFFORT` set, or its live pane has `@soyer_effort`. Refuse before anything else, and say which pane holds the orchestrator, if there is one.

`commands/orchestrator.md` keeps the steps of `promote.md` and adds `disable-model-invocation: true`, so that no session takes over by itself.

**Feedback loop**:

- **Playground**: the four `takeover` test files
- **Experiment**: every row above; old ones in two panes; another tmux session; claude started by tmux and by a shell; a claude that ignores SIGTERM
- **Check command**: `bun test ./tests/takeover.test.ts ./tests/takeover-wait.test.ts ./tests/takeover-safety.test.ts ./tests/takeover-refusal.test.ts`

### The old wait

`wait` checks who holds the pid file at the top of each loop, then sleeps a second while it collects events. Check again after that sleep, just before printing. Otherwise a replaced wait could print and delete events that nobody reads.

### Telling cooks

| Cook | Its orchestrator |
| --- | --- |
| Launched (has `@soyer_root` and `@soyer_effort`) | The live orchestrator of that project, in any tmux session |
| Opened by hand | The live orchestrator of its tmux session |

`@soyer_told_who` holds the orchestrator's pane and project, or `none`. A cook is told when that differs from the present answer, and always at `SessionStart`, including `clear` and `compact`, because it may have forgotten.

| Situation | Text |
| --- | --- |
| Has an orchestrator | Who it is, the cook's own place, and what that means |
| Launched, and its project has none | Its project has no orchestrator now; finish the leg and stop as usual |
| Opened by hand, told of one before, now none | There is no orchestrator now |
| Opened by hand, none, never told of one | Nothing |

Keep the text under 1,000 characters. For example:

> Soyer, the orchestrator of this tmux session, is now the Claude session in pane %5 (window soyer). You are a cook: Soyer > opened by hand. Anything earlier in this conversation that made you the orchestrator, or named another one, no longer applies. Do not start, launch or finish efforts. If the user asks for work that may clash with the plan, check it with: … status

- Several hooks of one session can run together when it makes parallel tool calls. Claim the change in one tmux command that sets `@soyer_told_who` only if it differs, and speak only if the claim succeeded. Follow `changeState` in `src/tmux.ts`.
- If the answer has not changed, only bring `@soyer_told` up to date and say nothing.

**Feedback loop**:

- **Playground**: `tests/awareness.test.ts`
- **Experiment**: cook opened before and after the orchestrator; busy and idle during a takeover; two takeovers in a row; A to B to A; `clear` and `compact`; subagent; nested claude; two hooks at once
- **Check command**: `bun test ./tests/awareness.test.ts`

### The tree

```
Cooks:
- Soyer: pane %1 (this project's orchestrator)
  - feat-login
    - leg 3, build: pane %7, working
    - leg 2, plan: pane %5, idle
  - opened by hand: pane %9 in window notes, open
```

- It holds the project's launched cooks in any tmux session, plus the registered cooks opened by hand in the orchestrator's tmux session. Without an orchestrator, use the session that status runs in, and say that there is none.
- Each pane appears once. Use the states that `state.ts` already names; a cook opened by hand is `open`.
- Cooks that other projects launched in this session appear in one line each, with their project.
- Panes in this session where `claudeIn` finds a claude that is not the registered one are counted in one warning: they started before Soyer was installed or updated, and register at their next prompt.

### Fixture

- `hookIn(pane, event, input)` is the existing `fire`. Add `openCook(window?)`, which starts the claude stub without Soyer's variables, either directly or from a shell in the pane.
- The stub must be able to ignore SIGTERM, by an order that runs `trap '' TERM`, and to run a second stub inside itself for the nested case.
- Orders files are named by pane, so a nested stub needs its own.
- The fixture can open a second tmux session, and a second repo on the same server.

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/takeover.test.ts` | One orchestrator afterwards, by session and by project; old pids gone within 10 seconds; panes open when claude was started by tmux or a shell; running it again in the same pane |
| `tests/takeover-wait.test.ts` | The old wait ends without reporting; a new one starts; events written before, during and after the takeover are reported once |
| `tests/takeover-safety.test.ts` | Unregistered, mismatched and sibling claudes refuse with nothing changed; one that ignores SIGTERM keeps the role |
| `tests/takeover-refusal.test.ts` | A launched cook is refused; tags, contract, wait, window name and session title unchanged |
| `tests/awareness.test.ts` | Every row of "Telling cooks", plus the experiments there |
| `tests/tree.test.ts` | Every kind of cook once and under its parent; the warning |

Fire hooks only through `hooks/hooks.json`. Keep each file under 100 seconds, because acceptance checks are cut off at 120; run slow cases at the same time.

### Manual Testing

Covered by the contract's first trial. List it in the PR as outstanding.

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Takeover | Wrong process stopped | Reused pid | Loses unrelated work | Signal only a claude that is in that pane now and matches its tag |
| Takeover | Old one does not exit | Hung process | No new orchestrator | Fail, name the pane, keep the role there |
| Takeover | One of two old ones exits and the other does not | Two in the way | One project is left without one | Say so; the next attempt needs to stop only the other |
| Takeover | Two at the same moment | Commands typed in two panes within a second | Two roles | Read the roles again just before step 5 and fail if they changed. The gap that is left is milliseconds; accepted |
| Takeover | Nothing to resume | Old session was stopped moments after its first prompt | A few seconds of work lost | Accepted; seen in a live test |
| Registration | Stale tag | claude quit, shell remains | A cook that is not there | Compare with `claudeIn` each time |
| Telling | Said twice | Parallel tool calls | Noise | Atomic claim |
| Telling | Slow sessions | Hook on every tool call | Lag | One tmux call, and bun only when something changed |
| Telling | Resumed old orchestrator | `claude --resume` in its old pane | It believes that it is Soyer | The text says that earlier roles no longer apply |

## Validation Commands

```bash
bun install
bunx tsc --noEmit
bun run lint
bun run format:check
bun run test
test -f commands/orchestrator.md && test ! -e commands/promote.md
! grep -rn "soyer:promote" src hooks commands README.md
```
