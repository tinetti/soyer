# Implementation Spec: Soyer Home - Phase 2: Efforts over several repos

**Contract**: ./contract.md
**Estimated Effort**: L

## Technical Approach

Phase 1 left a plan file that can already hold several repos, and a rule that refuses more than one. This phase deletes that rule and makes everything that works on "the effort's repo" work on each of its repos.

An effort's repos are **not stored**: they are the different repos of its legs, in the order of the legs. The effort keeps one branch name, used in every repo, so its id stays unique in the plan and marks, windows, briefs and saved results need no repo in their keys. Each repo has its own worktree, at `<repo>/.worktrees/<effort id>`, and its own PR.

A leg belongs to one repo. Its cook starts in that repo's worktree and its check runs there, so launching, settling and checking stay one to one.

Start from `main` with phase 1 merged. Names such as `planDir`, `repoOf` and `describeRepo` come from there; read `src/home.ts`, `src/session-plan.ts` and `src/repos.ts` first, because their final form may differ from spec 1.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **One effort spans several repos, with one branch name** — rejected: one effort per repo, with or without an enforced order. The user's choice: it matches a work ticket.
- **Each leg names exactly one repo, and its cook is told where the effort's other worktrees are** — rejected: legs that cover several repos. Cook, check and worktree stay one to one.
- **Cooks get the effort's other worktrees through claude's `--add-dir`, and a lead starts in the worktree of the first leg's repo** — rejected: only telling them the paths. Every read outside their folder would otherwise need an approval.
- **An explicit `finish` still works before the PRs are merged, and removes every worktree of the effort or none. Soyer proposes it, or runs it automatically, only once all PRs are merged** — rejected: refusing `finish` until every PR is merged. It is the only way to clean up an abandoned effort.
- **`/soyer:cook` uses the Soyer of its own tmux session, or the cook's own plan; without one, the only live Soyer that has the repo** — rejected: finding Soyer by repo alone.
- **The plan file got its final shape in phase 1** — rejected: adding the repo fields now. So this phase must not change the file's shape or version.
- **Out of scope, by the user's choice**: an order between efforts, and a board across Soyers.

## Feedback Strategy

**Inner-loop command**: `bun test tests/multi-repo.test.ts`

**Playground**: the test suite. The fixture's `addRepo(name)` already makes a second repo.

**Why this approach**: the logic is in how states of several repos combine, which a table of tests covers quickly.

## File Changes

### New Files

| File Path                  | Purpose                                               |
| -------------------------- | ----------------------------------------------------- |
| `tests/multi-repo.test.ts` | Efforts over two repos, from start to finish          |
| `tests/cook-repo.test.ts`  | Which repo and which Soyer `/soyer:cook` uses         |

### Modified Files

| File Path                  | Changes                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| `src/contract.ts`          | Delete the rule of one repo per plan                                                             |
| `src/repos.ts`             | `reposOf(effort)` and `repoPath(contract, name)` replace `repoOf`                                |
| `src/state.ts`             | PR, branch and worktree per repo; how they combine into a phase                                  |
| `src/launch.ts`            | `start` prepares every repo; cooks get their leg's worktree and `--add-dir`                      |
| `src/finish.ts`            | Checks every worktree, then removes all                                                          |
| `src/git.ts`               | `isClean(path)`, with the same rules as `removeWorktree`                                         |
| `src/settle.ts`            | The worktree of the leg's repo                                                                   |
| `src/progress.ts`          | PRs by effort and repo; git state per repo; a check runs in its leg's worktree                   |
| `src/plan.ts`              | Several PRs and worktrees of one effort                                                          |
| `src/cook.ts`              | The repo of the new effort                                                                       |
| `src/task.ts`              | Saves the repo with the task; adds it to the plan                                                |
| `src/lead.ts`              | The brief: legs in different worktrees                                                           |
| `src/orchestrator.ts`      | Adds the current repo to a plan that has others                                                  |
| `src/across-plans.ts`      | Clashes and shared files for each repo of an effort                                              |
| `src/overlap.ts`           | Compares each repo's files                                                                       |
| `src/render.ts`            | Shows repos, PRs per repo and the repo of each leg, if the plan has more than one                |
| `src/render-board.ts`      | The same on the board                                                                            |
| `src/popup.ts`             | Passes the repos through                                                                         |
| `commands/cook.md`         | Only if its text says where the cook starts                                                      |
| `README.md`                | Efforts over several repos, adding a repo, `/soyer:cook`, `finish`                               |
| `tests/helpers/fixture.ts` | `addWorktree` and `writeContract` for a given repo; a stand-in PR per repo                       |
| `tests/progress.test.ts`   | PRs by repo                                                                                      |
| `tests/finish.test.ts`     | All or none                                                                                      |
| `tests/status.test.ts`     | Several repos                                                                                    |
| `tests/board-plan.test.ts` | Several repos                                                                                    |
| `tests/leads.test.ts`      | The lead's folder and brief                                                                      |

