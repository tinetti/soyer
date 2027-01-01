# Soyer Contract

**Created**: 2026-12-31
**Readiness**: All 5 gates ready
**Status**: Approved
**Approval**: Express — single consolidated confirmation, no per-artifact review
**Supersedes**: None

## Problem Statement

A developer running several Claude Code sessions on one project has no session that holds the whole plan. After a few /clears and handoffs, they are the only one who remembers what is done, what is next and why.

All four costs have happened: time spent reading panes, branches and PRs to rebuild context; branches and follow-ups forgotten; settled decisions argued again; and sessions doing overlapping or out-of-order work.

Existing tools leave this gap open. The author's tmux plugin launches sessions but does not track them, waybill reports one branch's position but launches nothing, and Claude Code's agent teams keep no durable plan and have no launch approvals.

## Goals

1. Take one real effort from plan to open PR through Soyer, with the user only approving launches and answering questions.
2. After a /clear of the orchestrator, one command shows every effort, its current leg, past decisions and the next step, with nothing re-explained.
3. Tell the orchestrator within 30 seconds when a worker stops, and whether its leg is done or needs attention.
4. Launch no worker, start no effort, merge no PR and delete no worktree through a recognised command without the user's explicit yes.
5. Warn before starting an effort whose planned files overlap those of an unfinished effort.

## Success Criteria

- [ ] /soyer:promote writes a valid .soyer/contract.json and names the tmux window soyer; outside tmux it exits non-zero with a clear message and writes nothing — check: `bun test ./tests/promote.test.ts` → exits 0
- [ ] After an approved start and launch, the effort has its own worktree and window and the leg has its own pane, on a real throwaway tmux server; the approval hook, run as registered in the shipped hook config, returns ask for both commands and deny in bypassPermissions mode — check: `bun test ./tests/launch.test.ts && bun test ./tests/guard-launch.test.ts` → exits 0
- [ ] When a worker's turn ends, its leg's check runs and the orchestrator's wait exits within 30 seconds, reporting done or needs attention; workers waiting on a prompt and workers that never start are reported too — check: `bun test ./tests/watch.test.ts` → exits 0
- [ ] In an effort's window the active worker takes about two thirds on the left and finished legs stack on the right; launching never moves the user's focus, and panes Soyer did not create are never closed — check: `bun test ./tests/layout.test.ts` → exits 0
- [ ] A pane is labelled done and safe to close only when its leg's check passes and its worker is idle; working, needs-attention and exited panes are labelled differently, and the label is withdrawn if the worker starts again — check: `bun test ./tests/pane-labels.test.ts` → exits 0
- [ ] Workers launch with the session name <effort>/<number>-<leg>, such as feat-login/3-build, with .2 and so on added for relaunches; the effort part matches the tmux window name; the orchestrator's name is Soyer (<project>) — check: `bun test ./tests/names.test.ts` → exits 0
- [ ] After a /clear, the registered SessionStart hook gives the orchestrator its role and every effort, current leg, decision and next step, using only the contract and live state; when live state changes, the reported leg changes — check: `bun test ./tests/rebrief.test.ts` → exits 0
- [ ] Status is correct after a PR is merged or a pane is closed outside Soyer, and says so when GitHub cannot be reached — check: `bun test ./tests/status.test.ts` → exits 0
- [ ] In a project with a Soyer contract, recognised PR merge and worktree deletion commands prompt for approval in every session, including from a linked worktree, and are denied in bypassPermissions mode; unrelated commands and other projects are unaffected — check: `bun test ./tests/guard-stops.test.ts` → exits 0
- [ ] Starting an effort whose planned files overlap an unfinished effort shows a warning naming the shared files and the other effort; no overlap, or a finished effort, shows none — check: `bun test ./tests/overlap.test.ts` → exits 0
- [ ] The code passes strict type checking — check: `bunx tsc --noEmit` → exits 0
- [ ] One real effort goes from plan to open PR, with a /clear of the orchestrator partway through — judgment call: The user runs it on a real project, declines one attempted merge and one attempted worktree deletion, and confirms they only approved launches and answered questions and never had to re-explain the plan

