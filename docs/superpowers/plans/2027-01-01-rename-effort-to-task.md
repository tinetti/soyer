# Rename effort to task: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** What Soyer calls an effort is called a task everywhere: in the plan file, commands, tmux marks, code and text. Nothing else changes.

**Architecture:** `src/task.ts` already uses "task" for a saved `/soyer:cook` request, so that becomes an "order" first. Then one mechanical replacement turns effort into task. A test on wording keeps the old word from coming back.

**Tech Stack:** Bun, TypeScript, tmux, POSIX shell hooks.

**Spec:** `docs/superpowers/specs/2027-01-01-kitchen-tree-design.md`, step 2 of "Order of work".

## Where this fits

| Step of the design | Plan |
| --- | --- |
| 1. Settle the open code PRs | #28 is closed, #29 and #31 are merged. **#30 has to be merged or closed before this plan starts**, because it edits the same lines |
| 2. Rename effort to task | This plan |
| 3. Plans by session | Soyer Home phase 1, once its spec is amended |
| 4. One pane per task | Own plan, after step 3 |
| 5. Several repos in one plan | Soyer Home phase 2, once its spec is amended |
| 6. `after`, groups and chefs | Own plan, after step 5 |

Later plans are written when the step before them has merged, because step 3 changes most of the files that they touch.

## Global Constraints

- No change in behavior, apart from the words, the names below and the refusal of old plans.
- No conversion of old plans and no aliases for old names. Soyer is 0.x.
- `lead` stays `lead`. It becomes `chef` in step 6, when its meaning changes.
- claude's own option stays `--effort`, and the plan's field for it stays `reasoning`.
- Files in `docs/` are history and stay as they are.
- Work in a worktree at `.worktrees/refactor-effort-to-task`, on `refactor/effort-to-task` from a fresh `origin/main`.
- Use Bun 1.5.0 or later. Older ones were reported not to read this `bun.lock`.
- Never run Soyer's commands or tests against the user's own tmux server. The fixture starts its own.

## Names

| Old | New |
| --- | --- |
| `src/task.ts`; `Task`, `task()`, `readTask`, `claimTask`, `releaseTask` | `src/order.ts`; `Order`, `order()`, `readOrder`, `claimOrder`, `releaseOrder` |
| CLI `task` (internal), `.soyer/tasks/` | `order`, `.soyer/orders/` |
| `Effort`, `EffortView`, `EffortKey` | `Task`, `TaskView`, `TaskKey` |
| `effortId`, `addEffort`, `effortTaking`, `findEffort` | `taskId`, `addTask`, `taskTaking`, `findTask` |
| Plan field `efforts`, decision field `effort` | `tasks`, `task` |
| `@soyer_effort`, `@soyer_window_effort`, `SOYER_EFFORT` | `@soyer_task`, `@soyer_window_task`, `SOYER_TASK` |
| Plan `version: 1` | `version: 2` |

Every other name follows the same pattern: `effort` to `task`, `Effort` to `Task`, `EFFORT` to `TASK`.

## Review Focus

- A plan from 0.6 is opened by the new version: it is refused with what to do, and the file is left as it was. Task 2 tests it.
- A cook is launched with a reasoning level: claude still gets `--effort high`, not `--task high`. Existing tests in `tests/cook-command.test.ts` and `tests/cook-slash.test.ts` cover it, and their `"--effort"` must not be edited.
- A hook still reads the old variable or mark: a cook's state would silently stop updating, because hooks never fail. `tests/watch.test.ts` runs the real hooks; Task 2 also searches for leftovers.
- The same `/soyer:cook` call is made twice: only one task starts. Existing tests in `tests/cook-states.test.ts` cover it after Task 1.
- Text reads wrongly after a blind replacement, such as "an task". Task 2 tests for it.

---

### Task 1: A `/soyer:cook` request is an order

**Files:**
- Rename: `src/task.ts` to `src/order.ts`
- Modify: `src/cook.ts`, `src/cli.ts`, `commands/cook.md`
- Test: `tests/cook-forms.test.ts`, `tests/cook-states.test.ts`, `tests/cook-command.test.ts`, `tests/promote.test.ts`, `tests/helpers/cook.ts`

**Interfaces:**
- Produces, in `src/order.ts`:
  - `interface Order extends Request { id: string }`
  - `order(cwd: string, raw: string): Promise<string>`
  - `readOrder(root: string, id: string): Order | { effort: string }`
  - `claimOrder(root: string, order: Order, effort: string): boolean`
  - `releaseOrder(root: string, order: Order): void`
  - `findSoyer`, `makeFolder`, `isWritten`, `PROMPT_LINE` and `BRIEF_LINE`, unchanged
- After this task, the word "task" is free in `src/`.

- [ ] **Step 1: Record the baseline.** Run `bun install --frozen-lockfile` and `bun run check`, and keep the list of failing tests. PRs #28 and #30 reported tests that fail on this machine without any change, mostly at the 30 s limit.

- [ ] **Step 2: Change the tests.** In the test files above, `"tasks"` as a folder becomes `"orders"`, the CLI call `task` becomes `order`, and helpers and wording follow the table. Assertions stay the same otherwise.

- [ ] **Step 3: Run them and see them fail.**
  Run: `bun test tests/cook-forms.test.ts tests/cook-states.test.ts tests/cook-command.test.ts`
  Expected: FAIL, because the CLI has no `order`.