## Implementation Details

### 1. State per repo

**Pattern to follow**: `deriveState` and `deriveEffort` in `src/state.ts`.

```typescript
export interface RepoView {
  /** Its name in the plan. */
  repo: string;
  path: string;
  pr: PullRequest | "none" | "unknown";
  hasBranch: boolean;
  /** Where its branch is checked out, which may be the main checkout. */
  worktree: Worktree | null;
}

export interface EffortView {
  /* as now, without pr and worktree, and: */
  repos: RepoView[];
}

/** The repo that a leg works in. */
export function repoOfLeg(view: EffortView, leg: Leg): RepoView;
```

Read branches and worktrees once per repo of the plan, and PRs once per effort and repo.

The phase, by the first row that applies:

| State of the effort's repos                                              | Phase              |
| ------------------------------------------------------------------------ | ------------------ |
| Every PR is merged                                                       | `finished`         |
| No repo has a branch, worktree or merged PR                              | `not-started`      |
| A repo whose PR is not merged has no worktree                            | `worktree-missing` |
| A leg's check doesn't pass                                               | `active`           |
| Every check passes                                                       | `legs-done`        |

Walk the legs in order as today, with one addition: **a leg in a repo whose PR is merged counts as passed, and its check is not run**, because its worktree may be gone or behind. This is today's rule for a whole effort, applied per repo.

`worktree-missing` also covers a repo that joined an effort later, when a leg for it was added. Its warning names the repo and says to use `start`, which adds what is missing.

An unknown PR counts as not merged. The existing warning names the efforts; add the repo if the plan has several.

If a repo's folder is gone, only the efforts that use it fail: give them `worktree-missing` and a warning that names the path. The rest of the plan must still show.

**Feedback loop**:

- **Playground**: a table of cases in `tests/multi-repo.test.ts`.
- **Experiment**: for two repos, every pair of {no branch, branch only, worktree, merged with worktree, merged without}, and a third repo whose folder is deleted.
- **Check command**: `bun test tests/multi-repo.test.ts -t phase`

### 2. Start and launch

`start <effort>`:

1. Work out the state. Refuse as today if it is finished, or if its branch is checked out in a main checkout, and name the repo.
2. For each repo whose PR is not merged and that has no worktree: `prepareWorktree`, each from its own repo's fresh base.
3. Launch the current leg, or the lead.

| What happened before                     | What `start` does                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| Nothing exists                           | Makes every worktree, launches leg 1                                      |
| Some worktrees exist                     | Makes the missing ones, launches the current leg                          |
| The second worktree fails                | Keeps the first, names the repo and the reason, and says to run `start` again. No cook is launched |
| All exist                                | As today when an effort was already started                               |

All worktrees are made at the start, not when a leg needs them, so that each cook can read the others.

`launchLeg` takes its `cwd` from `repoOfLeg`. Add one `--add-dir <path>` for each other worktree of the effort to `options`. The option takes several values, so the next argument must be another option or `--`. `bin/worker.sh` already puts one of them there; cover it with a test on the recorded arguments.

`renderBrief` adds, only if the effort has several repos: which repo this is, and each other repo's worktree, with `Read there if you need to, but change nothing: other legs do that.`

**Leads** start in the worktree of the first leg's repo and get `--add-dir` for the others. If that PR is already merged and its worktree gone, use the first repo that has a worktree. Change `The leg cooks work in this same worktree` in `renderLeadRules`, and have the list of legs name each leg's repo and folder.

The rule that only one cook works at a time in an effort stays, also across repos, because legs are done in order.

**Feedback loop**:

- **Playground**: `tests/multi-repo.test.ts`, reading what the stand-in claude recorded.
- **Experiment**: legs in api, web, api; a second worktree that fails because its folder is taken; a lead.
- **Check command**: `bun test tests/multi-repo.test.ts -t launch`

### 3. Finish

1. Check panes as today.
2. For every worktree of the effort: not the main checkout, on its branch, and `isClean`. If any fails, refuse with **every** problem and its repo, and remove nothing.
3. Remove them all, then reports and panes as today.

`isClean` must agree with what `git worktree remove` refuses: uncommitted changes, and untracked files with `status.showUntrackedFiles=normal`. If a removal still fails, because something changed in between, say which were removed and which were not. Running `finish` again then completes it.

