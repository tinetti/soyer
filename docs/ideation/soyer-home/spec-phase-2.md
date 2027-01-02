# Implementation Spec: Soyer Home - Phase 2: Several repos in one plan

**Contract**: ./contract.md
**Estimated Effort**: M

## Technical Approach

This is step 5 of the [kitchen tree design](../../superpowers/specs/2027-01-01-kitchen-tree-design.md). Start from `main` with phase 1 **and step 4, one pane per task,** merged. Step 4 has a plan of its own, and is not part of this contract. If a task's next leg still opens in a second pane, step 4 is missing: stop.

Phase 1 left a plan file that can hold several repos, a task that names its repo, and a rule that refuses more than one repo. This phase deletes that rule, and mends what still reads git once for the whole plan.

A task stays what it is: one branch in one repo, with one worktree and one PR. So its phases, `start`, `launch`, `settle` and `finish` keep their rules. A ticket over several repos is a plan with a task in each, and every task is started, shown and finished on its own. Two tasks can have the same branch name in two repos.

Names such as `repoOf`, `describeRepo` and `worktreeName` come from phase 1. Read `src/home.ts`, `src/session-plan.ts`, `src/repos.ts` and `src/launch.ts` first, because their final form may differ from spec 1, and step 4 has changed how cooks are launched.

**Not in this phase**: `after`, groups and chefs (step 6 of the design), and dropped tasks, for which the design names no step. `validate` goes on refusing them.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **A task has one repo, and a plan can have tasks in several** — rejected: one task with a worktree and a PR in each repo. The user chose this with the kitchen tree design: each cook gets a branch of its own. Accepted cost: nothing in the plan says "this one change in two repos".
- **Each cook gets the other repos' main checkouts through claude's `--add-dir`** — rejected: only telling it the paths. Every read outside its folder would otherwise need an approval. The worktrees are inside those checkouts.
- **`/soyer:cook` uses the Soyer of its own tmux session, or the cook's own plan; without one, the only live Soyer that has the repo** — rejected: finding Soyer by repo alone.
- **The plan file got its shape in phase 1** — rejected: changing it now. So this phase must not change the file's shape or version.
- **The plan stores no host type** — rejected: a `host` field for each repo. `findPr` works it out from the repo's remotes, so one plan can have repos on GitHub and on GitLab.

## Feedback Strategy

**Inner-loop command**: `bun test tests/multi-repo.test.ts`

**Playground**: the test suite. The fixture's `addRepo(name)` already makes a second repo.

**Why this approach**: the risk is that two repos get mixed up, and real repos with the same branch name show that at once.

## File Changes

### New Files

| File Path                  | Purpose                                              |
| -------------------------- | ---------------------------------------------------- |
| `tests/multi-repo.test.ts` | A plan with tasks in two repos, from start to finish |
| `tests/cook-repo.test.ts`  | Which repo and which Soyer `/soyer:cook` uses        |

### Modified Files

| File Path                  | Changes                                                                       |
| -------------------------- | ----------------------------------------------------------------------------- |
| `src/contract.ts`          | Delete the rule of one repo per plan                                          |
| `src/state.ts`             | Branches and worktrees per repo; a repo that can't be read                    |
| `src/progress.ts`          | The same for the board                                                        |
| `src/plan.ts`              | Looks for a task's worktree in its own repo                                   |
| `src/overlap.ts`           | Compares only tasks of the same repo                                          |
| `src/launch.ts`            | `--add-dir` for the other repos, and what the brief says about them           |
| `src/lead.ts`              | The same for a lead's brief                                                   |
| `src/cook.ts`              | The repo of the new task, and adding it to the plan                           |
| `src/order.ts`             | Works out the repo, and saves it with the order                               |
| `src/orchestrator.ts`      | Adds the current repo to a plan that has others                               |
| `src/prereqs.ts`           | Checks `gh` or `glab` for each repo, and gives each warning once              |
| `src/render.ts`            | Shows each task's repo if the plan has several; Soyer's brief                 |
| `src/render-board.ts`      | The same on the board                                                         |
| `src/popup.ts`             | Passes the repos through                                                      |
| `README.md`                | Several repos, adding one, `/soyer:cook`                                      |
| `tests/helpers/fixture.ts` | `addWorktree` for a given repo; `setPr` and `setMr` for a given repo          |
| `tests/contract.test.ts`   | The rule of one repo is gone                                                  |
| `tests/plan-lookup.test.ts` | `/soyer:soyer` in another repo now adds it                                   |
| `tests/overlap.test.ts`    | The same file name in two repos is no overlap                                 |

## Implementation Details

### 1. Reading several repos

**Pattern to follow**: `deriveState` in `src/state.ts` and `readProgress` in `src/progress.ts`.

Read branches and worktrees once for each repo that the tasks use, and hand each task those of its own repo. PRs are already looked up once per task, in its repo. `Progress.git` becomes a map by repo name, and `planView` and `refreshProgress` take the entry of the task's repo.

If a repo can't be read, for example because its folder was moved, only its tasks fail. In `deriveState` they get the phase `worktree-missing`, their PR is unknown, and a warning names the repo and its path. On the board, the problem names the repo. The rest of the plan must still show, and its tasks can still be started and finished.

