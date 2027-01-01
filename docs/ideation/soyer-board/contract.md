# Soyer Board Contract

**Created**: 2026-12-31
**Readiness**: All 5 gates ready
**Status**: Approved
**Approval**: Interactive review
**Supersedes**: None

## Problem Statement

A developer runs several Claude Code sessions in tmux, some launched by Soyer and some opened by hand. Sessions have waited on a question, or stopped, without the developer noticing until later.

They have also lost the big picture: which efforts and legs are done, running or still to come. /soyer:status answers only when asked, takes a model turn, and leaves out legs that have no pane.

## Goals

1. While the user is anywhere in a Soyer's tmux session, its status line shows how many cooks need them and how many are running, and is right within 5 seconds of a change that Soyer can see, without a model turn.
2. Every cook that needs the user shows why and for how long, including cooks that exited, never started or were opened by hand.
3. From any window of that tmux session, prefix then S opens the board within 1 second, and Enter goes to the selected cook's pane.
4. The board shows every effort and leg of the plan, in plan order, without waiting for checks or GitHub, and opening it refreshes what is out of date.

## Success Criteria

- [ ] With no wait running, an attached client shows the right needs-you and running counts within 5 seconds of each of these: a cook starts, asks a question, asks for permission, fails its check, passes it, exits or has its pane killed; a hand-opened session stops; a pane that needs the user is visited; and a start passes its 20-second limit — check: `bun test ./tests/board-count.test.ts` → exits 0
- [ ] Every combination in the state table of spec-phase-1.md (leg cook, lead or hand-opened; tag; live or dead pane; settling; overdue; visited or not) gives the listed state, reason and count — check: `bun test ./tests/board-states.test.ts` → exits 0
- [ ] A session opened by hand gets working, needs-you and stopped states from the registered hooks; subagents and nested claude processes change nothing; what needs the user counts until its pane is visited or the session moves on, and a pane in view when it stops counts as visited — check: `bun test ./tests/board-hand-opened.test.ts` → exits 0
- [ ] Taking over adds the count to that session's status line, visible in an attached client even when the existing status-right fills its length; other sessions' status lines and the config file stay as they are; prefix S is bound only if it is free or already Soyer's, and in a session without a Soyer it only says so; a second Soyer on the same server works; repeating the setup adds nothing, and a takeover from another tmux session restores the old one — check: `bun test ./tests/board-setup.test.ts` → exits 0
- [ ] From a window other than Soyer, in an unrelated directory, prefix S opens the popup within 1 second with cooks that need the user first, each with its reason and the time since it began, which a refresh does not reset; Enter moves the client that opened it, and no other, to the chosen pane; Escape closes it; a pane that has gone gives a message; 60 rows scroll on a 24-row terminal — check: `bun test ./tests/board-popup.test.ts` → exits 0
- [ ] The popup shows every effort and leg in plan order from saved results while a check and gh are still running, with the age of the results; a merged effort is one line; if a refresh fails, the last results stay and the reason is shown — check: `bun test ./tests/board-plan.test.ts` → exits 0
- [ ] The check that runs when a cook stops saves its result and is not run twice; opening the popup re-runs a check only if its commit or command has changed, and the refresh key re-runs the current one; no check runs while that effort has a working cook; PRs are looked up on opening and on refresh; deleting the saved results loses nothing but time — check: `bun test ./tests/progress.test.ts` → exits 0
- [ ] Types, lint and formatting pass — check: `bun run typecheck && bun run lint && bun run format:check` → exits 0
- [ ] The whole test suite passes, first half. Each half may take 300 seconds since 2027-01-01, not the 120 that verify.mjs allows — check: `bun test --parallel=4 --shard=1/2` → exits 0
- [ ] The whole test suite passes, second half. Each half may take 300 seconds since 2027-01-01, not the 120 that verify.mjs allows — check: `bun test --parallel=4 --shard=2/2` → exits 0
- [ ] With real Claude sessions: a launched cook and a hand-opened one each raise the count when they ask a question; approving, denying and interrupting each leave the needs-you count right once the pane has been visited; the popup opens over a busy Claude session, and Enter reaches each one — judgment call: The user runs it in their own tmux setup and confirms each result
- [ ] With a real plan of at least two efforts, the popup agrees with /soyer:status and the user can say what is done, running and to come from it alone — judgment call: The user compares the two on real work

## Scope Boundaries

### In Scope

- A count in the status line of the Soyer's tmux session — The user missed stuck sessions while looking at other windows; the running count comes from the same states and tells a quiet count from a finished one
- A reason and a start time stored with each needs-you state — Today the reason is lost once a wait reports it
- States for sessions opened by hand — The user chose to count them, and they can get stuck as easily
- Anything that needs the user stops counting once they visit its pane, and stays in the popup as seen — Claude Code reports nothing when a prompt is approved or denied, so without this the count would stay wrong
- A popup that lists cooks, those needing the user first, and jumps to one — Turns noticing into acting with three keys
- Soyer sets up the count and the key when it becomes the orchestrator — The user chose this over editing their tmux config
- Saved check and PR results in .soyer/, written by the check that already runs when a cook stops — Without them every refresh re-runs checks, which can take minutes
- The whole plan in the popup, in plan order — Losing the big picture has happened too
- A refresh key in the popup — A check can depend on something no commit shows, such as a PR or an uncommitted file

### Out of Scope

- Plans with efforts in several repos — Its own project, next: the user chose the board first
- A count or popup across several Soyers — The user chose each Soyer's own tmux session, accepting that a stuck cook elsewhere stays unseen until they switch
- A live HTML page — It needs the same saved results, so it can follow if the popup is too small
- Launching, merging or finishing from the popup — Approvals stay in Claude Code's prompt, so there is one approval path. Since #13, on 2027-01-01, launches do not ask, so this reason now covers only merging and finishing
- Sounds and desktop notifications — Not asked for; the count is tried first
- Noticing at once that a prompt was approved or a command interrupted — Claude Code reports neither, so the running count can leave out an approved command until it ends, and include an interrupted session until its next prompt

