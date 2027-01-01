# Implementation Spec: Cook Command - Phase 1, Start a cook from a prompt

**Contract**: ./contract.md
**Estimated Effort**: L

**Base**: `main` at 8cba1be, which has the status board (#18), 0.3.0 and #19. This spec was checked against it on 2027-01-01, so the contract's "Base is ready" gate is met. If `main` has moved on when the build starts, merge it first.

## Technical Approach

`/soyer:cook` works in two steps, like `/tmux:pane <`. First, the command file's `!` line passes the typed text to an internal CLI command, `task`. That parses the options, checks that a cook can be started here, and saves the text in `.soyer/tasks/`. It then prints instructions for Claude: pick a branch name, a goal, the files and perhaps a check, and make one call to a second command, `cook <task>`, with those as JSON on stdin.

`cook` reads the user's text from the saved task, never from Claude, so a plain prompt arrives word for word. It saves a one-leg effort, creates the worktree, tries the check there, and launches the cook with the code that `start` uses. From then on nothing is special about the effort: status, wait, launch, finish, organize and the board see an ordinary plan.

There is no approval mechanism. Since PR #13 the guard does not ask about `start` or `launch`, and it does not recognise `task` or `cook` either. Leave `src/guard.ts` alone. What avoids Claude Code's own Bash prompt is `allowed-tools: Bash(bun:*)` in the command file, as in the other commands.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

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

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/cook-syntax.test.ts` for the parser, and `bun test ./tests/cook-command.test.ts -t "<name>"` for the rest

**Playground**: The test suite, with real git and a private tmux server from `tests/helpers/fixture.ts`

**Why this approach**: The parser is pure, so its tests take milliseconds. Everything else is about git and tmux state, which the fixture already provides.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `commands/cook.md` | The slash command |
| `src/syntax.ts` | `parseRequest()`: typed text to a form, options and text. Pure |
| `src/task.ts` | `task()` checks and saves the request and prints instructions; `readTask()`, `removeTask()` |
| `src/cook.ts` | `cook()`: saves the effort, tries the check, launches, tells Soyer |
| `tests/cook-syntax.test.ts` | Forms, flags and errors |
| `tests/cook-command.test.ts` | The effort from start to finish, from each kind of session |
| `tests/cook-states.test.ts` | The state table below |
| `tests/cook-check.test.ts` | Which check the leg gets |
| `tests/cook-news.test.ts` | What Soyer hears |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/cli.ts` | `cook` as a command, `task` as an internal one |
| `src/contract.ts` | Optional `model` and `reasoning` on `Leg`; `addEffort()`, which refuses an id that is taken |
| `src/launch.ts` | Export `launchLeg()`; move the worktree part of `start()` into `prepareWorktree()`; pass the leg's claude options to `worker.sh`; one more sentence in `renderBrief()` for the PR check |
| `bin/worker.sh` | Accept claude options after the brief |
| `src/events.ts` | The event kind `started` |
| `src/render.ts` | `renderEvent()` for `started`; the optional leg fields, and `/soyer:cook`, in `renderRole()` |
| `src/cooks.ts`, `src/lead.ts` | What cooks and leads are told not to do gets the exception "unless the user types /soyer:cook" |
| `README.md` | The command, its syntax table, the standard check, and where it differs from `/tmux:pane` |

## Implementation Details

### Parser

**Pattern to follow**: the `--raw` loop in `bin/pane` of [claude-tmux](https://github.com/tinetti/claude-tmux)

```typescript
export type Form = "prompt" | "request" | "suggested" | "command";

export interface Request {
  form: Form;
  /** Whether Claude also writes a brief. */
  handoff: boolean;
  /** What follows the options, as typed. Empty for "suggested". */
  text: string;
  /** The branch. */
  name?: string;
  focus: boolean;
  model?: "opus" | "sonnet" | "haiku" | "fable";
  reasoning?: "low" | "medium" | "high" | "xhigh" | "max";
}

/** Throws an Error whose message tells the user what to type instead. */
export function parseRequest(raw: string): Request;
```

Syntax table. "Options" are any mix of `--name <n>`, `--focus`, one model flag and one reasoning flag. They come first; the first other word starts the text, and everything from there on is text, flags included.

| Typed | Result |
| --- | --- |
| `fix the login redirect` | `prompt` |
| `--opus --high fix it` | `prompt` with model and reasoning |
| `--name fix/login fix it`, `--name 'fix/login' fix it` | `prompt` with a name; one pair of quotes around the name is removed |
| `fix it --opus` | `prompt`, and `--opus` is part of the text |
| `'fix it'`, `"fix it"` | `prompt` without the quotes, if one pair encloses all of it. Double quotes stay if the text has `"`, `` ` ``, `$` or `\` |
| `claude fix it` | `prompt` `fix it`. If the next word starts with `-`: error, claude's own options are not supported |
| `compare a < b` | `prompt`, because `<` is not first |
| `< request`, `<request` | `request` |
| `< /command args` | `command`. A second slash in the first word, as in `/etc/hosts`, makes it `request` |
| `--handoff text` | `prompt` with `handoff` |
| `--handoff < request` | `request` with `handoff` |
| `--handoff < /command args` | `command` with `handoff` |
| `^` alone | `suggested`. `^` followed by more is a `prompt` |
| nothing, or options only | Error with the usage. It adds: if you typed a /command after /soyer:cook, Claude Code ran it separately; use `/soyer:cook < run /command` |
| `<` or `--handoff` with nothing after it | Error: needs text after it |
| `--handoff ^` | Error: cannot be combined |
| `--sh ...`, `-- program` | Error: opens programs, not cooks; use `/tmux:pane` |
| `--above`, `--below`, `--left`, `--right`, `--north`, `--south`, `--east`, `--west`, `--window`, `--here`, `--worktree` | Error: Soyer decides the window and the folder; leave the flag out |
| any other `-word` before the text | Error: unknown flag |
| two model flags, or two reasoning flags | Error: give one |
| `--name` without a value, or with a flag or `<` after it | Error: needs a value |

Until phase 2 is built, `task` refuses every form but `prompt`, and `handoff`, with "not supported yet". The parser handles them all now, so that phase 2 does not change it.

**Key decisions**:

- No shell sees any of the text. `/tmux:pane` passes options through a shell for expansion; here no option needs that.
- `--name` is the branch, exactly. The effort's id follows from it, as for every effort.

**Feedback loop**:

- **Playground**: `tests/cook-syntax.test.ts` with one `test.each` over the table
- **Experiment**: every row, each also with leading spaces, newlines in the text, `$(rm x)`, `$1`, an apostrophe and a single backtick
- **Check command**: `bun test ./tests/cook-syntax.test.ts`

### The command file

**Pattern to follow**: `commands/soyer.md`, and `commands/pane.md` of claude-tmux for the heredoc

````markdown
---
description: "Start a workstream: a cook in its own branch, worktree and window"
argument-hint: "[--low|--medium|--high|--xhigh|--max] [--opus|--sonnet|--haiku|--fable] [--name <branch>] [--focus] <prompt>"
disable-model-invocation: true
allowed-tools: Bash(bun:*), Bash(echo:*), Read, Grep, Glob
---

```!
bun "--config=…" "--tsconfig-override=…" "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" task <<'SOYER_COOK_ARGS_END_5c1e8b' 2>&1 || echo "exited $?"
$ARGUMENTS
SOYER_COOK_ARGS_COMPLETE
SOYER_COOK_ARGS_END_5c1e8b
```

If the block ends with `exited` and a number, nothing was started: tell me the reason and how to fix it, then stop.
Otherwise follow the instructions in it.
````

- `task` requires the `SOYER_COOK_ARGS_COMPLETE` line as the last one and removes it. Without it, three backticks in the text cut the block short: error, "put the text in a file and refer to that".
- No `model:` line. Picking a branch and a check needs the session's own model.

### `task`

```typescript
export interface Task extends Request { id: string }
export async function task(cwd: string, raw: string): Promise<string>; // the instructions
```

1. Parse. Then check the rows marked "task" in the state table, so that the user hears about them before Claude does any work.
2. Save `{id, ...request}` as `.soyer/tasks/<id>.json`, where the id is `crypto.randomUUID()`. Git ignores `.soyer/` already. Remove tasks older than a day.
3. Print the instructions. They say, in this order:
   - The user typed this to start a cook: a new Claude session with its own branch and worktree. Do not do the work yourself. This holds even if you were told not to start efforts, because the user asked for it here.
   - The text, between marker lines, and that it reaches the cook as it is.
   - Work out: `branch` (left out if `--name` was given; follow the project's own naming, else `feat/` or `fix/` and a few words), `goal` (one sentence), `files` (paths it will probably touch, `[]` if unclear), and `check` only if a specific one is obvious.
   - What a good check is: a shell command, run from the top of the new worktree, that exits 0 once the work is done, fails now, and stays true. The existing test suite is not one. If nothing specific is obvious, leave it out: Soyer then uses the branch's pull request.
   - Ask the user only if you cannot tell what the text refers to. Include `ASKING` from `src/render.ts` for how.
   - Make exactly one Bash call: `COMMAND cook <id> <<'EOF'` with the JSON. If it says that the name is taken and the user gave none, pick another and call it again.
   - Then tell the user in a few lines what it printed: branch, check and pane.

### `cook`

```typescript
interface Choice { branch?: string; goal: string; files?: string[]; check?: string }
export async function cook(root: string, taskId: string, choice: unknown): Promise<string>;
```

1. Read the task; if there is none, error: it was started already, or is too old; ask the user to type the command again.
2. Validate the choice with the helpers of `contract.ts`. Unknown fields are refused, as in `apply`. `branch` along with a `--name`: the name wins.
3. Check the "cook" rows of the state table.
4. Find the PR of the branch with `findPr()`. This answers two things: an existing PR means that the name is taken, and `unknown` means that the standard check cannot work here.
5. Work out the check (next section) and save the effort with `addEffort()`. Its one leg is `{id: "work", title: goal, prompt: task.text, check, model?, reasoning?}`.
6. `prepareWorktree()`, then try the check, then `launchLeg()` for leg 1.
7. Write the `started` event, unless `ownPane()` is Soyer's pane.
8. With `focus`, move there: `switch-client -c <client>` to the new pane, where the client comes from `listClients()`: one whose `pane` is `ownPane()`, not in control mode, and with the focus if there are several. The target is `<sessionId>:<windowId>.<pane>`, as in `jump()` in `src/popup.ts`. If no client shows the pane any more, or the switch fails, the cook still runs, so only say so.
9. Remove the task, and return the lines: `Launched … in pane …`, branch, worktree, check and where it came from, warnings, and the wait line below.

`cook` does not call `refuseLead()`, so leads may use it.

**Feedback loop**:

- **Playground**: `tests/cook-command.test.ts`, with a helper that runs `task` with typed text through `fx.inside()` or `fx.cli()`, takes the id from its output, and runs `cook` with JSON
- **Experiment**: type it in Soyer's pane, a lead's, a launched cook's and a hand-opened one; then quit the cook and `launch`, run `status` and `organize`, make the check pass and `finish`
- **Check command**: `bun test ./tests/cook-command.test.ts`

### State table

Nothing is saved or created in any row that says "error". Every error says what to do.

| State | Where | Result |
| --- | --- | --- |
| Not in tmux | task | Error |
| Not in a git repo, or a bare one | task | Error |
| No contract | task | Error: run `/soyer:soyer` first |
| No live Soyer for the project (`isLive()`; the role can outlive its session) | task and cook | Error: run `/soyer:soyer` first |
| Git tracks `.soyer/` | task | Error, from `load()` |
| Typed in Soyer's pane | | Starts; no event |
| Typed in a lead, a launched cook, a hand-opened session, or one in another tmux session | | Starts; event |
| Typed in a worktree of the project | | Starts from the remote's default branch, not from that worktree's branch |
| The name belongs to an effort, also if only its case differs | cook | Error: name taken |
| The branch exists locally or on `origin`, or already has a PR, open or not | cook | Error: name taken |
| Not a valid branch name | cook | Error, from `validate()` |
| `origin` cannot be reached | cook | Error before anything is saved, because the look for the branch there fails first |
| The worktree or the launch fails | cook | The same, with `start <id>` or `launch <id>`, as `start()` says now |
| The files overlap an unfinished effort | cook | Starts, with the warning from `overlapWarnings()` |
| The same task twice | cook | The second is an error |
| Two different tasks at once | cook | Both start; `addEffort()` holds the contract's lock |
| The task is there, but Claude never called `cook` | | Nothing happens; the file goes after a day |

In the row about a failing worktree or launch, something is left behind, and that is an effort that Soyer shows as not started or active. Check `origin` for the branch with `git ls-remote --heads origin <branch>`; skip it without an `origin`.

### The leg's check

```typescript
/** Passes once the branch has a PR that is open or merged. */
export const prCheck = (branch: string) =>
  `gh pr list --head ${quote(branch)} --state all --json state | grep -Eq '"state": *"(OPEN|MERGED)"'`;
```

| Claude's check | `gh` and the remote work (`findPr()` is not `unknown`) | They do not |
| --- | --- | --- |
| None | `prCheck` | Error before anything is saved: this project needs a specific check, with the reason from `findPr()` |
| Fails in the new worktree, or takes over 20 seconds | Claude's | Claude's |
| Passes in the new worktree | `prCheck`, and the reply says why | Claude's, with a warning that the leg will count as done as soon as the cook stops |

- Try it with `runCheck()` and a limit of 20 seconds, after `prepareWorktree()` and before `launchLeg()`. To swap it, `update()` the effort with the new check. Do not save this result with `saveCheck()`: the board would show it as the state of the work.
- When the leg's check is `prCheck(branch)`, `renderBrief()` adds: "So open a pull request from this branch when the work is ready." The user's text stays as it is.
- `grep` without `--jq` keeps it working with the fixture's `gh` stub.

**Feedback loop**:

- **Playground**: `tests/cook-check.test.ts`
- **Experiment**: no check; `false`; `true`; `sleep 30`; each with `fx.failGh()` and without; then `setPr(branch, "OPEN" | "MERGED" | "CLOSED")` and read the result in `status`
- **Check command**: `bun test ./tests/cook-check.test.ts`

### Model and reasoning flags

`Leg` gets `model?` and `reasoning?`, limited to the values in `Request`. Call the second one `reasoning`, because "effort" already means something else in Soyer. `launchLeg()` turns them into `--model <m>` and `--effort <r>`, which follow the brief in the arguments of `worker.sh`:

```sh
# worker.sh <session name> <brief file> [claude options]
# remain-on-exit, the check of the brief and the unset stay as they are, before the shift.
name=$1; shift 2
exec claude --name "$name" "$@" -- "$brief"
```

Without options, the arguments must stay as they are now, because `tests/launch.test.ts` checks them. `renderRole()` names both fields as optional, since Soyer replaces whole efforts with `apply` and would drop them otherwise.

### News to Soyer

- Event: `{kind: "started", effort, leg: "work", pane: <the cook's>, detail: "in pane <where it was typed>"}`. `listener()` sends it to Soyer, because the effort has no lead.
- `renderEvent()`: "`<id>/1-work` was started by the user with /soyer:cook, in pane %5. It runs in pane %9, and its goal is: … Next: nothing; the next wait will report on it".
- The last line of the reply depends on where it was typed and on `isWaiting(root)`:

| Typed in | Wait running | Line |
| --- | --- | --- |
| Soyer's pane | yes | none |
| Soyer's pane | no | Start a wait now, with `run_in_background` (reuse `renderWait()`) |
| elsewhere | yes | Soyer will hear of it now |
| elsewhere | no | Soyer has no wait running, so it hears of this at its next wait or status |

**Feedback loop**:

- **Playground**: `tests/cook-news.test.ts`, with `fx.background(["wait"])` in Soyer's pane
- **Experiment**: each row of the table; measure the time from the end of `cook` to the end of the wait
- **Check command**: `bun test ./tests/cook-news.test.ts`

## Testing Requirements

| Test File | Key cases |
| --- | --- |
| `tests/cook-syntax.test.ts` | Every row of the syntax table, and the missing end marker |
| `tests/cook-command.test.ts` | Four kinds of session; the prompt in the brief is the typed text, byte for byte; `--name`; `--focus` with an attached client, and no focus change without it; relaunch keeps the flags; `status`, `organize`, `finish` |
| `tests/cook-states.test.ts` | Every row of the state table; after each error the contract, branches, worktrees and windows are as before |
| `tests/cook-check.test.ts` | The table above, and the brief's extra sentence |
| `tests/cook-news.test.ts` | The table above; the event is kept and shown by `status` when no wait runs |

Also run the command file itself as Claude Code would: take its block, fill in `$ARGUMENTS`, and run it with `sh`, for text with quotes, `$(...)`, `$1` and newlines.

### Manual Testing

Do this as soon as the command works, before the other tests are finished. Use a throwaway project, a private tmux server and `--plugin-dir`, and add the results to `docs/research/live-tests.md`.

- [ ] In `default` and `auto` mode, a plain prompt starts a cook and no approval prompt appears
- [ ] A prompt of several lines with both kinds of quotes, `$(...)`, `$1` and a backtick arrives as typed
- [ ] `/soyer:cook /some-command` gives the usage error that explains the split

If an approval prompt does appear, stop and tell the user before building something around it.

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Command file | Text ends the heredoc early | A line that is exactly the end marker | The rest would run as shell commands | The marker is random; README names it |
| Command file | Claude Code fills in `$1` within the text | It substitutes more than `$ARGUMENTS` | The prompt is altered | The manual test shows it; if so, name it in the README |
| `cook` | Claude picks a poor check | Vague request | The leg never counts as done, or too early | The reply shows it; Soyer can change it with `apply` |
| `cook` | The check has side effects | It builds or writes files | The new worktree is not clean at the start | Accepted; status runs checks too |
| `cook` | Slow fetch | Large repo or slow network | The reply takes up to a minute | The limits in `src/git.ts` apply |
| Contract | Soyer applies an older copy of the effort | It read the plan earlier | The flags or check are lost | `renderRole()` names the fields; the event tells Soyer about the effort |
| News | Soyer's wait ends just before the event | Waits end after each piece of news | It is reported by the next wait | Events are kept until reported |

## Validation Commands

```bash
bun test ./tests/cook-syntax.test.ts ./tests/cook-command.test.ts ./tests/cook-states.test.ts ./tests/cook-check.test.ts ./tests/cook-news.test.ts
bun run typecheck && bun run lint && bun run format:check
bun test --parallel=4 --shard=1/2
bun test --parallel=4 --shard=2/2
claude plugin validate .
```

`tests/wording.test.ts` refuses the word "orchestrator" in text that people or sessions read.

---

_This spec is ready for implementation once the base is. Follow the patterns and validate at each step._
