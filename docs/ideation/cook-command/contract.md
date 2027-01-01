# Cook Command Contract

**Created**: 2027-01-01
**Readiness**: All 5 gates ready
**Status**: Approved
**Approval**: Express — single consolidated confirmation, no per-artifact review
**Supersedes**: contract-2027-01-01.html

## Problem Statement

A developer who has an idea in the middle of a Claude Code session starts a new workstream with one line, /tmux:pane. That opens a Claude in the main checkout, with no branch, worktree or record of when it is done, so Soyer knows it only as a cook opened by hand.

Soyer gives a workstream all of that, but only after the developer switches to Soyer's pane, explains the idea again and agrees on a plan. So small workstreams go through /tmux:pane and are not tracked.

## Goals

1. One /soyer:cook line, typed in any Claude session of a project that has a Soyer, starts a cook in its own branch, worktree and window, with no approval prompt. It asks only when it cannot tell what the request refers to.
2. The forms of /tmux:pane that start a Claude work the same way after /soyer:cook: a prompt, < request, < /command, --handoff, ^, and the model, reasoning, --name and --focus flags. Text that the user typed as the prompt reaches the cook word for word.
3. The new workstream is an ordinary one-leg effort: status, wait, launch, finish and organize work on it unchanged. When it was typed in another pane, Soyer hears of it within 5 seconds while its wait is running, and otherwise at its next wait or status; the reply says when no wait is running.

## Success Criteria

- [ ] A prompt, < request, < /command, --handoff text, --handoff < request and ^ are each recognised behind any mix of --name, --focus, the model flags (--opus, --sonnet, --haiku, --fable) and the reasoning flags (--low to --max), and quotes, $(...), newlines and a later < in the text stay as typed; --sh, --, placement and folder flags, unknown flags, empty text and text cut short by triple backticks each give an error that says what to do, and change nothing — check: `bun test ./tests/cook-syntax.test.ts` → exits 0
- [ ] From Soyer, a lead, a launched cook and a hand-opened session, the command makes a one-leg effort with its branch, worktree, window and running cook; a plain prompt arrives word for word, because the cook's prompt is read from the text that the command saved; --name sets the branch and --focus moves to the new window; model and reasoning flags are used again on relaunch; status lists the effort, organize places it, and finish removes its worktree and panes once its check passes — check: `bun test ./tests/cook-command.test.ts` → exits 0
- [ ] Nothing is saved or created, and the error says what to do, when: the project has no plan, no Soyer is running, the name belongs to another effort or an existing branch, the branch name is not valid, or it is typed outside tmux or git. When the start fails after the effort was saved, the reply says how to continue. Overlapping files give a warning, not a stop — check: `bun test ./tests/cook-states.test.ts` → exits 0
- [ ] Without a check from Claude, or with one that already passes in the new worktree, the leg's check is that its branch has an open or merged PR, and the reply says so; a check that takes over 20 seconds there counts as not passing; where gh or a GitHub remote is missing, a launch without a specific check fails before anything is created — check: `bun test ./tests/cook-check.test.ts` → exits 0
- [ ] A prompt that is a slash command is the cook's whole first prompt, and its brief is passed to claude separately — check: `bun test ./tests/cook-slash.test.ts` → exits 0
- [ ] While Soyer's wait is running it reports an effort started from another pane within 5 seconds, with its name and pane; without a wait the news is kept for the next one and the reply says so; nothing is reported when Soyer's own pane started it — check: `bun test ./tests/cook-news.test.ts` → exits 0
- [ ] < request, --handoff and ^ print instructions that end in the one launch command; a brief is saved where git ignores it and its path reaches the cook; < /command passes the command's output on as the prompt, and a command that fails or prints nothing starts nothing — check: `bun test ./tests/cook-forms.test.ts` → exits 0
- [ ] Types, lint and formatting pass — check: `bun run typecheck && bun run lint && bun run format:check` → exits 0
- [ ] The whole test suite passes, first half — check: `bun test --parallel=4 --shard=1/2` → exits 0
- [ ] The whole test suite passes, second half — check: `bun test --parallel=4 --shard=2/2` → exits 0
- [ ] With real Claude sessions, from a pane that is not Soyer's: a prompt of several lines with both kinds of quotes, $(...), $1 and a single backtick arrives as typed; < request, --handoff, ^ after a suggested slash command, and < /command each start the right work with no approval prompt or question; < do that, with nothing to refer to, gets a question and starts nothing; after /clear, a cook that was given a slash command still knows its leg — judgment call: The user types each one in a real tmux session and compares the cook's first prompt with what they meant

## Scope Boundaries

### In Scope

- /soyer:cook with a prompt, --name, --focus, model and reasoning flags — The main request
- A one-leg effort that is saved to the plan and started in one step, from any session of the project, leads and cooks included — The user wants to type it wherever the idea comes up
- A PR check when no specific check is given, or when that one already passes. It needs gh and a GitHub remote — A check that passes before the work starts would call the leg done as soon as the cook stops
- A slash command as the cook's first prompt, with its brief passed to claude as an addition to the system prompt — ^ and < often give a slash command, which runs only when it is the whole prompt
- News to Soyer about efforts started elsewhere — Otherwise Soyer's picture of the plan goes stale and nothing watches the new cook
- < request, --handoff and --handoff < request — The user asked for the < syntax by name, and --handoff belongs with it
- ^, which starts the command that Claude last suggested — Part of how the user uses /tmux:pane
- < /command, which runs a command first and uses its output as the prompt — The user chose every form except a direct slash command

