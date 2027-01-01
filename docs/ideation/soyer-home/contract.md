# Soyer Home Contract

**Created**: 2027-01-01
**Readiness**: All 5 gates ready
**Status**: Approved
**Approval**: Interactive review
**Supersedes**: None

## Problem Statement

Soyer keeps its state in .soyer/ in a repo's main checkout, and that checkout's path is also Soyer's identity and the folder where git and gh run. So a repo can have only one Soyer, and a Soyer only one repo.

For the user, work tickets that need changes in several repos can't be held in one plan, and some work repos are on GitLab, which Soyer can't read at all. In a single repo, unrelated lines of work share one plan, note and context. Starting a second Soyer on a repo ends the first one, even from another tmux session.

## Goals

1. Two Soyers can work on the same repo at the same time, each in its own tmux session with its own plan, and starting one never ends the other.
2. All of Soyer's state is under ~/.soyer/, and Soyer never creates a .soyer folder in a repo.
3. After a tmux session is renamed, its plan and running cooks carry on, and the plan's folder takes the new name at the next Soyer command or hook.
4. One effort can span several repos, with one branch name and a worktree and PR in each, and counts as finished only when every one of those PRs is merged.
5. Efforts in GitLab repos are tracked from start to finish as they are in GitHub repos, and one effort can use both.

## Success Criteria

- [ ] Two Soyers in two tmux sessions on one repo are both alive after the second starts, each with its own plan, status, wait and board count; finishing an effort or replacing Soyer in one session changes nothing in the other — check: `bun test tests/two-soyers.test.ts` → exits 0
- [ ] An unfinished effort's branch is refused to another plan in the same repo, also when both plans are saved at once, and the refusal names the other plan's folder; a finished effort blocks nothing; efforts of two plans that list the same file in one repo give a warning — check: `bun test tests/across-plans.test.ts` → exits 0
- [ ] Everything Soyer writes, including settings, /soyer:cook tasks, handoffs and the board's saved progress, lands under ~/.soyer/, and the repo has no .soyer folder afterwards; the tests use their own home folder and leave the real ~/.soyer/ untouched — check: `bun test tests/home.test.ts` → exits 0
- [ ] After a session is renamed while a cook runs and a wait is open, the next Soyer command moves the folder to the new name, and the cook's result still wakes Soyer; if the new name already has a plan, nothing moves and Soyer says so — check: `bun test tests/rename.test.ts` → exits 0
- [ ] After tmux restarts, /soyer:soyer in a session with the same name opens the same plan; in a session whose name is only a number it changes nothing and asks for a name; names with a slash, or that differ only in upper and lower case, never share a folder — check: `bun test tests/plan-lookup.test.ts` → exits 0
- [ ] An effort over two repos gets a worktree in each, runs each leg and its check in that leg's repo, and is finished only once both PRs are merged; until then Soyer does not propose or automatically run finish, and an explicit finish removes every worktree or none — check: `bun test tests/multi-repo.test.ts` → exits 0
- [ ] /soyer:cook starts its work in the repo where it is typed, and adds that repo to the plan if it is missing; typed in a session without a Soyer, it uses the only live Soyer that has the repo, and refuses with their names if there are several — check: `bun test tests/cook-repo.test.ts` → exits 0
- [ ] In a GitLab repo, opened, merged, closed, missing and unreachable merge requests each give the same status as their GitHub counterpart; a /soyer:cook leg passes its check once its merge request is open or merged; an effort over one GitHub and one GitLab repo finishes when both are merged; an unknown host is refused until its type is given — check: `bun test tests/gitlab.test.ts` → exits 0
- [ ] Types, lint, formatting and the whole test suite pass — check: `bun run check` → exits 0

## Scope Boundaries

### In Scope

- Plans in ~/.soyer/, one folder per tmux session, found by a mark on the session and then by its name — The user asked for it, and both other goals depend on it
- Settings move to ~/.soyer/settings.json — The user asked for all state in ~/.soyer/
- Several Soyers per repo, one per tmux session — First half of the request; only the one-per-project rule goes
- The plan's folder follows a session rename at the next use — Without it, keying by session name loses plans
- Refuse a branch that an unfinished effort of another plan uses in the same repo — Two Soyers would otherwise share one worktree
- Warn when efforts of two plans list the same file in one repo — The user chose it, to learn of clashes before the merge
- The plan file already has its final multi-repo shape, limited to one repo — Plans made after the first release keep working in the later two
- Efforts over several repos, where each leg names one repo — Second half of the request: work tickets span repos
- /soyer:cook works in the repo where it is typed, and adds that repo to the plan if needed — With several repos in a plan, the command has to choose one
- GitLab merge requests through glab, chosen per repo — The user's work repos are a mix of GitHub and GitLab

### Out of Scope

- A board across all Soyers — The user left it out; each board shows its own session's Soyer
- Two Soyers in one tmux session — The user left it out; the session name is the key
- Order between efforts — The user left it out; legs inside an effort stay in order
- Listing or deleting old plans — The user left it out; delete the folder by hand
- Migrating .soyer/ or ~/.config/soyer/settings.json — The user chose to start afresh, and wants no compatibility code before 1.x
- Hosts other than GitHub and GitLab — None of the user's repos need one

