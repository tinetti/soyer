# Soyer Cooks Contract

**Created**: 2026-12-31
**Readiness**: All 5 gates ready
**Status**: Approved
**Approval**: Express — single consolidated confirmation, no per-artifact review
**Supersedes**: contract-2026-12-31.html

## Problem Statement

A developer running several Claude Code sessions in one tmux session loses time finding the right pane and rearranging windows by hand. Soyer arranges only the workers it launched itself.

Soyer's first version also leaves gaps that will matter once it is used on real work. Promoting a second orchestrator is refused until the user finds and closes the first. Sessions opened by hand do not know that an orchestrator exists. And one orchestrator has to follow every leg of every effort itself.

## Goals

1. One /soyer:soyer makes this pane the only orchestrator of its tmux session and its project, within 10 seconds of the user's approval if that ends a running one; the old orchestrator's Claude session exits and its pane stays.
2. After a takeover, every cook is told who the orchestrator is and where it sits in the hierarchy: at its next prompt, or after its next tool call if it is busy, and once per change.
3. One /soyer:organize puts every cook of the tmux session in its place, without restarting a Claude session or moving the user's focus to another pane.
4. A lead cook can run an effort from its first leg to its last: it launches the legs of the agreed plan without asking and says so in its own pane, and Soyer hears only from the lead.
5. /soyer:status shows the cooks as a tree, including those opened by hand.

## Success Criteria

- [ ] Taking over leaves exactly one orchestrator for the tmux session and for the project, including when the old ones are two different panes or in another tmux session; within 10 seconds each old Claude process has exited and its pane is still open, whether a shell or tmux itself started claude — check: `bun test ./tests/takeover.test.ts` → exits 0
- [ ] A takeover that would end a running Soyer changes nothing until the user approves it in Claude Code's approval box, which names that Soyer's project, pane and window; the approval holds only for the Soyers it named, and where Claude Code cannot ask, it is denied — check: `bun test ./tests/takeover-approval.test.ts` → exits 0
- [ ] A takeover ends the old orchestrator's background wait, so the new one can start its own and gets every event not yet reported — check: `bun test ./tests/takeover-wait.test.ts` → exits 0
- [ ] A takeover signals only a process confirmed to be the old orchestrator's claude; if it does not exit, the command fails and says so, and there are never two orchestrators — check: `bun test ./tests/takeover-safety.test.ts` → exits 0
- [ ] A cook that Soyer launched is refused when it runs /soyer:soyer, and nothing changes — check: `bun test ./tests/takeover-refusal.test.ts` → exits 0
- [ ] The registered hooks tell a cook the orchestrator's pane and its own place at session start, at its next prompt and after its next tool call, once per change and again after /clear or compaction; one opened by hand hears it with its first prompt, unless that prompt is /soyer:soyer; subagents and claude processes nested in a cook's pane are not registered or told — check: `bun test ./tests/awareness.test.ts` → exits 0
- [ ] organize gives Soyer its own window and each effort a window with the active leg large on the left and finished legs on the right, and gathers hand-opened cooks in one window; every process keeps its pid, the focused pane stays focused, panes not running Claude stay in their window, and a second run changes nothing — check: `bun test ./tests/organize.test.ts` → exits 0
- [ ] An effort can be started with or without a lead; a lead can launch legs of its own effort only, and neither its launches nor Soyer's ask for approval; the lead's wait reports its legs, and Soyer's wait reports the lead but none of that effort's legs; organize places the lead above the finished legs — check: `bun test ./tests/leads.test.ts` → exits 0
- [ ] Status lists every cook once, under its parent, with its pane and state, including hand-opened cooks — check: `bun test ./tests/tree.test.ts` → exits 0
- [ ] /soyer:soyer has replaced /soyer:promote — check: `test -f commands/soyer.md && test ! -e commands/promote.md` → exits 0
- [ ] Types, lint and formatting pass — check: `bun run typecheck && bun run lint && bun run format:check` → exits 0
- [ ] The whole test suite passes, first half, with every existing promote test carried over except the refusal of a second orchestrator, which the takeover tests replace — check: `bun test --parallel=4 --shard=1/2` → exits 0
- [ ] The whole test suite passes, second half — check: `bun test --parallel=4 --shard=2/2` → exits 0
- [ ] With real Claude sessions: a takeover ends a busy orchestrator within 10 seconds, its pane stays and claude --resume shows its earlier turns; a working cook and an idle one each name the new orchestrator when asked; organize tidies a messy session — judgment call: The user runs it in a real tmux session and confirms each result
- [ ] With real Claude sessions: a lead takes a two-leg effort to its end, both legs are launched without a prompt, and Soyer is woken only by the lead — judgment call: The user runs it on a real effort and confirms each result

