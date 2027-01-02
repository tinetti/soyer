# Soyer Home Contract

**Created**: 2027-01-01
**Readiness**: All 5 gates ready
**Status**: Approved
**Approval**: Interactive review
**Supersedes**: None

## Problem Statement

Soyer keeps its state in .soyer/ in a repo's main checkout, and that checkout's path is also Soyer's identity and the folder where git and gh run. So a repo can have only one Soyer, and a Soyer only one repo.

For the user, work tickets that need changes in several repos can't be held in one plan. In a single repo, unrelated lines of work share one plan, note and context. Starting a second Soyer on a repo ends the first one, even from another tmux session.

## Goals

1. Two Soyers can work on the same repo at the same time, each in its own tmux session with its own plan, and starting one never ends the other.
2. All of Soyer's state is under ~/.soyer/, and Soyer never creates a .soyer folder in a repo.
3. After a tmux session is renamed, its plan and running cooks carry on, and the plan's folder takes the new name at the next Soyer command or hook.
4. One plan can span several repos: each of its tasks is one branch in one repo, with its own worktree and PR, and is started, shown and finished on its own.

## Success Criteria

- [ ] Two Soyers in two tmux sessions on one repo are both alive after the second starts, each with its own plan, status, wait and board count; finishing a task or replacing Soyer in one session changes nothing in the other — check: `bun test tests/two-soyers.test.ts` → exits 0
- [ ] An unfinished task's branch is refused to another plan in the same repo, also when both plans are saved at once, and the refusal names the other plan's folder; a finished task blocks nothing; tasks of two plans that list the same file in one repo give a warning — check: `bun test tests/across-plans.test.ts` → exits 0
- [ ] Everything Soyer writes, including settings, /soyer:cook orders, handoffs and the board's saved progress, lands under ~/.soyer/, and the repo has no .soyer folder afterwards; the tests use their own home folder and leave the real ~/.soyer/ untouched — check: `bun test tests/home.test.ts` → exits 0
- [ ] After a session is renamed while a cook runs and a wait is open, the next Soyer command moves the folder to the new name, and the cook's result still wakes Soyer; if the new name already has a plan, nothing moves and Soyer says so — check: `bun test tests/rename.test.ts` → exits 0
- [ ] After tmux restarts, /soyer:soyer in a session with the same name opens the same plan; in a session whose name is only a number it changes nothing and asks for a name; names with a slash, or that differ only in upper and lower case, never share a folder — check: `bun test tests/plan-lookup.test.ts` → exits 0
- [ ] The plan file has the shape of the kitchen tree design, version 3; a task's id is its own and need not match its branch; groups, after and dropped are refused until they work — check: `bun test tests/contract.test.ts` → exits 0
- [ ] A plan with the same branch name in two repos starts, shows and finishes both tasks on their own; each cook can read the other repo without an approval, and is told to change nothing there; if one repo's folder is gone, the other's task still works — check: `bun test tests/multi-repo.test.ts` → exits 0
- [ ] /soyer:cook starts its work in the repo where it is typed, and adds that repo to the plan if it is missing; typed in a session without a Soyer, it uses the only live Soyer that has the repo, and refuses with their names if there are several — check: `bun test tests/cook-repo.test.ts` → exits 0
- [ ] Types, lint, formatting and the whole test suite pass — check: `bun run check` → exits 0

## Scope Boundaries

### In Scope

- Plans in ~/.soyer/, one folder per tmux session, found by a mark on the session and then by its name — The user asked for it, and both other goals depend on it
- Settings move to ~/.soyer/settings.json — The user asked for all state in ~/.soyer/
- Several Soyers per repo, one per tmux session — First half of the request; only the one-per-project rule goes
- The plan's folder follows a session rename at the next use — Without it, keying by session name loses plans
- Refuse a branch that an unfinished task of another plan uses in the same repo — Two Soyers would otherwise share one worktree
- Warn when tasks of two plans list the same file in one repo — The user chose it, to learn of clashes before the merge
- The plan file gets the shape of the kitchen tree design, limited to one repo and without groups, after or dropped tasks — Plans made after the first release keep working in later ones
- A task gets an id of its own, and its worktree is named after the branch — A ticket often uses one branch name in several repos
- Several repos in one plan, one per task — Second half of the request: work tickets span repos
- /soyer:cook works in the repo where it is typed, and adds that repo to the plan if needed — With several repos in a plan, the command has to choose one
- Each cook can read the other repos of its plan — Work in one repo of a ticket often depends on the others

### Out of Scope

- One pane per task — Step 4 of the kitchen tree design, with a plan of its own. It is merged between phase 1 and phase 2
- Order between tasks (after), groups and chefs — Step 6 of the kitchen tree design, with a plan of its own. Phase 1 refuses these fields until then
- Dropped tasks — Part of the kitchen tree design, which names no step for them. Phase 1 refuses the field until they work
- GitLab — PR #30 already added it, in 0.7.0. See the decisions
- A board across all Soyers — The user left it out; each board shows its own session's Soyer
- Two Soyers in one tmux session — The user left it out; the session name is the key
- Listing or deleting old plans — The user left it out; delete the folder by hand
- Migrating .soyer/ or ~/.config/soyer/settings.json — The user chose to start afresh, and wants no compatibility code before 1.x

### Future Considerations

- A view of every plan in ~/.soyer/, possible once all plans are in one place

## Decisions Considered and Rejected