### Future Considerations

- A view of every plan in ~/.soyer/, possible once all plans are in one place

## Decisions Considered and Rejected

- **A plan belongs to a tmux session, in ~/.soyer/<session name>/** — rejected: A plan with a name the user chooses, or a folder per repo and name. The user chose to always use the session name. A folder per repo would give a multi-repo plan an arbitrary home
- **The folder follows a session rename at the next Soyer command or hook** — rejected: A tmux session-renamed hook, keeping the first name, or a rename command. Nothing has to be installed in tmux. Accepted gap: a rename followed by a tmux restart before Soyer runs leaves the plan under the old name
- **Each plan has a fixed random id, which marks the session and its panes; the folder name is only for finding the plan after a tmux restart** — rejected: Marking panes with the session name or the folder path. A rename would make the marks of running cooks and background checks wrong
- **A session whose name is only a number has to be named first** — rejected: Using 0, 1 and so on as plan names. tmux gives those to unnamed sessions and reuses them, so an unrelated session could open an old plan
- **All state moves out of the repo, settings included** — rejected: The earlier contracts: .soyer/ in the main checkout, and the work plan in the main work repo. The user now needs several Soyers per repo and several repos per Soyer
- **One Soyer per tmux session, and any number per repo** — rejected: The soyer-cooks rule of one per project. That rule protected a plan from two writers; the plan no longer belongs to the project
- **One effort spans several repos, with one branch name** — rejected: One effort per repo, with or without an enforced order. The user's choice: it matches a work ticket
- **Each leg names exactly one repo, and its cook is told where the effort's other worktrees are** — rejected: Legs that cover several repos. Cook, check and worktree stay one to one, as they are now
- **The plan file gets its final shape in phase 1: a list of repos with their host type, a repo on each leg, files by repo. Phase 1 accepts one repo only** — rejected: Adding the repo fields in phase 2. Plans made after the first release keep working in the second without migration
- **Read GitLab through glab api and its documented REST fields** — rejected: glab mr list --output json. Its docs don't say which JSON fields it prints, and no real GitLab is used to check the stand-in
- **A repo's host type is stored in the plan. It is worked out from origin if the host's name contains github or gitlab, and has to be given for any other** — rejected: Asking gh and glab which hosts they are logged in to. The result doesn't depend on logins, and the exit codes for unknown hosts are not documented
- **GitLab is proven with a stand-in glab only** — rejected: A trial at work before release, or a scratch project on gitlab.com. The user's choice; a difference from the real glab would show up at work
- **Start afresh, without migration** — rejected: Moving the current plan by hand. All three efforts in it are merged
- **An explicit finish still works before the PRs are merged, and removes every worktree of the effort or none. Soyer proposes finish, or runs it automatically, only once all PRs are merged** — rejected: Refusing finish until every PR is merged (the draft's wording). finish does not look at PRs today, and it is the only way to clean up an abandoned effort. Found in review
- **/soyer:cook uses the Soyer of its own tmux session, or the cook's own plan. Without one, it uses the only live Soyer that has the repo in its plan, and refuses if there are several** — rejected: Finding Soyer by repo alone, as today. A repo can now have several Soyers; the fallback keeps the command usable from other sessions. Found in review
- **Waits, checks, hooks and the board look up the plan's folder by plan id at each use** — rejected: Passing the folder's path to them once. The folder can move while they run. Found in review
- **One lock in ~/.soyer/ covers checking for a branch clash and saving the plan** — rejected: Only the lock that each plan has. Two Soyers could otherwise both take the same branch. Found in review
- **Cooks get the effort's other worktrees through claude's --add-dir, and a lead starts in the worktree of the first leg's repo** — rejected: Only telling them the paths. Every read outside their folder would otherwise need an approval. Found in review

## Execution Plan

_Added during Phase 5 handoff. Pick up this contract cold and know exactly how to execute._

### Dependency Graph

```
Plans by session in ~/.soyer
  └── Efforts over several repos  (blocked by Plans by session in ~/.soyer)
        └── GitLab  (blocked by Efforts over several repos)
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

Done when the most recent VERIFY line reads fail=0 and commits=3/3 — or when two consecutive VERIFY lines are identical and still failing, in which case name the failing checks and stop, because a contract whose checks have rotted must not trap the run.
```

**Or run phases manually** in dependency order:

**Strategy**: Sequential

1. **Phase 1** — Plans by session in ~/.soyer _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-home/spec-phase-1.md
   ```

2. **Phase 2** — Efforts over several repos _(blocking)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-home/spec-phase-2.md
   ```

3. **Phase 3** — GitLab _(blocked by Efforts over several repos)_

   ```bash
   /ideation:execute-spec docs/ideation/soyer-home/spec-phase-3.md
   ```

---

_This contract was generated from brain dump input. Review and approve before proceeding to specification._