## Scope Boundaries

### In Scope

- /soyer:promote and the contract file, including adding efforts, legs and decisions later — The durable plan is the core of the product, and decisions made mid-effort must not be lost
- /soyer:status, worked out live from git, GitHub and tmux — Replaces rebuilding context by hand, and stays right when the user acts outside Soyer
- Re-briefing the orchestrator after /clear or resume — Without it, a cleared orchestrator does not know its role, as the live test showed
- Approved launches: a window and worktree per effort, a pane per leg — Needed to run an effort end to end
- Pane layout and lifetimes: active worker large on the left, finished legs stacked on the right until the effort ends, each border showing its leg and state — The user wants history on screen and to see at a glance which panes are safe to close
- Session naming: workers are <effort>/<number>-<leg>, the orchestrator is Soyer (<project>) — Sessions must be recognisable in resume lists, where tmux windows and panes are not visible
- Noticing stopped workers and running each leg's check — Tells finished apart from stuck without the user watching panes
- Several efforts at once, with overlap warnings — Conflicting work is one of the four confirmed costs
- Hard stops for PR merges, worktree deletion and new efforts, in every Claude session in the project — Workers and manually opened sessions can do the same damage as the orchestrator

### Out of Scope

- Auto mode — Too risky until noticing and checks are proven; planned for the second release
- Helper panes such as a dev server — Useful, but not needed to prove the flow
- Publishing, a GitHub repo or registering the name — A US trademark application for SOYER is pending and needs a decision first
- Depending on waybill or the author's tmux plugin — Soyer is standalone; it copies proven techniques instead
- Guaranteed blocking of every possible merge command — A hook matches known command forms and can be worded around; it is a guardrail, not a security boundary

### Future Considerations

- Auto mode: start the next leg when a check passes, still stopping at the three hard stops
- Helper panes tracked beside the workers
- Trademark review, a scoped npm name and marketplace listing before any public release

## Decisions Considered and Rejected

- **Store the plan and derive progress from git, GitHub and tmux** — rejected: Recording progress in the contract, with or without reconciling. Recorded progress goes stale whenever the user acts outside Soyer
- **Each leg carries its own check, run when the worker's turn ends** — rejected: The worker reporting done, or the user confirming every leg. A worker can forget or be wrong, and confirming every leg keeps the user watching
- **Wake the orchestrator with a background wait that exits on a worker event** — rejected: Cross-session messaging, channels or tmux send-keys. A live test woke an idle session in about 3 seconds and survived /clear, while messages can be held for approval and channels are a research preview
- **Use Claude Code's own permission prompt, forced by a PreToolUse hook, for approvals** — rejected: A separate approval command with stored tokens. A live test showed the prompt appears in auto mode even when the command is allow-listed, so there is no approval system to build
- **Identify workers by tmux pane ID** — rejected: Claude session ID. A live test showed /clear changes the session ID while the pane ID stays the same
- **Use plain terms: effort, leg and approval** — rejected: Kitchen terms: station, ticket and the pass. Ticket is easily confused with an issue ticket, and waybill already has its own vocabulary
- **Leave auto mode and helper panes out of the first version** — rejected: Including them now. The user chose only several efforts and hard stops
- **Give Soyer its own local repository at ~/Projects/soyer** — rejected: Planning inside waybill. Each of the author's plugins has its own repository
- **Write it in TypeScript run by bun, with no runtime dependencies** — rejected: Plain JavaScript on node, as in waybill. The user's standing instructions call for bun and strict types
- **The current leg is the first leg whose check does not pass; an effort whose PR is merged is finished** — rejected: Reading the current leg from the contract alone (critic blocker). The contract stores no progress, so the leg has to come from live checks; this moves the check runner into phase 1
- **Status and the re-brief share one function for working out live state** — rejected: Separate logic in the SessionStart hook. Two versions of the same answer would drift apart
- **Tag each worker's tmux pane with its effort and leg** — rejected: Storing pane IDs in the contract. The tag disappears with the pane, so it cannot go stale
- **Keep one untracked contract at .soyer/ in the main checkout, found through git's common directory** — rejected: A committed copy in each worktree. Each worktree's copy would drift; .soyer/ ignores itself, so it never appears in git status
- **Keep finished panes open until the effort ends, clearly labelled done and safe to close** — rejected: Closing them at the next launch, or as soon as the check passes. The user wants finished legs to stay readable and will close them by hand when they choose
- **Active worker large on the left, finished legs stacked on the right** — rejected: Active worker only, or even columns. Keeps finished legs visible while leaving most of the width to the work in progress
- **Keep the orchestrator in its own window named soyer** — rejected: A pane beside the active worker. It stays in one fixed place however many efforts are running
- **Keep the pane of a crashed or exited worker, labelled as needing attention, and relaunch the leg in the same spot** — rejected: Letting tmux close the pane. The last output is often the only clue to what went wrong
- **Leave workers running when the orchestrator closes; promoting again picks them up from their pane tags** — rejected: Closing workers with the orchestrator. Losing the orchestrator must not lose work in progress
- **Close an effort's window only together with its worktree, after the user approves the deletion** — rejected: Closing it when the PR is merged. A merge can happen outside Soyer while the user is still reading a pane
- **Name workers <effort>/<number>-<leg> and the orchestrator Soyer (<project>)** — rejected: Prefixing every worker with the project name. The tmux session and status line already show the project