### Future Considerations

- Multi-repo plans: one plan lives in its main repo, and an effort may name another repo. The user's work needs one Soyer over tickets in several repos
- A live HTML page from the same saved results. For a second screen

## Decisions Considered and Rejected

- **tmux is the board: a status-line count and a popup** — rejected: A pane inside Claude Code, or Soyer as its own program. It is visible from every window of the session, outlives each Claude session and leaves approvals alone
- **A popup running a small Soyer program** — rejected: tmux's display-menu. A trial showed that the menu does not scroll and silently fails to open when taller than the terminal
- **The count goes in the status line** — rejected: Naming the window Soyer !2. Takeover and organize look for a window named exactly Soyer and rename it back
- **Progress may be stored** — rejected: Working it out afresh every time. The user dropped that rule; a full board would otherwise be slow
- **One Soyer per plan; the work plan will live in the main work repo** — rejected: A plan in a folder above the repos. Most tickets are in one repo, and Soyer keeps that repo's context
- **The board before multi-repo plans** — rejected: Multi-repo first, or both in one contract. The user wants the alerts sooner
- **The count covers one Soyer, in its own tmux session** — rejected: One total in every tmux session, or a marker for the others. The user's choice
- **Count launched and hand-opened sessions** — rejected: Only launched ones. Either can get stuck
- **A plain stop of a hand-opened session counts until the user visits or prompts it** — rejected: Never counting it, or counting it until prompted. Finished work is noticed and the count can still reach zero
- **Cooks that need the user come first in the popup, then the plan** — rejected: Plan order only. Prefix, S, Enter reaches the first one that needs the user
- **Soyer sets up the status line and key at takeover** — rejected: Lines the user pastes into their tmux config. The user's choice. The status line is set for one session, which survives a config reload; the key belongs to the whole tmux server, so it acts only in a Soyer's session
- **Build on main, once soyer-cooks and PR #4 are merged there** — rejected: Building from main as it was, or merging both branches into ideation/soyer-board. The board touches many of the files that soyer-cooks changes, and a squash merge of soyer-cooks would leave a board built on its branch with conflicts
- **Anything that needs the user counts until they visit its pane** — rejected: Counting questions and permission prompts until Claude Code reports an answer (critic blocker). A live test on 2.1.358 showed no hook when a prompt is approved until the tool ends, and none when it is denied or a command is interrupted. Visiting without answering therefore lowers the count, and the popup still lists it as seen
- **PRs are looked up when the popup opens and on refresh** — rejected: Looking them up every minute (critic finding). The popup is open briefly, and the age of the results is shown
- **The count works out exits and failed starts from tmux itself** — rejected: Relying on the orchestrator's background wait (critic finding). The wait is often not running, and ends after each piece of news

## Execution Plan

_Added during Phase 5 handoff. Pick up this contract cold and know exactly how to execute._

### Dependency Graph

```
Base is ready
  └── States and count  (blocked by Base is ready)
        └── Popup and jump  (blocked by States and count)
              ├── Trial of the alerts  (blocked by Popup and jump)
              └── Saved progress and the full plan  (blocked by Popup and jump)
                    └── Trial of the full board  (blocked by Saved progress and the full plan)
```

### Execution Steps

**Run the project** (recommended) — autopilot reads this contract, plans dependency waves, runs independent phases in parallel, and gates on failure:

```bash
/ideation:autopilot docs/ideation/soyer-board/contract.md
```

**Or run it unattended** — a `/goal` is a durability wrapper around the same autopilot run: Claude re-checks the condition before it is allowed to stop, so failures get repaired and re-run. Generated by `contract-gen --print-goal`; this is the only copy of that string:

```
/goal Drive the Soyer Board contract (soyer-board) to completion with /ideation:autopilot.

1. Run `/ideation:autopilot docs/ideation/soyer-board/contract.md`.
2. It dispatches a BACKGROUND workflow. Wait for the completion notification — never start a second autopilot run while one is in flight.
3. Then run the ideation plugin's `scripts/verify.mjs` against `docs/ideation/soyer-board/contract-data.json` and leave its VERIFY line in the conversation. Resolve the plugin's install directory first — `${CLAUDE_PLUGIN_ROOT}/scripts/verify.mjs` is a placeholder, not a shell variable, and bash will not expand it. That line is the only evidence this goal is judged on.
4. If anything failed, fix the spec or the implementation and go back to step 1. Autopilot skips phases that already have commits.

Done when the most recent VERIFY line reads fail=0 and commits=3/3 — or when two consecutive VERIFY lines are identical and still failing, in which case name the failing checks and stop, because a contract whose checks have rotted must not trap the run.
```

**Or run phases manually** in dependency order:

**Strategy**: Sequential

1. **Phase 1** — Base is ready _(blocking)_

   ```bash
   # Review: Base is ready
   ```

2. **Phase 2** — States and count _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-board/spec-phase-1.md
   ```

3. **Phase 3** — Popup and jump _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-board/spec-phase-2.md
   ```

4. **Phase 4** — Trial of the alerts _(blocked by Popup and jump)_

   ```bash
   # Review: Trial of the alerts
   ```

5. **Phase 5** — Saved progress and the full plan _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-board/spec-phase-3.md
   ```

6. **Phase 6** — Trial of the full board _(blocked by Saved progress and the full plan)_

   ```bash
   # Review: Trial of the full board
   ```

---

_This contract was generated from brain dump input. Review and approve before proceeding to specification._
