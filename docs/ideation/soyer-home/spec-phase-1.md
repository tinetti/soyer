# Implementation Spec: Soyer Home - Phase 1: Plans by session in ~/.soyer

**Contract**: ./contract.md
**Estimated Effort**: XL

## Technical Approach

This is step 3 of the [kitchen tree design](../../superpowers/specs/2027-01-01-kitchen-tree-design.md), whose section "The plan" gives the shape of the plan file. Start from `main` with step 2 merged, [the rename of effort to task](../../superpowers/plans/2027-01-01-rename-effort-to-task.md). This spec uses the names that the rename gives: a task is a branch with its worktree, and an order is a saved `/soyer:cook` request. If `src/order.ts` does not exist, the rename is not merged yet: stop.

Today one string, `root` (the main checkout's path), is the state folder, the folder where git and gh run, and Soyer's identity (`@soyer_root`). This phase splits it in two:

- **Plan id**: a random UUID. It is the identity: in tmux marks, in the environment of cooks, and in the arguments of background processes. It never changes.
- **Repo path**: where git, gh, glab and worktrees are. It is read from the plan, never from an identity.

A plan's folder is `~/.soyer/<session name>/`. It can be renamed at any time, so **no process keeps a folder path between two uses**. Each use calls `planDir(id)`, which finds the folder that holds that id.

Do the work in this order, keeping the suite green after each step:

1. Isolate the tests (own `HOME`, a session name that is not a number).
2. Add `src/home.ts` and move every `join(root, ".soyer", ...)` to it.
3. Change the plan file to version 3, with task ids of their own.
4. Replace the identity marks, and how commands and hooks find their plan.
5. Renames, then clashes across plans, then how `/soyer:cook` finds its Soyer.

There is no migration. `<repo>/.soyer/` and `~/.config/soyer/` are ignored. Do not add code that recognizes them, and remove the rename's own message about plans from an older version: no such plan can be in `~/.soyer/`.

**Not in this phase**, and with plans of their own: one pane per task (step 4 of the design), `after`, groups and chefs (step 6), and dropped tasks, for which the design names no step. Until then, a later leg still opens in a pane of its own, and a task can still have a lead. Several repos in one plan are [phase 2](./spec-phase-2.md).

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **A plan belongs to a tmux session, in `~/.soyer/<session name>/`** — rejected: a name the user chooses, or a folder per repo and name. The user chose to always use the session name.
- **The folder follows a session rename at the next Soyer command or hook** — rejected: a tmux `session-renamed` hook, keeping the first name, or a rename command. Nothing has to be installed in tmux. Accepted gap: a rename followed by a tmux restart before Soyer runs leaves the plan under the old name.
- **Each plan has a fixed random id, which marks the session and its panes** — rejected: marking panes with the session name or folder path, which a rename would make wrong.
- **A session whose name is only a number has to be named first** — rejected: using 0, 1 and so on. tmux reuses them.
- **All state moves out of the repo, settings included** — rejected: `.soyer/` in the main checkout.
- **One Soyer per tmux session, and any number per repo** — rejected: one per project. That rule protected a plan from two writers, and the plan no longer belongs to the project.
- **The plan file gets the shape of the kitchen tree design in phase 1. Phase 1 accepts one repo only, and refuses groups, `after` and `dropped` until they work** — rejected: adding those fields when they are needed. Plans made after this release keep working in the next ones, and no field is accepted that does nothing.
- **A task has one repo, and an id of its own** — rejected: an id made from the branch. A ticket often uses one branch name in several repos.
- **The plan stores no host type** — rejected: a `host` field for each repo. The code works out GitHub or GitLab from the repo's remotes (`findPr` in `src/github.ts`).
- **`/soyer:cook` uses the Soyer of its own tmux session, or the cook's own plan. Without one, it uses the only live Soyer that has the repo in its plan, and refuses if there are several** — rejected: finding Soyer by repo alone.
- **Waits, checks, hooks and the board look up the folder by plan id at each use** — rejected: passing them its path once.
- **One lock in `~/.soyer/` covers checking for a clash and saving the plan** — rejected: only a lock per plan.
- **Start afresh, without migration** — rejected: moving the current plan by hand.

## Feedback Strategy

**Inner-loop command**: `bun test tests/home.test.ts tests/plan-lookup.test.ts`

**Playground**: the test suite. `createFixture` starts a private tmux server, a real git repo and stand-ins for `gh`, `glab` and `claude`.

**Why this approach**: every behaviour here is about tmux sessions, files and processes, and the fixture runs all three for real in seconds.

Never try this out in the user's own tmux server. A live Soyer runs there.

## File Changes

### New Files

| File Path                   | Purpose                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| `src/home.ts`               | `~/.soyer/`: folder names, finding, creating and renaming plans, the lock                  |
| `src/session-plan.ts`       | Which plan a session, pane or caller belongs to, and following renames                     |
| `src/repos.ts`              | Describing a repo for the plan (name and path), and finding live plans that have a repo    |
| `src/across-plans.ts`       | Branch clashes and shared files between plans                                             |
| `tests/home.test.ts`        | Where everything is written                                                               |
| `tests/plan-lookup.test.ts` | Which plan `/soyer:soyer` opens, and folder names                                         |
| `tests/rename.test.ts`      | Renamed sessions                                                                          |
| `tests/two-soyers.test.ts`  | Two Soyers on one repo                                                                    |
| `tests/across-plans.test.ts`| Clashes and warnings between plans                                                        |

### Modified Files

| File Path                    | Changes                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `tests/helpers/fixture.ts`   | Own `HOME`; session `main` instead of `0`; `contractPath`, `writeContract` and `addWorktree` for the new layout; `close()` by plan id |
| `src/contract.ts`            | Version 3 and its shape; remove `locate` and `refuseTracked`; the lock moves to `home.ts`                      |
| `src/names.ts`               | `taskId(branch)` becomes `worktreeName(branch)`; a new id for a `/soyer:cook` task                             |
| `src/git.ts`                 | Remove `trackedDotPaths`, which nothing uses any more                                                          |
| `src/prereqs.ts`             | The check for tools apart from the check of `gh` or `glab`, which needs the plan's repo                        |
| `src/tmux.ts`                | `root` marks become `plan`; add the session's mark and `windowPlan`                                            |
| `src/orchestrator.ts`        | Take over a session's plan; the rival rule                                                                     |
| `src/cli.ts`                 | `place()` returns the caller's plan; `settle` arguments; `apply` prepares repos                                |
| `src/launch.ts`              | Plan id for state and marks, repo path for git; `SOYER_PLAN`; the worktree's folder from the branch            |
| `src/state.ts`               | Plan id in, repo path from the plan; `findWorktree` by the branch's folder                                     |
| `src/finish.ts`              | Same split                                                                                                     |
| `src/cook.ts`                | Same split; the new plan shape; the task's id; clash errors                                                    |
| `src/order.ts`               | Same split; `findSoyer` without a repo path                                                                    |
| `src/wait.ts`                | Plan id; folder looked up at each use                                                                          |
| `src/settle.ts`              | Plan id in `Job` and arguments                                                                                 |
| `src/lead.ts`                | Plan id; wording                                                                                               |
| `src/events.ts`              | Folder from `planDir`                                                                                          |
| `src/progress.ts`            | Folder from `planDir`; repo path from the plan                                                                 |
| `src/settings.ts`            | `~/.soyer/settings.json`                                                                                       |
| `src/cooks.ts`               | Plan id instead of root; names of other plans                                                                  |
| `src/layout.ts`              | `TaskKey` is `{ plan, id }`                                                                                    |
| `src/organize.ts`            | Group by plan                                                                                                  |
| `src/plan.ts`                | Plan id instead of root                                                                                        |
| `src/board.ts`               | Plan id instead of root                                                                                        |
| `src/board-setup.ts`         | `@soyer_board_root` becomes `@soyer_board_plan`                                                                |
| `src/count.ts`               | Same                                                                                                           |
| `src/popup.ts`               | Same; title; shortening of paths in errors                                                                     |
| `src/render.ts`              | Titles and wording by plan name; lists the plan's repo; the plan's shape in Soyer's brief                      |
| `src/hooks/input.ts`         | `orchestratedRoot` becomes `orchestratedPlan`                                                                  |
| `src/hooks/cook.ts`          | Which plan a session belongs to                                                                                |
| `src/hooks/prompt-submit.ts` | Title from the plan's name                                                                                     |
| `src/hooks/session-start.ts` | Plan id instead of root                                                                                        |
| `src/hooks/worker-state.ts`  | `SOYER_PLAN` instead of `SOYER_ROOT`                                                                           |
| `commands/soyer.md`          | Description and the new refusals                                                                               |
| `commands/cook.md`           | Only if its wording names the project's Soyer                                                                  |
| `README.md`                  | Location, one Soyer per tmux session, renames, `/soyer:cook`, settings, commands that need no git repo, Safety |
| `eslint.config.js`           | Drop the `.soyer` entry if nothing needs it                                                                    |
| `tests/*.test.ts`            | Every test that names `.soyer`, `@soyer_root`, `SOYER_ROOT`, `XDG_CONFIG_HOME` or session `0`                  |

## Implementation Details

### 1. Test isolation (first)

**Overview**: With state in the home folder, an unchanged fixture would write next to the user's live plans.

**Implementation steps**:

1. In `createFixture`, create `join(root, "home")` and set `HOME` to it **before** the tmux server starts, because `count` and `board` run with the server's environment. Bun's `homedir()` follows `HOME` (checked). Remove `XDG_CONFIG_HOME`.
2. Name the main session `main`. Update `mainSession`.
3. `contractPath` becomes `~/.soyer/main/contract.json` in the fixture's home. `writeContract` also writes the plan's `id` file, with a fixed id that the fixture exposes as `planId`, and marks the session.
4. `close()` finds leaked checks by `pkill -f <fixture root>`. Their arguments will name a plan id instead, so also run it for every id in the fixture's `.soyer/*/id`, before deleting the folder. Use a different id per fixture, or parallel tests would kill each other's checks.
5. Add a test to `tests/fixture.test.ts`: in a fixture, `homedir()` and the tmux server's `HOME` are both inside the fixture's root.

### 2. `src/home.ts`

**Overview**: The only module that knows `~/.soyer/`.

```typescript
export const home = (): string => join(homedir(), ".soyer");

/** The folder name for a tmux session: NFC, with %, / and a leading dot percent-encoded. */
export function folderName(session: string): string;

/** The folder of the plan with this id, wherever it is now. Throws if there is none. */
export function planDir(id: string): string;
export const planFile = (id: string, ...path: string[]): string => join(planDir(id), ...path);
/** The plan's name for people: its folder's name, decoded. */
export function planName(id: string): string;

/** Every plan, including those without a session. Ignores settings.json, the lock and unfinished folders. */
export function plans(): { id: string; dir: string; name: string }[];

/** The plan whose folder is for this session name, compared without case. */
export function planNamed(session: string): { id: string; dir: string; name: string } | undefined;

/** Creates the folder with its id and an empty plan in one step. */
export function createPlan(session: string): string;

/** Runs something while no other process changes a plan or a folder name. */
export function withLock<T>(act: () => Promise<T> | T, waitMs?: number): Promise<T>;
```

**Key decisions**:

- The id is in its own file, `<folder>/id`, so a plan whose `contract.json` is broken is still found and its error can name the file.
- `createPlan` writes to `~/.soyer/.new-<uuid>/` and renames that, so nobody sees a half-made plan. `plans()` skips names that begin with a dot.
- The lock is `~/.soyer/.lock`, with the code of today's `takeLock`. It replaces `contract.json.lock`, because a lock inside a folder would move with a rename and never be released. `update`, `addTask`, `replaceCheck`, `createPlan` and renames all take it.
- Nothing may take the lock while holding it. Keep inner functions lock-free and lock only at the exported ones.
- `planDir` and a following write are two steps, and a rename can come between them. In `writeEvent`, `releaseWait` and the wait's pid file, retry once after `ENOENT`, because losing news is the one harm that doesn't correct itself.
- Keep the rule in `events.ts`, `progress.ts` and `order.ts` that subfolders are made without `recursive`: a deleted plan must not come back as an empty folder.

**Feedback loop**:

- **Playground**: `tests/home.test.ts`, calling the module in a fixture.
- **Experiment**: names `work`, `team/api`, `.hidden`, `50%`, `Work` next to `work`, `café` in both Unicode forms; a folder without an `id`; a broken `contract.json`; two processes creating the same plan at once.
- **Check command**: `bun test tests/home.test.ts`

### 3. The plan file

```typescript
export interface Repo {
  /** The main checkout, as an absolute path without links. */
  path: string;
}

export interface Task {
  /** Kebab-case, such as "pagination"; also the window's name. */
  id: string;
  /** A name in the plan's repos. */
  repo: string;
  branch: string;
  goal: string;
  /** Planned paths in its repo; a trailing slash means a whole directory. */
  files: string[];
  /** At least one. A leg is as now. */
  legs: Leg[];
}

export interface Contract {
  version: 3;
  repos: Record<string, Repo>;
  goal: string;
  /** Empty until groups work. */
  groups: [];
  tasks: Task[];
  decisions: Decision[];
  note?: Note;
}
```

**Key decisions**:

- `project` goes. The plan's name takes its place wherever it was shown.
- `repos` may be empty: a Soyer started outside a repo has none until the user names one. Then tasks can't exist either, because each needs a repo.
- `validate` refuses:
  - a task whose `repo` is not in `repos`, two repos with the same path, and a repo name that is not `/^[A-Za-z0-9][A-Za-z0-9._-]*$/`;
  - a task id that is not kebab-case, by the same rule as a leg's id, or that is there twice;
  - two tasks in one repo whose branches have the same worktree folder, compared without case;
  - **more than one repo**: `this version of Soyer handles one repo per plan`. Keep that rule in one line of its own, because phase 2 deletes it;
  - a `groups` list that is not empty, and a task with `group`, `after` or `dropped`: `this version of Soyer has no <field> yet`. They are fields of the design that a later step makes work. Until then, accepting one would promise something that does not happen.
- `apply` accepts `repos: { <name>: { path } }` and merges by name. Before `update`, the CLI calls `describeRepo` for each, which turns any path in the repo into its main checkout. It refuses to change the path of a repo that a task uses.
- A decision can name a task, as now. Naming a group comes with groups.
- `apply` still replaces a task by id, and refuses to change the `branch` or `repo` of one that exists. Its worktree and PR belong to them.

**The id of a task is its own.** Today `taskId(branch)` is both the id and the name of the worktree's folder. Split the two:

| What                                                                    | Comes from                                                            |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Window, labels, session names, marks, briefs, handoffs, events, results | The task's id                                                         |
| Worktree                                                                | `<repo>/.worktrees/<branch with dashes>`, as today: `worktreeName(branch)` |

`worktreePath` and `findWorktree` must use the branch. A task `pagination` on `feat/PROJ-412` has its worktree in `.worktrees/feat-PROJ-412`.

`/soyer:cook` makes the id from the branch: lower case, with a dash for everything that kebab-case does not allow, so `feat/login` still gives `feat-login`. If another task has that id, add the repo's name, and then `-2` and so on. If nothing is left of the branch's name, begin with `task`.

`taskTaking`, which finds the task that keeps a new one from using a branch, compares only tasks of the same repo: the same worktree folder without case, or `clashes`. It no longer looks at ids.

```typescript
/** src/repos.ts. Throws if the path is in no git repo. */
export function describeRepo(path: string): Promise<Repo>;
/** A name for a repo that the plan doesn't have yet: its folder's name, with -2 and so on if taken. */
export function repoName(contract: Contract, path: string): string;
/** The main checkout of a task's repo. */
export function repoOf(contract: Contract, task: Task): string;
```

`repoName` has to give a valid name: put a dash for each character that the rule above refuses.

**GitHub or GitLab** is not in the plan. `findPr(repoPath, branch)` works it out from the repo's remotes at each use, and nothing in `src/github.ts` or `src/gitlab.ts` changes. `checkPrereqs` also looks at the remotes, but of the folder where Soyer starts, which may now be another repo or none. Split it: the missing tools first, as today, and the warnings about `gh` or `glab` once the plan is open, for the plan's repo. Without a repo there are none.

The brief in `render.ts` has to describe the new shape wherever it explains `apply` to Claude: `repos`, a task's `repo`, and an id that is no longer the branch with dashes. It must not offer groups, `after` or `dropped`.

**Feedback loop**:

- **Playground**: `tests/contract.test.ts`, and `tests/cook-states.test.ts` for the ids of `/soyer:cook`.
- **Experiment**: each refusal above; a task whose id differs from its branch, through start, settle and finish; the branches `feat/a-b` and `feat-a/b`; `/soyer:cook --name Feat/Login_2` and a second task that would get the same id.
- **Check command**: `bun test tests/contract.test.ts tests/cook-states.test.ts`

### 4. Marks and finding the plan

**Marks** (`src/tmux.ts`):

| Old                    | New                       | On      |
| ---------------------- | ------------------------- | ------- |
| `@soyer_root`          | `@soyer_plan`             | pane    |
| `@soyer_window_root`   | `@soyer_window_plan`      | window  |
| `@soyer_board_root`    | `@soyer_board_plan`       | session |
| none                   | `@soyer_session_plan`     | session |

**The names must differ.** In a tmux format, a pane without an option of its own reads the one of its window or session (checked on 3.6b). If the session's mark were also called `@soyer_plan`, every pane opened by hand would look like one of Soyer's.

`SOYER_ROOT` becomes `SOYER_PLAN`. `ROLE_TAGS` becomes `["role", "plan", "orchestrator"]`. `@soyer_task` and `@soyer_window_task` stay as the rename made them.

**`src/session-plan.ts`**:

```typescript
/** The plan of whoever runs this command, after following a rename. Throws with what to do. */
export function callersPlan(): Promise<string>;
/** Renames the folders of sessions that were renamed. Returns a warning for each that it could not. */
export function followRenames(panes: Pane[]): Promise<string[]>;
```

`callersPlan`, used by every CLI command except `orchestrator`, `cook`, `config`, `organize` and the internal ones. `order` and `cook` find the plan as section 7 says. `config` needs no plan. `organize` finds Soyer in its tmux session, as today, and only calls `followRenames` first. The others:

1. The pane's own `@soyer_plan`: launched cooks, leads and Soyer, also after their pane was moved to another session.
2. The session's `@soyer_session_plan`, if its folder still exists.
3. The plan named after the session, so that `status` works after a tmux restart.
4. Otherwise: `this tmux session has no plan. Run /soyer:soyer in it first`. Outside tmux: `not inside tmux`.

The commands still get `from=<folder>` from `COMMAND`. Only `orchestrator` and `/soyer:cook` use it, because the plan no longer depends on a folder. Never use the process's own folder: bun runs in the plugin's.

A pane can be in several sessions if they are grouped. Use the first that has a mark.

**`/soyer:soyer`** (`takeOver`): call `followRenames` first, then:

| Session's mark              | Folder with the session's name                     | What happens                                                                                     |
| --------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Any, and the name is digits, without a mark | –                                  | Refuse, change nothing: `name this tmux session first, with tmux rename-session <name>`           |
| Set, its folder exists      | Any                                                | Open the marked plan                                                                             |
| Set, its folder is deleted  | Treated as no mark                                 | As below                                                                                         |
| None                        | None                                               | Create it                                                                                        |
| None                        | Exists, not marked on a live session               | Open it. This is the case after a tmux restart                                                   |
| None                        | Exists, marked on another live session             | That session was renamed but its folder couldn't follow. Refuse, and name both sessions          |
| None                        | Exists, but differs in upper and lower case        | Refuse, and name the existing one. On macOS both would be one folder                             |

Then set `@soyer_session_plan` in the same tmux call as the role.

The repo of the current folder:

| Plan's repos       | Current folder                | What happens                                                                                              |
| ------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| None               | In a repo                     | Add it                                                                                                    |
| None               | Not in a repo                 | Go on. The brief says that the plan has no repo yet, and how to add one                                   |
| Has this repo      | In it                         | Nothing to do                                                                                             |
| Has another repo   | In a repo that is not in it   | Go on with the plan as it is, and warn that it is for the other repo                                      |
| Has a repo         | Not in a repo                 | Nothing to do                                                                                             |

**Rivals**: `findRivals` keeps both halves with the plan instead of the root: another Soyer in this tmux session, or another pane that is Soyer of the same plan. The second still happens when a pane is moved to another session. **Nothing compares repos any more.**

**Hooks**:

- `orchestratedPlan` (`hooks/input.ts`): the same claude (same pid) is always briefed again, wherever its folder is. Another claude that starts in the pane inherits the role unless its folder is in a git repo that the plan doesn't have.
- `hooks/cook.ts`: the condition for `endRole` is the opposite of that rule. Put the rule in one function and use it in both, or the two will disagree.
- `follows`, for a resumed conversation outside a marked session: the only plan with a live Soyer that has the folder's repo, or empty. Share this with `/soyer:cook`, below.
- `prompt-submit.ts`: the title is `Soyer (<plan name>)`. For a takeover prompt the plan may not exist yet, so use the session's name, and give no title if the takeover will be refused.

**Feedback loop**:

- **Playground**: `tests/plan-lookup.test.ts`, with one test per row of both tables.
- **Experiment**: kill the tmux server and start it again with the same session name; move Soyer's pane to another session with `join-pane`; `/clear` in Soyer after `cd` to a folder outside any repo; a hand-opened claude in the same session.
- **Check command**: `bun test tests/plan-lookup.test.ts`

### 5. Following a rename

`followRenames` runs in `callersPlan`, `takeOver`, `organize` and the hooks of Soyer's own pane (`SessionStart`, `UserPromptSubmit`). It costs one comparison when nothing changed, and takes the lock only if something did.

For each live session whose mark has a folder with another name than `folderName(session)`:

| New name                                                   | What happens                                                          |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| Free                                                       | Rename the folder                                                     |
| Its own folder, only upper and lower case differ           | Rename the folder                                                     |
| Taken by a plan whose session was also renamed away        | Move that one first, then this one. Repeat until nothing moves        |
| Taken by any other plan                                    | Leave it. Warn with both folders; the marks still lead to the right plan |
| Only digits                                                | Leave it, and warn                                                    |

Two sessions that swapped names are the fourth row. That is acceptable: both keep working, and both are warned.

Read the sessions again after taking the lock, because another process may have renamed the folders meanwhile.

The wait (`src/wait.ts`) keeps its pid in the plan's folder and compares it at each look. It must call `planFile(plan, "wait.pid")` at each use, or a rename looks like `a newer wait took over`.

**Feedback loop**:

- **Playground**: `tests/rename.test.ts`, with a launched cook and a running `wait`.
- **Experiment**: rename, run `status`, then let the cook stop and see the wait print it; rename to a taken name, to digits, to another case; rename A to B and create a new A before any command runs, then `/soyer:soyer` in the new A.
- **Check command**: `bun test tests/rename.test.ts`

### 6. Clashes across plans

```typescript
/** src/across-plans.ts. Tasks of other plans in the same repo that keep a branch from being used. */
export function branchTaken(plan: string, repo: string, branch: string): Promise<{ plan: string; dir: string; task: string } | null>;
/** One line for each other plan's unfinished task that lists the same files in the same repo. */
export function overlapAcross(plan: string, task: Task): Promise<string[]>;
```

Repos are the same if their paths are. Branches clash as they do inside a plan (`taskTaking`, section 3).

A task of another plan is **unfinished** if it has a worktree, or if its branch doesn't exist yet, because then it is planned but not started. A branch without a worktree is what `finish` leaves behind, so it blocks nothing. This needs only git, not GitHub.

- `branchTaken` runs inside the lock, in `addTask` and in `update` for each task that is new. Only if a branch clashes by name does it run git, so a normal save stays fast.
- The refusal names the other plan, its task and its folder, and says to finish the task there, or delete the folder if the plan is no longer used.
- `/soyer:cook` turns it into `nameTaken`, like today's `TakenError`.
- `overlapAcross` is added to the warnings of `prepareWorktree`.
- Another plan that can't be read is skipped with a warning. It must not stop this one.

**Feedback loop**:

- **Playground**: `tests/across-plans.test.ts` with two plans on one repo.
- **Experiment**: the other task not started, started, finished, and its worktree deleted by hand; the same branch in different repos; both plans saving the same branch in parallel, 10 times; a broken plan next to them.
- **Check command**: `bun test tests/across-plans.test.ts`

### 7. `/soyer:cook`

`findSoyer(cwd)` in `src/order.ts` returns the plan as well:

| Where it is typed                                      | Soyer                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| A pane with its own plan                               | That plan's, if it is live                                                                |
| A session with a live Soyer                            | That one                                                                                  |
| Anywhere else, one live Soyer has the folder's repo    | That one                                                                                  |
| Anywhere else, several have it                         | Refuse, and list each plan's name and pane                                                |
| Anywhere else, none has it                             | Refuse as today                                                                           |

In this phase, the cook works in the plan's one repo, also if the folder is in no repo. If the folder is in another repo, refuse: `this Soyer's plan is for <repo>`. If the plan has no repo yet, refuse, and say to add one in Soyer's pane.

The later `cook <order id>` call must use the plan that the order was saved in, so find the order by its id in all plans instead of working the plan out again.

## Testing Requirements

| Test File                    | Coverage                                                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/home.test.ts`         | A full run (soyer, apply, start, launch, wait, settle, `/soyer:cook` with `--handoff`, popup refresh, config, finish) writes only under `~/.soyer/`; the repo has no `.soyer` |
| `tests/plan-lookup.test.ts`  | Every row of the tables in section 4                                                                                                                            |
| `tests/rename.test.ts`       | Every row of the table in section 5, and the wait                                                                                                               |
| `tests/two-soyers.test.ts`   | Two sessions, one repo: both alive; separate status, wait, news and count; `finish` and a replacement in one leave the other's cooks, wait and marks as they were |
| `tests/across-plans.test.ts` | Section 6                                                                                                                                                       |
| `tests/contract.test.ts`     | Section 3: the shape, each refusal, and ids                                                                                                                     |
| Existing tests               | Adapted. Tests for "one Soyer per project" now expect two to coexist. Tests for a tracked contract (in `contract`, `promote` and `status`) and for a plan of an older version are deleted along with the code. `tests/wording.test.ts` must still pass |

### Manual Testing

- [ ] In a scratch tmux server (`tmux -L scratch`) with `HOME` set to a temporary folder: `/soyer:soyer`, rename the session, `/soyer:status`, open the board.

## Failure Modes

| Component       | Failure Mode                     | Trigger                                                   | Impact                                                    | Mitigation                                                                   |
| --------------- | -------------------------------- | --------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `planDir`       | Folder moves between find and use | Rename during a write                                     | A lost event                                              | Retry once after `ENOENT`                                                    |
| `planDir`       | Plan deleted by hand while live  | User deletes the folder                                   | Commands fail                                             | The error names the id's last use: run `/soyer:soyer` to begin a new plan    |
| Plan ids        | Two folders with one id          | User copies a folder                                      | Commands could use either                                 | `plans()` throws and names both folders                                      |
| Lock            | Left behind                      | Process killed while holding it                           | Saves fail after 5 s                                      | The existing message that says which file to delete                          |
| Lookup          | Plan under its old name          | Rename, then a tmux restart before Soyer runs             | `/soyer:soyer` begins an empty plan                       | Accepted. When it creates a plan and others have this repo, the brief lists them |
| Marks           | Two tmux servers                 | The same session name on both                             | Two Soyers on one plan                                    | Accepted, as today: a Soyer on another server can't be seen                  |
| Hooks           | Old cooks after the update       | Cooks launched by 0.7 still run                           | Their hooks find no `SOYER_TASK` or `SOYER_PLAN`, and do nothing | Accepted. Finish them before updating; say so in the release notes           |
| Safety          | Check commands from a clone      | No longer possible: plans are never read from a repo      | –                                                         | The refusal of tracked contracts is removed with its tests                   |

## Validation Commands

```bash
bun test tests/two-soyers.test.ts
bun test tests/across-plans.test.ts
bun test tests/home.test.ts
bun test tests/rename.test.ts
bun test tests/plan-lookup.test.ts
bun test tests/contract.test.ts
bun run check
grep -rn '"\.soyer"' src   # only src/home.ts
grep -rnE 'SOYER_ROOT|@soyer_(window_|board_)?root' src tests   # nothing
```

## Rollout Considerations

- One PR, titled `feat: keep plans in ~/.soyer, one per tmux session`.
- Release it together with the rename, as the rename's plan says: each of them changes the plan file, and together they cost users one fresh start instead of two.
- PR description: finish running cooks first; plans and settings start afresh; `.soyer/` and `~/.config/soyer/` can be deleted by hand.
- **Rollback plan**: install the previous version. It still has its `.soyer/` folder, because nothing touched it.