## Scope Boundaries

### In Scope

- /soyer:soyer, replacing /soyer:promote, which takes over from any existing orchestrator — The main request; two commands for one job would confuse
- Every Claude session with the plugin that runs in tmux registers when it starts, or at its next prompt, whether or not an orchestrator exists yet — The user wants every other agent to be aware, not only launched ones, and sessions are often opened before the orchestrator
- Cooks are told about the orchestrator through hooks, at their next prompt or after their next tool call — Keeps a cook from following an orchestrator that has been replaced
- /soyer:organize, with one window per effort — Panes being a mess is the one cost the user has already had
- /soyer:status shows the cooks as a tree — The hierarchy has to be visible to be useful
- Lead cooks, chosen per effort, that launch and watch their effort's legs — The purpose the user gave for sub cooks; separate because it changes who launches, watches and approves, and no real effort has shown the need yet

### Out of Scope

- Messages between cooks and the orchestrator — Not needed for awareness, and Claude Code can hold such messages for approval
- Waking idle cooks only to announce a new orchestrator — An idle cook does nothing until its next prompt, and is told then
- Auto mode — The user still agrees to the plan, to changes to it and to relaunches, although launches no longer ask
- Hierarchy deeper than Soyer, lead and leg — No need for it has come up
- Moving effort windows between tmux sessions after a takeover — They keep working where they are
- One orchestrator directing several projects — The plan belongs to a project, and splitting or moving it is a much larger change

### Future Considerations

- Messages between cooks and the orchestrator
- Sub cooks of leg cooks
- Auto mode for a lead's legs, beyond launching them without asking

## Decisions Considered and Rejected

- **One orchestrator per tmux session and one per project; a takeover replaces whichever is in the way** — rejected: One per tmux session only, or one that spans projects. The plan must never have two writers, and it belongs to a project
- **The old orchestrator's Claude session exits and its pane stays** — rejected: Closing the pane, or letting it step down and keep running. What was on screen stays readable. A live test resumed a busy session with its earlier turns; only one stopped moments after its first prompt had nothing saved
- **End the old orchestrator with SIGTERM to its claude process** — rejected: Typing /exit with tmux send-keys, or a hook that returns continue: false. A live test ended idle, busy and prompting sessions in about a second; typed keys would go to an open dialog, and the hook ends only the turn
- **Ask before ending a running Soyer, in the same approval box as finish** — rejected: Ending it as soon as /soyer:soyer is typed, as first built. Added on 2027-01-01: the user lost a running Soyer without being asked. Nothing is asked when no Soyer runs
- **Stop a busy orchestrator at once, once the user has approved** — rejected: Waiting for its turn to end. It may be stuck, which is a reason to replace it
- **A cook is any Claude session with the plugin in the orchestrator's tmux session, or one that belongs to its project** — rejected: Only launched sessions, or launched ones plus opt-in. The user asked for every other agent to be aware
- **Tell cooks through additionalContext from hooks** — rejected: Cross-session messaging. A live test reached a working session within its turn, with no approvals and no extra turns
- **Say cook instead of worker in everything the user or a session reads; names inside the code stay** — rejected: Keeping worker, as version one decided. The user chose the term; effort, leg and approval stay as they are
- **A sub cook is a leg cook under a lead that runs the effort** — rejected: Splitting a leg into parts, or a hierarchy for display only. Keeps Soyer's own context small when many efforts run
- **The user chooses per effort whether it gets a lead** — rejected: A lead for every effort. A one-leg fix does not need two Claude sessions
- **Launches by a lead are approved in the lead's pane** — rejected: One approval per effort, or only Soyer launching. Nothing launches without the user's yes, and Soyer stays out of each leg. Replaced on 2027-01-01 by the next decision
- **Starting an effort and launching its legs do not ask, whether Soyer or a lead does it** — rejected: Approving each launch, as first built. Added on 2027-01-01: starting a cook deletes nothing, so the prompt cost more than it protected. The user still agrees to the plan, to changes to it, and to relaunching a cook that exited
- **One window per effort, one for Soyer and one for hand-opened cooks** — rejected: Soyer beside the leads, or one window per cook. Closest to the layout version one already uses
- **organize moves a hand-opened cook out of a window it shares with an editor or server, which stays behind** — rejected: Leaving such windows alone. The user wants every cook in its place
- **A cook that Soyer launched cannot become the orchestrator** — It would abandon its leg, and its pane belongs to an effort
- **A cook launched for another project stays with that project; the takeover warns when it leaves a project without an orchestrator, and organize leaves that project's windows alone** — rejected: Treating those cooks as the new orchestrator's (critic finding). Their plan, checks and events belong to the other project
- **A takeover turns on remain-on-exit for the old pane and ends its background wait before it stops the session** — rejected: Relying on the pane and the wait to behave (critic finding). tmux closes a pane whose own command was claude, and a leftover wait would take events and block a new one
- **A cook is the outermost claude process in its pane, and hook calls with an agent_id are ignored** — rejected: Going by TMUX_PANE or CLAUDE_CODE_CHILD_SESSION alone. A live test showed that subagents and nested sessions share the pane, and that every hook has the variable set
- **Sessions that have not registered are left alone and counted in a warning by organize and status** — rejected: Guessing from process names. They started before the plugin was updated, and register at their next prompt
- **Use the existing wait for leads, limited to one effort** — rejected: A second wait written for leads (critic finding). Only its pid file, its owner and its choice of events are fixed to the project
- **Try takeover, awareness and organize with real sessions separately from leads** — rejected: One trial after leads (critic finding). The riskiest phase should not hold back acceptance of the rest
- **Check types, lint and formatting, and each half of the test suite, as separate criteria** — rejected: One bun run check. The suite took 161 seconds before this work, and acceptance cuts each command off at 120