In `render.ts`, the next step for a finished effort and the line for `auto-finish-merged` depend on the phase `finished`, which now means that every PR is merged. Check that neither looks at a single PR. While some are merged and others aren't, the next step names the PRs that are still open.

**Feedback loop**:

- **Playground**: `tests/finish.test.ts` and `tests/multi-repo.test.ts`.
- **Experiment**: second worktree dirty, with an untracked file, detached; only one PR merged and an explicit `finish`; one worktree already gone.
- **Check command**: `bun test tests/finish.test.ts tests/multi-repo.test.ts -t finish`

### 4. Saved progress and the board

- PRs are saved in `progress/prs/<effort>/<repo>.json`. Old files are a cache, so ignore them.
- Checks stay at `progress/checks/<effort>/<leg>.json`, because a leg has one repo.
- `refreshProgress` runs a check in the worktree of its leg's repo, and skips the legs of merged repos.
- With one repo in the plan, status and board look exactly as they do now. With several, each leg shows its repo, and an effort shows one PR per repo, such as `api #12 merged, web #7 open`.

Shorten that line where the board already shortens lines. Do not add rows per repo.

### 5. Repos of a plan

- `/soyer:soyer` in a repo that the plan doesn't have adds it, and says so. This replaces phase 1's warning.
- `apply` adds or changes repos by name, as in phase 1. It refuses to change the path of a repo that an effort uses.
- Soyer's brief lists each repo's name and path, and says that an effort may have legs in several, that a leg names one, and that each repo gets its own PR.

### 6. `/soyer:cook`

Soyer is found as in phase 1. The repo is then:

| Folder where it is typed                 | Repo of the new effort                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------- |
| In a repo of the plan, or its worktree   | That one                                                                           |
| In another repo                          | That one, added to the plan under `repoName`. If its host is unknown, refuse with what to do |
| Not in a repo, the plan has one          | That one                                                                           |
| Not in a repo, the plan has several or none | Refuse, and name the plan's repos                                               |

Save the repo's path in the task, because the folder may differ when Claude makes the `cook` call. Add the repo to the plan in the same locked change as the effort, so that a refused cook adds nothing. A command after `<` runs in that repo.

`refuseName`, `freshBase` and `findPr` all take the repo of the new effort. The effort's id must still be free in the whole plan, whatever the repo.

**Feedback loop**:

- **Playground**: `tests/cook-repo.test.ts`.
- **Experiment**: each row above; typed in a cook's worktree in the second repo; typed in a session without a Soyer with one and with two live Soyers that have the repo; a name that is taken in another repo of the plan.
- **Check command**: `bun test tests/cook-repo.test.ts`

## Testing Requirements

| Test File                  | Coverage                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `tests/multi-repo.test.ts` | Phases; start; cwd, `--add-dir` and check folder of each leg; one of two PRs merged; finish, all or none      |
| `tests/cook-repo.test.ts`  | Section 6, and the criterion on sessions without a Soyer                                                     |
| Existing tests             | Status, board and briefs of a plan with one repo are unchanged. Don't edit their expected text               |

### Manual Testing

- [ ] With real claude sessions in a scratch tmux server: an effort over two scratch repos. The second leg's cook reads a file in the first repo's worktree without asking for approval.

## Failure Modes

| Component      | Failure Mode                | Trigger                                              | Impact                                        | Mitigation                                                     |
| -------------- | --------------------------- | ---------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------- |
| `start`        | Half prepared               | The second repo can't be fetched                     | One worktree without a cook                   | Keep it; running `start` again makes the rest                  |
| `finish`       | Half removed                | A file is written between check and removal          | One worktree is left                          | Say which; running it again completes it                       |
| State          | Merged repo reopened        | A new leg is added in a repo whose PR is merged      | The leg counts as passed                      | As today for an effort. The brief tells Soyer to use a new effort |
| State          | Repo moved on disk          | The user moves a checkout                            | Its efforts can't be read                     | Warn with the path; the rest of the plan works                 |
| `--add-dir`    | Takes the prompt as a folder | No option follows it                                 | The cook starts without its brief             | Test the recorded arguments                                    |
| Branch names   | Taken in one repo only      | The branch exists on origin in web but not in api    | `start` checks out old work in web            | As today per repo; `/soyer:cook` refuses such names            |

## Validation Commands

```bash
bun test tests/multi-repo.test.ts
bun test tests/cook-repo.test.ts
bun test tests/finish.test.ts
bun run check
```

## Rollout Considerations

- One PR, titled `feat: let an effort span several repos`.
- Plans made with phase 1's release must load unchanged. Keep one such file as a test fixture.
- **Rollback plan**: the previous version refuses plans with several repos, with a clear message, and works with the others.
