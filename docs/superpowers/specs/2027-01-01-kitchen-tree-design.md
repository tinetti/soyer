# The kitchen tree: Soyer, chefs and cooks

Status: draft, waiting for the user's approval. "My call" marks what Claude decided and the user has not confirmed.

## Intent

At work, the user has one iTerm tab and one tmux session per Jira ticket. A ticket can need several tasks, in one repo or several. Soyer should have the same shape:

```
Escoffier        everything, across tickets      (the next project, not this one)
└─ Soyer         one ticket = one tmux session = one plan
   └─ chef       a group of tasks = one window   (optional)
      └─ cook    one task = one branch, one worktree, one pane
```

Today a window holds one branch, and its panes are legs that take turns on it. In the new tree a window can hold several branches that are worked on side by side.

## Goals

1. A plan is one ticket, and belongs to one tmux session.
2. A task is one branch in one repo, with one worktree, one pull or merge request and one pane.
3. Tasks can be grouped. A group has one window, and a chef if the user wants one.
4. Tasks run side by side, unless the plan says that one waits for another.
5. A ticket over several repos is a plan with tasks in several repos.

**Non-goals:** Escoffier; opening iTerm tabs or reading Jira; watching reviews or pipelines; stacked branches; groups inside groups; moving old plans to the new format.

**It has failed if** a small ticket needs more ceremony than today (one task must still be one window with one cook), or if Soyer has to follow every cook of a group that has a chef.

## Words

| Word | Meaning | Before |
| --- | --- | --- |
| Soyer | Runs one ticket. Holds the plan | Soyer |
| group | Tasks that belong together | new |
| chef | Runs one group | lead, which ran one effort |
| task | One branch in one repo | effort |
| leg | An optional step of a task, in a fresh session | the same |
| cook | The Claude session that works on a task | the same, one per leg |

My call: "effort" becomes "task" everywhere, in the plan file, commands and code. The user says "task", and `effort` is also Claude's word for how much it reasons. What `src/task.ts` now calls a task, a saved `/soyer:cook` request, gets another name.

## The plan

The plan is stored as Soyer Home describes, in `~/.soyer/<session name>/contract.json`. Its shape changes to:

```typescript
interface Contract {
  version: 2;
  repos: Record<string, { path: string }>; // the main checkout
  goal: string;
  groups: Group[];
  tasks: Task[];
  decisions: Decision[]; // a decision can name a task or a group
  note?: Note;
}

interface Group {
  id: string; // kebab-case; also the window's name
  goal: string;
}

interface Task {
  id: string; // kebab-case, such as "pagination"
  repo: string; // a name in repos
  branch: string;
  goal: string;
  files: string[]; // planned paths in its repo
  group?: string;
  after?: string[]; // ids of tasks whose PRs must be merged first
  dropped?: string; // why it was given up
  legs: Leg[]; // at least one, as today
}
```

- **A task's id is its own, and no longer made from the branch.** A ticket often uses one branch name, such as `PROJ-412`, in several repos. My call.
- Ids of groups and tasks share one set of names, compared without case, because both name windows and `start` takes either.
- A branch can be used once per repo. Soyer Home's refusal of a branch that another plan uses stays.
- The worktree is `<repo>/.worktrees/<branch with dashes>`, as today.
- `validate` refuses an unknown repo, group or `after` id, and a circle in `after`.
- Whether a group has a chef is not stored. It is seen from tmux, as it is for leads today.

## Tasks and their cooks

**One pane per task.** When a leg is done, the next leg's cook starts in the same pane. Earlier legs no longer stack up beside it.

- The pane is reused once the earlier leg's check passes and its cook has exited or stopped. That includes a cook that stopped before its check passed, for example because CI was still running. Soyer then ends that Claude session and starts the next one. Anything typed there but not sent is lost.
- `launch` refuses while the cook is working, or shows a question or a permission prompt. This is new: today the next leg opens beside a cook that is asking something. My call.
- The earlier conversation stays available through `claude --resume` in the worktree. `launch` says so.
- If the user closed the pane, the next leg gets a new one.

**Waiting for another task.** `start` refuses a task until the PRs of all its `after` tasks are merged, and names those that are not. Merged, and not just done, because a new branch starts from the remote's default branch and would otherwise lack that work.

**Reading the rest of the ticket.** If the plan has several repos, each cook gets the other repos' main checkouts through claude's `--add-dir`. Their worktrees are inside. Its brief says to read there and change nothing. My call.

**Done.** A task is finished when its PR is merged, as today. `finish <task>` works on one task and its one worktree.

**Dropped.** Soyer can mark a task as dropped, with the reason, once the user agrees. It stays in the plan, can't be started or launched, and `finish` still cleans it up. A task that waits for a dropped one is refused until Soyer changes its `after`. My call: without this, one abandoned task would keep a ticket open for good.

The ticket is done when every task is finished or dropped, and Soyer then says so.

## Groups and chefs

| Plan | tmux |
| --- | --- |
| A task without a group | Its own window, named after the task |
| A group | One window, named after the group, with a pane for each started task |
| A group with a chef | The same window, and the chef's pane |

With a chef, the chef is large on the left and the cooks are stacked on the right. Without one, the cooks are tiled. My call:

```
┌ api ─────────────────────┬──────────────────┐
│ chef · waiting for cooks │ pagination       │
│                          │ leg 2 · working  │
│                          ├──────────────────┤
│                          │ ! rate-limit     │
│                          │ needs attention  │
└──────────────────────────┴──────────────────┘
```