- [ ] **Step 4: Rename in the source.**
  - `git mv src/task.ts src/order.ts`, then the names of the table, in `src/order.ts`, `src/cook.ts` and `src/cli.ts`. In `cook.ts`, the local `task` becomes `order` and `taskId` becomes `orderId`.
  - `commands/cook.md`: the word `task` in the command line becomes `order`. Nothing else in that line changes.
  - Messages: `${id} is not the id of an order`, `there is no order ${id}`, and `usage: cook <order>, which /soyer:cook gives`.

- [ ] **Step 5: Check.**
  Run: `bun run typecheck && bun test tests/cook-forms.test.ts tests/cook-states.test.ts tests/cook-command.test.ts tests/cook-slash.test.ts tests/cook-check.test.ts tests/promote.test.ts`
  Expected: PASS, apart from tests in the baseline.
  Run: `git grep -niE 'task' -- src`
  Expected: nothing.

- [ ] **Step 6: Commit** as `refactor: call a saved /soyer:cook request an order`.

---

### Task 2: An effort is a task

**Files:**
- Modify: every file that `git grep -il effort -- src commands hooks bin tests README.md .claude-plugin` lists
- Test: `tests/wording.test.ts`, `tests/contract.test.ts`

**Interfaces:**
- Consumes: `src/order.ts` from Task 1
- Produces: the names in the table above, and in `src/contract.ts`:
  - `interface Contract { version: 2; project: string; goal: string; tasks: Task[]; decisions: Decision[]; note?: Note }`
  - `interface Decision { at: string; decision: string; why: string; task?: string }`

- [ ] **Step 1: Write the failing wording test** in `tests/wording.test.ts`. It looks at whole files, so that marks, variables and comments count too:

```typescript
test("an effort is called a task everywhere", () => {
  const all = [
    ...["README.md", ".claude-plugin/plugin.json", "bin/worker.sh"],
    ...["src/**/*.ts", "commands/*.md", "hooks/*"].flatMap(files),
  ];
  const offending = all.flatMap((file) =>
    read(file)
      .split("\n")
      // claude's own option keeps its name.
      .filter((line) => /effort|\ban task/i.test(line.replaceAll("--effort", "")))
      .map((line) => `${file}: ${line.trim()}`),
  );
  expect(offending).toEqual([]);
});
```

- [ ] **Step 2: Write the failing tests for old plans** in `tests/contract.test.ts`. In the `cases` table, the row "another version" becomes these two:

```typescript
["a plan from before 0.7", { ...contract(), version: 1 }, "made by an older version of Soyer"],
["another version", { ...contract(), version: 3 }, "version must be 2"],
```

  And a test named `an old plan is refused and left as it was`: write `{"version":1,"project":"demo","goal":"","efforts":[],"decisions":[]}` to a fixture's contract path. `load(path)` rejects with a message that contains the path and `/soyer:soyer`, and the file's text is unchanged.

- [ ] **Step 3: Run them and see them fail.**
  Run: `bun test tests/wording.test.ts tests/contract.test.ts`
  Expected: FAIL, with a list of lines that say effort, and no refusal of version 1.

- [ ] **Step 4: Replace the word** in all files listed above, tests included, with `--effort` protected:

```bash
git grep -lzi effort -- src commands hooks bin tests README.md .claude-plugin |
  xargs -0 perl -pi -e 's/(?<!--)effort/task/g; s/Effort/Task/g; s/EFFORT/TASK/g; s/\b([Aa])n task/$1 task/g'
```

  The wording test from Step 1 has to keep the old word: restore its title, its pattern and `--effort` there by hand.

- [ ] **Step 5: Mend what a replacement can't.**
  - The comment on `REASONING` in `src/contract.ts` says that `--effort` already means something else here. That is no longer true: make it `/** What claude's --effort accepts. */`.
  - `## Task` in `commands/*.md` becomes `## What to do`, so that the word has one meaning there.
  - "an unfinished effort" and similar are right already. Look for other articles, and for sentences where "task" now appears twice with two meanings.
  - Read the whole diff of `README.md`, `commands/`, `src/render.ts`, `src/lead.ts` and `src/cooks.ts` as text. That is what people and sessions read.

- [ ] **Step 6: Raise the version** in `src/contract.ts` and `src/orchestrator.ts` to 2. `validate` refuses version 1 with: `it was made by an older version of Soyer, and plans are not converted. Move the file away, then run /soyer:soyer to start a new one`. `load` already puts the path in front.

- [ ] **Step 7: Check for leftovers.**
  Run: `git grep -niE 'effort' -- src commands hooks bin tests README.md .claude-plugin | grep -v -- '--effort'`
  Expected: only the lines of the wording test, and the `efforts` in the old plan of Step 2.
  Run: `git grep -nE '\-\-task' -- src tests`
  Expected: nothing.

- [ ] **Step 8: Run everything.**
  Run: `bun run check`
  Expected: types, lint and formatting pass. No test fails that passed in the baseline. Run any that fail only at the time limit again by themselves.

- [ ] **Step 9: Try it once for real.** In a scratch tmux server (`tmux -L scratch`) and a scratch repo, with the worktree as the plugin (`claude --plugin-dir <worktree>`): `/soyer:soyer`, a plan with one task, `start`, and `/soyer:status`. The label of the cook's pane changes from `starting` to `working`, which proves that the shell hooks use the new variable.

- [ ] **Step 10: Commit** as `refactor!: call an effort a task`, push, and open a PR. Its description says:
  - Plans from 0.6 are refused, not converted.
  - Finish running cooks before updating: the hooks of the new version don't know them.
  - Don't release this alone. Step 3 changes the plan file again, so releasing both together costs users one fresh start instead of two.