## Execution Plan

_Added during Phase 5 handoff. Pick up this contract cold and know exactly how to execute._

### Dependency Graph

```
Contract, promote and status
  └── Approved launches and hard stops  (blocked by Contract, promote and status)
        └── Noticing workers and checking legs  (blocked by Approved launches and hard stops)
              └── One real effort, end to end  (blocked by Noticing workers and checking legs)
```

### Execution Steps

**Run the project** (recommended) — autopilot reads this contract, plans dependency waves, runs independent phases in parallel, and gates on failure:

```bash
/ideation:autopilot docs/ideation/soyer/contract.md
```

**Or run it unattended** — a `/goal` is a durability wrapper around the same autopilot run: Claude re-checks the condition before it is allowed to stop, so failures get repaired and re-run. Generated by `contract-gen --print-goal`; this is the only copy of that string:

```
/goal Drive the Soyer contract (soyer) to completion with /ideation:autopilot.

1. Run `/ideation:autopilot docs/ideation/soyer/contract.md`. All commits belong on branch ideation/soyer — switch to it before any run.
2. It dispatches a BACKGROUND workflow. Wait for the completion notification — never start a second autopilot run while one is in flight.
3. Then run the ideation plugin's `scripts/verify.mjs` against `docs/ideation/soyer/contract-data.json` and leave its VERIFY line in the conversation. Resolve the plugin's install directory first — `${CLAUDE_PLUGIN_ROOT}/scripts/verify.mjs` is a placeholder, not a shell variable, and bash will not expand it. That line is the only evidence this goal is judged on.
4. If anything failed, fix the spec or the implementation and go back to step 1. Autopilot skips phases that already have commits.

Done when the most recent VERIFY line reads fail=0 and commits=3/3 — or when two consecutive VERIFY lines are identical and still failing, in which case name the failing checks and stop, because a contract whose checks have rotted must not trap the run.
```

**Or run phases manually** in dependency order:

**Strategy**: Sequential

1. **Phase 1** — Contract, promote and status _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer/spec-phase-1.md
   ```

2. **Phase 2** — Approved launches and hard stops _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer/spec-phase-2.md
   ```

3. **Phase 3** — Noticing workers and checking legs _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer/spec-phase-3.md
   ```

4. **Phase 4** — One real effort, end to end _(blocked by Noticing workers and checking legs)_

   ```bash
   # Review: One real effort, end to end
   ```

---

_This contract was generated from brain dump input. Review and approve before proceeding to specification._