`overlapWarnings` compares only tasks with the same `repo`. `src/across-plans.ts` already compares repos by path.

**Feedback loop**:

- **Playground**: `tests/multi-repo.test.ts`.
- **Experiment**: the same branch name in two repos, in each pair of {not started, active, merged}; `finish` for one of them while the other's cook works; a second repo whose folder is deleted.
- **Check command**: `bun test tests/multi-repo.test.ts`

### 2. Reading the rest of the ticket

If the plan has several repos, a cook gets one `--add-dir <main checkout>` for each repo but its own, in `options`. A lead gets the same, because it reviews the work. Leave out a folder that is gone.

The option takes several values, so the next argument must be another option or `--`. `bin/worker.sh` already puts one of them there; cover it with a test on the recorded arguments.

`renderBrief` and `renderLeadBrief` add, only if the plan has several repos: which repo this task is in, and each other repo's name and path, with `Its worktrees are in .worktrees/. Read there if you need to, but change nothing.`

**Feedback loop**:

- **Playground**: `tests/multi-repo.test.ts`, reading what the stand-in claude recorded.
- **Experiment**: plans with one, two and three repos; a leg with and without a model; a leg whose prompt is a slash command; a lead.
- **Check command**: `bun test tests/multi-repo.test.ts -t add-dir`

### 3. Repos of a plan

- `/soyer:soyer` in a repo that the plan doesn't have adds it, and says so. This replaces phase 1's warning.
- `apply` adds repos by name, as in phase 1.
- Soyer's brief lists each repo's name and path, and says that a task names one repo, and that work in several repos needs a task in each.
- With one repo in the plan, status and board look exactly as before. With several, each task shows its repo beside its PR, such as `api, PR #12 open`. Shorten that where the board already shortens lines.
- The warnings about `gh` and `glab` are worked out for each repo of the plan, and the same warning is given once.

### 4. `/soyer:cook`

Soyer is found as in phase 1. The repo is then:

| Folder where it is typed                    | Repo of the new task                            |
| ------------------------------------------- | ----------------------------------------------- |
| In a repo of the plan, or its worktree      | That one                                        |
| In another repo                             | That one, added to the plan under `repoName`    |
| Not in a repo, the plan has one             | That one                                        |
| Not in a repo, the plan has several or none | Refuse, and name the plan's repos               |

Save the repo's path in the order, because the folder may differ when Claude makes the `cook` call. Add the repo to the plan in the same locked change as the task, so that a refused cook adds nothing. A command after `<` runs in that repo.

`refuseName`, `freshBase` and `findPr` all take the repo of the new task. A branch that a task has in another repo is free here. The id then gets the repo's name added, as phase 1 says: `feat-login` in `api`, and `feat-login-web` in `web`.

**Feedback loop**:

- **Playground**: `tests/cook-repo.test.ts`.
- **Experiment**: each row above; typed in a cook's worktree in the second repo; typed in a session without a Soyer with one and with two live Soyers that have the repo; a branch name that a task has in another repo of the plan.
- **Check command**: `bun test tests/cook-repo.test.ts`

## Testing Requirements

| Test File                  | Coverage                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `tests/multi-repo.test.ts` | Two tasks with the same branch name in two repos start, show and finish on their own, each with its own worktree, check folder and PR |
| `tests/multi-repo.test.ts` | `--add-dir` and the brief; a repo that is gone; one repo on GitHub and one on GitLab; a plan file saved by phase 1  |
| `tests/cook-repo.test.ts`  | Section 4, and the criterion on sessions without a Soyer                                                            |
| Existing tests             | Status, board and briefs of a plan with one repo are unchanged. Don't edit their expected text                      |

The stand-ins for `gh` and `glab` answer by branch name only, so the same branch in two repos would get the same PR. Let them look at the folder that they run in as well.

### Manual Testing

- [ ] With real claude sessions in a scratch tmux server: a plan with two tasks in two scratch repos. The second task's cook reads a file in the first task's worktree without asking for approval.

## Failure Modes

| Component   | Failure Mode                 | Trigger                                     | Impact                                   | Mitigation                                                          |
| ----------- | ---------------------------- | ------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------- |
| State       | Repo moved on disk           | The user moves a checkout                   | Its tasks can't be read                  | Warn with the path; the rest of the plan works                      |
| `--add-dir` | Takes the prompt as a folder | No option follows it                        | The cook starts without its brief        | Test the recorded arguments                                         |
| `--add-dir` | A repo is missing            | The repo joined the plan after the launch   | That cook has to ask before it reads there | Accepted. Its next launch has it                                  |
| `--add-dir` | A cook changes another repo  | It ignores its brief                        | Work outside its branch                  | Accepted. The brief forbids it, and the other repo's git shows it   |

## Validation Commands

```bash
bun test tests/multi-repo.test.ts
bun test tests/cook-repo.test.ts
bun run check
```

## Rollout Considerations

- One PR, titled `feat: let a plan span several repos`.
- Plans made with phase 1's release must load unchanged. Keep one such file as a test fixture.
- **Rollback plan**: the previous version refuses plans with several repos, with a clear message, and works with the others.