### Out of Scope

- /soyer:cook /command args — Claude Code splits this into two commands, as it does for /tmux:pane; < run /command covers it
- --sh and -- program — They open programs, not cooks; the error points to /tmux:pane
- Placement and folder flags: --below and the like, --window, --here, --worktree — Soyer decides the window and the folder
- Changes to the tmux plugin, or requiring it — The user chose a parser of Soyer's own
- Efforts with several legs or a lead — Those are worth planning with Soyer
- Starting a Soyer when the project has none — Which session becomes Soyer is the user's choice; the error says how
- Approval prompts or any other limit on who may start an effort — Since PR #13, starting and launching do not ask, because they delete nothing

### Future Considerations

- A plain shell command, like pane and window, that starts a cook from outside Claude Code
- Starting a cook from the status board

## Decisions Considered and Rejected

- **/soyer:cook creates a tracked effort with one leg** — rejected: A new kind of effort without legs or a check, or only a cook in a pane. Status, wait, finish and organize work unchanged, and a plain pane adds little to /tmux:pane
- **It can be typed in any session of the project** — rejected: Soyer's pane only. < and --handoff draw on the conversation where the idea came up
- **It launches at once** — rejected: Claude Code's approval prompt for each one, or only when files overlap. As with /tmux:pane; the reply shows what was started
- **A specific check when one is obvious, else that the branch has a PR** — rejected: Always a PR, or always a check that Claude writes. Precise when it can be, and never invented from a vague request
- **All /tmux:pane forms that start a Claude, except a slash command typed directly after /soyer:cook** — rejected: Only the basic forms in the first version. The user wants the same habits to work; Claude Code itself splits the excluded form
- **Soyer has its own parser, in TypeScript** — rejected: Calling the tmux plugin's parser. Soyer stays independent of that plugin; the cost is that a syntax change there has to be repeated here
- **The brief of a slash-command cook goes in claude's --append-system-prompt** — rejected: Sending it through the session-start hook (critic finding). No new hook branch or delivery after /clear to build; phase 2 tries it with a real session first
- **Every form is in the MVP, in two phases** — rejected: The conversation forms in the Full tier (critic finding). The user wants them in the first version, and the goals promise them
- **No approval mechanism of its own** — rejected: A typed request that the guard accepts once, in one pane, for 15 minutes. The user dropped it: since PR #13 start and launch do not ask at all, so there is nothing to bypass
- **Build on Soyer 0.3.0, after ideation/soyer-board has merged** — rejected: Building now, on main as it is. The user's decision. 0.3.0 includes #12, #13, #14 and the /rename fix (#15), and the board changes many of the same files
- **Note of 2027-01-01: two exceptions to word for word. Claude Code changes an exclamation mark directly before a backtick, and fills in a typed ${CLAUDE_PLUGIN_ROOT}** — rejected: Working around it. Claude Code does this before Soyer sees the text. The spec review found it, and the README names both

## Execution Plan

_Added during Phase 5 handoff. Pick up this contract cold and know exactly how to execute._

### Dependency Graph

```
Base is ready
  └── Start a cook from a prompt  (blocked by Base is ready)
        └── Forms that use the conversation  (blocked by Start a cook from a prompt)
              └── Trial with real sessions  (blocked by Forms that use the conversation)
```

### Execution Steps

**Run the project** (recommended) — autopilot reads this contract, plans dependency waves, runs independent phases in parallel, and gates on failure:

```bash
/ideation:autopilot docs/ideation/cook-command/contract.md
```

**Or run it unattended** — a `/goal` is a durability wrapper around the same autopilot run: Claude re-checks the condition before it is allowed to stop, so failures get repaired and re-run. Generated by `contract-gen --print-goal`; this is the only copy of that string:

```
/goal Drive the Cook Command contract (cook-command) to completion with /ideation:autopilot.

1. Run `/ideation:autopilot docs/ideation/cook-command/contract.md`. All commits belong on branch ideation/cook-command — switch to it before any run.
2. It dispatches a BACKGROUND workflow. Wait for the completion notification — never start a second autopilot run while one is in flight.
3. Then run the ideation plugin's `scripts/verify.mjs` against `docs/ideation/cook-command/contract-data.json` and leave its VERIFY line in the conversation. Resolve the plugin's install directory first — `${CLAUDE_PLUGIN_ROOT}/scripts/verify.mjs` is a placeholder, not a shell variable, and bash will not expand it. That line is the only evidence this goal is judged on.
4. If anything failed, fix the spec or the implementation and go back to step 1. Autopilot skips phases that already have commits.

Done when the most recent VERIFY line reads fail=0 and commits=2/2 — or when two consecutive VERIFY lines are identical and still failing, in which case name the failing checks and stop, because a contract whose checks have rotted must not trap the run.
```

**Or run phases manually** in dependency order:

**Strategy**: Sequential

1. **Phase 1** — Base is ready _(blocking)_

   ```bash
   # Review: Base is ready
   ```

2. **Phase 2** — Start a cook from a prompt _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/cook-command/spec-phase-1.md
   ```

3. **Phase 3** — Forms that use the conversation _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/cook-command/spec-phase-2.md
   ```

4. **Phase 4** — Trial with real sessions _(blocked by Forms that use the conversation)_

   ```bash
   # Review: Trial with real sessions
   ```

---

_This contract was generated from brain dump input. Review and approve before proceeding to specification._