**What a chef does.** It starts and launches the tasks of its group, side by side where `after` allows, reviews what its cooks commit, and talks to the user in its own pane.

| Command | Soyer | Chef |
| --- | --- | --- |
| `start <group> --chef` | Opens the chef | No |
| `start <group>` | Starts every task of the group that can start | Its own group |
| `start <task>`, `launch <task>` | Yes, unless the task's group has an open chef | Its own group |
| `finish <task>`, `apply` | Yes | No |

- A chef changes no files. It starts in the main checkout of its first task's repo, with `--add-dir` for the group's other repos, because it has no branch of its own.
- Soyer offers a chef for a group of two or more tasks, and the user decides. A group of one is allowed.
- **News.** A chef's wait covers the cooks of its group. Soyer's wait covers the chefs, and the tasks without an open chef. If a chef exits, Soyer runs the group and gets the news that the chef had not read. This is how leads work today, for a group instead of an effort.
- **Changes to the plan.** When Soyer adds, changes or drops a task in a group with an open chef, the chef's wait wakes it with that news. A started task can't be moved to another group. My call.
- **How a chef ends.** Finishing one task leaves the chef open, even if it is busy. The `finish` that cleans up the group's last task closes the chef too, and refuses while it is busy. Until every task is finished or dropped, the chef stays. My call.
- **The chef's states** are those of a lead. "Every task done" means that every leg of every task passes, leaving out dropped tasks.
- **Stuck on a merge.** If the only tasks left wait for PRs that are not merged, the chef needs attention, with the PRs it waits for. Nothing notices the merge by itself, so the user tells the chef to go on.

## What the user sees

```
Cooks:
- Soyer: pane %1 (PROJ-412)
  - api
    - chef: pane %4, waiting for its cooks
      - pagination: pane %5, leg 2 of 3, working
      - rate-limit: pane %6, needs attention
  - web-table: pane %8, working
  - opened by hand: pane %9 in window notes, open
```

- The list of efforts in status becomes a list of tasks, under their groups, with repo and PR. The board gets the same order.
- A task's pane label is `pagination · leg 2 build · working`. With one leg, the leg is left out.
- `/soyer:organize` has one window per group and one per task without a group.
- `/soyer:cook` adds a task without a group, in the repo where it is typed. Typed in a chef's pane, the task joins that group. Its id comes from the branch name, with the repo's name added if it is taken. My call.
- Two tasks that plan to touch the same files of one repo get today's warning. It matters more now that tasks run side by side.

## What changes in Soyer Home (PR #27)

| Part | Change |
| --- | --- |
| Phase 1, plans by session | Stays. The plan file gets the shape above, still limited to one repo, and refuses groups and `after` until they work |
| Phase 2, efforts over several repos | Much smaller: several repos per plan, one per task. Its combined phases, all-or-nothing `finish` and a repo per leg go |
| Phase 3, GitLab | Replaced by PR #30, if that is merged. The plan then stores no host type, because #30 works it out from the remote |
| Goal 4, "one effort can span several repos" | Becomes: one plan can |
| "Order between efforts" is out of scope | Comes back as `after` |

Its specs are amended after this design is approved, together with the session that writes them. Nothing in them has been changed yet.

## Order of work

Each step is a PR that leaves Soyer working:

1. Settle the open code PRs (#28 to #31) first, because step 2 touches nearly every file. **This design assumes that #28 is closed:** it lets an effort's window open in another tmux session, while here all windows of a ticket are in the ticket's session. The user has not decided this yet.
2. Rename effort to task. No change in behavior.
3. Plans by session: Soyer Home phase 1, amended.
4. One pane per task.
5. Several repos in one plan: Soyer Home phase 2, amended.
6. `after`, groups and chefs.

Plans made from step 3 on keep working in later steps.

## Approaches

1. **Regroup what exists (picked by the user).** An effort is already one branch with one worktree, so it becomes the task, and a group is a name that tasks share. Most code stays, and efforts over several repos are not needed. The cost: nothing in the plan says "this one change in two repos".
2. **Nested plans.** Each chef has a plan of its own. Chefs could change their tasks, but two levels of plan have to agree, also after a takeover or `/clear`.
3. **Soyer Home as written, with a layer on top.** One effort spans repos under one branch name. It cannot give each cook its own branch, which is the point.

## Proof

Each has a test file that runs real tmux and git, as the existing ones do:

- Two tasks of one group run at the same time, in two panes of one window, on two branches.
- A plan with the same branch name in two repos starts, shows and finishes both tasks on their own.
- Three legs of a task use one pane, and a busy or reopened cook is never replaced.
- A cook that shows a question is not replaced, and one that stopped before its check passed is.
- A chef is woken by a task that is added to its group, and is closed with the group's last task.
- A dropped task no longer keeps the ticket open.
- A task with `after` is refused until the other PR is merged, and starts afterwards.
- With a chef open, Soyer hears only of the chef, and cannot start or launch in that group. Once the chef exits, Soyer hears of the cooks.
- A chef cannot start tasks of other groups, finish, or change the plan.
- A plan with one task and no group looks and works as one effort does today, apart from the words.

## Left to the builder

Names of functions, tmux marks and files; the wording of briefs and refusals; how the chef's pane is sized; what happens if a window is too small for one more pane, as long as the refusal says so and the worktree is kept.