## Execution Plan

_Added during Phase 5 handoff. Pick up this contract cold and know exactly how to execute._

### Dependency Graph

```
Takeover and awareness
  └── Organize  (blocked by Takeover and awareness)
        ├── Trial of takeover and organize  (blocked by Organize)
        └── Lead cooks  (blocked by Organize)
              └── Trial of leads  (blocked by Lead cooks)
```

### Execution Steps

**Run the project** (recommended) — autopilot reads this contract, plans dependency waves, runs independent phases in parallel, and gates on failure:

```bash
/ideation:autopilot docs/ideation/soyer-cooks/contract.md
```

**Or run it unattended** — a `/goal` is a durability wrapper around the same autopilot run: Claude re-checks the condition before it is allowed to stop, so failures get repaired and re-run. Generated by `contract-gen --print-goal`; this is the only copy of that string:

```
/goal Drive the Soyer Cooks contract (soyer-cooks) to completion with /ideation:autopilot.

1. Run `/ideation:autopilot docs/ideation/soyer-cooks/contract.md`. All commits belong on branch ideation/soyer-cooks — switch to it before any run.
2. It dispatches a BACKGROUND workflow. Wait for the completion notification — never start a second autopilot run while one is in flight.
3. Then run the ideation plugin's `scripts/verify.mjs` against `docs/ideation/soyer-cooks/contract-data.json` and leave its VERIFY line in the conversation. Resolve the plugin's install directory first — `${CLAUDE_PLUGIN_ROOT}/scripts/verify.mjs` is a placeholder, not a shell variable, and bash will not expand it. That line is the only evidence this goal is judged on.
4. If anything failed, fix the spec or the implementation and go back to step 1. Autopilot skips phases that already have commits.

Done when the most recent VERIFY line reads fail=0 and commits=3/3 — or when two consecutive VERIFY lines are identical and still failing, in which case name the failing checks and stop, because a contract whose checks have rotted must not trap the run.
```

**Or run phases manually** in dependency order:

**Strategy**: Sequential

1. **Phase 1** — Takeover and awareness _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-cooks/spec-phase-1.md
   ```

2. **Phase 2** — Organize _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-cooks/spec-phase-2.md
   ```

3. **Phase 3** — Trial of takeover and organize _(blocked by Organize)_

   ```bash
   # Review: Trial of takeover and organize
   ```

4. **Phase 4** — Lead cooks _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-cooks/spec-phase-3.md
   ```

5. **Phase 5** — Trial of leads _(blocked by Lead cooks)_

   ```bash
   # Review: Trial of leads
   ```

---

_This contract was generated from brain dump input. Review and approve before proceeding to specification._