- **A plan belongs to a tmux session, in ~/.soyer/<session name>/** — rejected: A plan with a name the user chooses, or a folder per repo and name. The user chose to always use the session name. A folder per repo would give a multi-repo plan an arbitrary home
- **The folder follows a session rename at the next Soyer command or hook** — rejected: A tmux session-renamed hook, keeping the first name, or a rename command. Nothing has to be installed in tmux. Accepted gap: a rename followed by a tmux restart before Soyer runs leaves the plan under the old name
- **Each plan has a fixed random id, which marks the session and its panes; the folder name is only for finding the plan after a tmux restart** — rejected: Marking panes with the session name or the folder path. A rename would make the marks of running cooks and background checks wrong
- **A session whose name is only a number has to be named first** — rejected: Using 0, 1 and so on as plan names. tmux gives those to unnamed sessions and reuses them, so an unrelated session could open an old plan
- **All state moves out of the repo, settings included** — rejected: The earlier contracts: .soyer/ in the main checkout, and the work plan in the main work repo. The user now needs several Soyers per repo and several repos per Soyer
- **One Soyer per tmux session, and any number per repo** — rejected: The soyer-cooks rule of one per project. That rule protected a plan from two writers; the plan no longer belongs to the project
- **A task has one repo, and a plan can have tasks in several** — rejected: One task with a worktree and a PR in each of several repos, as this contract said before it was amended. The user's choice in the kitchen tree design: each cook gets a branch of its own. Accepted cost: nothing in the plan says that two tasks are one change in two repos
- **A task has an id of its own. Its worktree is still named after the branch** — rejected: An id made from the branch, as today. Tasks in several repos often have the same branch name, and ids name windows, so they must differ
- **The plan file gets the shape of the kitchen tree design in phase 1: version 3, a list of repos, and a repo on each task. Phase 1 accepts one repo only, and refuses groups, after and dropped until they work** — rejected: Adding each field when it is needed, or accepting fields that do nothing yet. Plans made after the first release keep working in later ones without migration
- **There is no GitLab phase. It was phase 3 of this contract, and was dropped when PR #30 was merged** — rejected: Building GitLab support a second time, through glab api. Since 0.7.0, Soyer reads merge requests with glab mr list. Each lookup runs in a repo, so a plan can have repos on GitHub and on GitLab
- **The plan stores no host type** — rejected: A host field for each repo, which the user gives if its name does not tell. The code works it out from the repo's remotes at each use, since PR #30
- **Start afresh, without migration** — rejected: Moving the current plan by hand. Soyer is before 1.0, so it has no compatibility code. The user chose to start afresh
- **finish works on one task and its one worktree, also before its PR is merged. Soyer proposes it, or runs it automatically, only once the PR is merged** — rejected: Refusing finish until the PR is merged. finish only tells what it found about the PR, and it is the only way to clean up an abandoned task. Found in review
- **/soyer:cook uses the Soyer of its own tmux session, or the cook's own plan. Without one, it uses the only live Soyer that has the repo in its plan, and refuses if there are several** — rejected: Finding Soyer by repo alone, as today. A repo can now have several Soyers; the fallback keeps the command usable from other sessions. Found in review
- **Waits, checks, hooks and the board look up the plan's folder by plan id at each use** — rejected: Passing the folder's path to them once. The folder can move while they run. Found in review
- **One lock in ~/.soyer/ covers checking for a branch clash and saving the plan** — rejected: Only the lock that each plan has. Two Soyers could otherwise both take the same branch. Found in review
- **Cooks and leads get the other repos' main checkouts through claude's --add-dir, with their worktrees inside, and are told to change nothing there** — rejected: Only telling them the paths. Every read outside their folder would otherwise need an approval

## Execution Plan

_Added during Phase 5 handoff. Pick up this contract cold and know exactly how to execute._

### Dependency Graph

```
Plans by session in ~/.soyer
  └── Several repos in one plan  (blocked by Plans by session in ~/.soyer)
```

### Execution Steps

**Run the project** (recommended) — autopilot reads this contract, plans dependency waves, runs independent phases in parallel, and gates on failure:

```bash
/ideation:autopilot docs/ideation/soyer-home/contract.md
```

**Or run it unattended** — a `/goal` is a durability wrapper around the same autopilot run: Claude re-checks the condition before it is allowed to stop, so failures get repaired and re-run. Generated by `contract-gen --print-goal`; this is the only copy of that string:

```
/goal Drive the Soyer Home contract (soyer-home) to completion with /ideation:autopilot.

1. Run `/ideation:autopilot docs/ideation/soyer-home/contract.md`.
2. It dispatches a BACKGROUND workflow. Wait for the completion notification — never start a second autopilot run while one is in flight.
3. Then run the ideation plugin's `scripts/verify.mjs` against `docs/ideation/soyer-home/contract-data.json` and leave its VERIFY line in the conversation. Resolve the plugin's install directory first — `${CLAUDE_PLUGIN_ROOT}/scripts/verify.mjs` is a placeholder, not a shell variable, and bash will not expand it. That line is the only evidence this goal is judged on.
4. If anything failed, fix the spec or the implementation and go back to step 1. Autopilot skips phases that already have commits.

Done when the most recent VERIFY line reads fail=0 and commits=2/2 — or when two consecutive VERIFY lines are identical and still failing, in which case name the failing checks and stop, because a contract whose checks have rotted must not trap the run.
```

**Or run phases manually** in dependency order:

**Strategy**: Sequential, one phase at a time, with a PR for each. Do not run both phases in one go with autopilot or the goal command: step 4 of the kitchen tree design, one pane per task, has a plan of its own and is merged between them. The rename of effort to task (step 2) is merged before phase 1

1. **Phase 1** — Plans by session in ~/.soyer _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-home/spec-phase-1.md
   ```

2. **Phase 2** — Several repos in one plan _(blocked by Plans by session in ~/.soyer)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-home/spec-phase-2.md
   ```

---

_This contract was generated from brain dump input. Review and approve before proceeding to specification._
