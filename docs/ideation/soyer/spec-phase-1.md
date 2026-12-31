# Implementation Spec: Soyer - Phase 1: Contract, promote and status

**Contract**: ./contract.md
**Estimated Effort**: L

## Technical Approach

Soyer is a Claude Code plugin written in strict TypeScript, run directly by bun, with no runtime dependencies. This phase builds the plugin scaffold, the contract file, the leg check runner, one function that works out live state, and the three things that use it: `/soyer:promote`, `/soyer:status` and the re-brief a `SessionStart` hook gives the orchestrator.

The contract stores the plan only. Progress is always worked out from git, GitHub, tmux and leg checks by `deriveState()` in `src/state.ts`. Status and the re-brief both render its result; neither may work out progress in any other way.

There is one contract per project, at `.soyer/contract.json` in the main checkout. Every checkout finds it through `git rev-parse --path-format=absolute --git-common-dir`. The user approved this location. `.soyer/` contains a `.gitignore` holding `*`, so it ignores itself.

External commands (`git`, `gh`, `tmux`, leg checks) go through one helper, `src/run.ts`. Tests use real git and a real tmux server on a private socket, and put stub `gh` and `claude` scripts first on `PATH`.

Background: `docs/research/live-tests.md` records what was proven on Claude Code 2.1.358. `/clear` changes the session ID but not the pane ID.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **Store the plan and derive progress from git, GitHub and tmux** — rejected: recording progress in the contract. It goes stale whenever the user acts outside Soyer.
- **Each leg carries its own check** — rejected: the worker reporting done, or the user confirming every leg. Workers can forget or be wrong, and confirming keeps the user watching.
- **The current leg is the first leg whose check does not pass; an effort whose PR is merged is finished** — rejected: reading the current leg from the contract alone. The contract stores no progress.
- **Status and the re-brief share one function** — rejected: separate logic in the hook. Two versions would drift apart.
- **Identify workers by tmux pane, tagged with effort and leg** — rejected: session IDs, or pane IDs in the contract. `/clear` changes session IDs, and a tag disappears with its pane.
- **One untracked contract in the main checkout** — rejected: a committed copy per worktree. Copies would drift.
- **Orchestrator in its own window named `soyer`** — rejected: a pane beside the active worker. It stays in one fixed place.
- **Workers keep running when the orchestrator closes; promoting again picks them up** — rejected: closing them with it. Losing the orchestrator must not lose work.
- **Orchestrator is named `Soyer (<project>)`** — rejected: a project prefix on every session. The project is already visible.
- **Plain terms: effort, leg, approval** — rejected: kitchen terms. "Ticket" is easily confused with an issue ticket.
- **TypeScript on bun, no runtime dependencies** — rejected: plain JavaScript on node. The user's standing instructions call for bun and strict types.

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/<component>.test.ts`

**Playground**: the test suite, with a throwaway git repo and `tmux -L` server per test file.

**Why this approach**: everything here is a function or command with text output, so a scoped test runs in seconds.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `package.json` | Scripts `test`, `typecheck`, `lint`, `format:check`, and `check`, which runs them all. Dev dependencies only |
| `bun.lock` | Lockfile written by `bun install` |
| `tsconfig.json` | `strict`, `noUncheckedIndexedAccess`, `noEmit`, bun types |
| `eslint.config.js` | typescript-eslint recommended rules |
| `.prettierrc.json` | Formatter settings |
| `.prettierignore` | Excludes `docs/` |
| `.gitignore` | `node_modules/`, `.worktrees/`, `.soyer/` |
| `.claude-plugin/plugin.json` | Plugin manifest |
| `.claude-plugin/marketplace.json` | Local marketplace, so the plugin can be installed from this folder |
| `hooks/hooks.json` | Registers the `SessionStart` and `UserPromptSubmit` hooks |
| `hooks/run.sh` | Hook entry: exits 0 at once outside tmux, otherwise runs the named TypeScript hook with bun |
| `commands/promote.md` | `/soyer:promote` |
| `commands/status.md` | `/soyer:status` |
| `src/run.ts` | Runs an external command with a timeout |
| `src/contract.ts` | Types, validation, location, load, save, apply |
| `src/git.ts` | Main checkout, branches, worktrees |
| `src/github.ts` | PR lookup for a branch |
| `src/tmux.ts` | Pane and window queries, tags |
| `src/checks.ts` | Runs a leg's check |
| `src/state.ts` | `deriveState()` |
| `src/render.ts` | Status and re-brief text |
| `src/promote.ts` | Promotion |
| `src/prereqs.ts` | Checks for tmux, git, gh and claude |
| `src/cli.ts` | Subcommands `promote`, `apply`, `status` |
| `src/hooks/session-start.ts` | Re-brief |
| `src/hooks/prompt-submit.ts` | Sets the orchestrator's session title |
| `tests/helpers/fixture.ts` | Throwaway repo, tmux server, stub `gh` and `claude`, hook runner |
| `tests/contract.test.ts` | Contract validation, location and apply |
| `tests/checks.test.ts` | Check runner |
| `tests/promote.test.ts` | Promotion |
| `tests/status.test.ts` | Live status |
| `tests/rebrief.test.ts` | Re-brief through the registered hook |

### Modified Files

| File Path | Changes |
| --- | --- |
| `README.md` | What it does, prerequisites, local install, commands |

## Implementation Details

### Contract

```typescript
interface Leg {
  id: string;      // kebab-case, unique in its effort
  title: string;
  prompt: string;  // the brief the worker receives
  check: string;   // shell command run in the worktree; exit 0 means done
}
interface Effort {
  id: string;      // the branch with slashes turned into dashes; also the window name
  branch: string;
  goal: string;
  files: string[]; // planned paths; a trailing slash means a whole directory
  legs: Leg[];     // in order, at least one
}
interface Decision { at: string; decision: string; why: string; effort?: string }
interface Contract { version: 1; project: string; goal: string; efforts: Effort[]; decisions: Decision[] }

function locate(cwd: string): Promise<{ root: string; path: string } | null>;
function load(path: string): Promise<Contract>;
function apply(contract: Contract, change: unknown): Contract;
```

**Key decisions**:

- `check` is a plain shell command. A file check is `test -f x`; an open-PR check is a `gh` command. No second form is needed.
- `soyer apply` reads JSON on stdin: `{goal?, efforts?, decisions?}`. Efforts are added, or replaced by `id`; decisions are appended with today's date. This is how the orchestrator extends the plan later.
- `project` is the main checkout's folder name.
- Save by writing a temporary file in `.soyer/` and renaming it.
- **Refuse a contract that git tracks.** Checks are shell commands that a hook runs, so a committed contract in a cloned repo could run code. `load` must fail with that reason before any check runs.

**Implementation steps**:

1. Write failing tests for validation, location from a linked worktree, and apply.
2. Implement validation by hand, naming the exact field in each error.
3. Implement locate, load, save and apply.

**Feedback loop**:

- **Playground**: `tests/contract.test.ts` with a temporary repo and one linked worktree
- **Experiment**: zero, one and three efforts; duplicate ids; an effort with no legs; an `id` that doesn't match its branch; malformed JSON; a tracked contract
- **Check command**: `bun test ./tests/contract.test.ts`

### Check runner

```typescript
type CheckResult =
  | { kind: "pass" }
  | { kind: "fail"; exitCode: number; tail: string }
  | { kind: "timeout" };
function runCheck(leg: Leg, worktree: string, timeoutMs: number): Promise<CheckResult>;
```

Runs `sh -c <check>` in the worktree with stdin closed. On timeout, kill the whole process group, not just `sh`. `tail` is the last 10 lines of output.

**Feedback loop**:

- **Playground**: `tests/checks.test.ts`
- **Experiment**: exit 0, exit 3, a missing command, `sleep 60` with a 200 ms timeout (assert no child survives), and 5,000 lines of output
- **Check command**: `bun test ./tests/checks.test.ts`

### Live state

```typescript
type PaneState = "starting" | "working" | "attention" | "done" | "exited";
interface LegView {
  leg: Leg; number: number;
  result: CheckResult["kind"] | "not-run";
  pane?: { id: string; state: PaneState };
}
interface EffortView {
  effort: Effort;
  phase: "not-started" | "active" | "legs-done" | "finished" | "worktree-missing";
  current: LegView | null;
  legs: LegView[];
  pr: { number: number; state: "OPEN" | "MERGED" | "CLOSED"; url: string } | "none" | "unknown";
}
interface ProjectView { contract: Contract; efforts: EffortView[]; warnings: string[] }
function deriveState(root: string, options: { checkBudgetMs: number }): Promise<ProjectView>;
```

Rules, in order, for each effort:

1. PR merged: `finished`. Run no checks.
2. No branch and no worktree: `not-started`. The current leg is the first.
3. Branch but no worktree: `worktree-missing`, with a warning.
4. Otherwise run checks in leg order and stop at the first that does not pass. That leg is current. If all pass, `legs-done`.

Also:

- Do not run the check of a leg whose pane is `working`. It is current, and running tests under a working agent causes noise.
- If a leg after the current one has a live worker, add the warning "leg 1's check no longer passes" rather than hiding either fact.
- Pane tags are the pane options `@soyer_root`, `@soyer_effort`, `@soyer_leg` and `@soyer_state`. Only panes whose `@soyer_root` matches count.
- Get PRs with `gh pr list --head <branch> --state all --limit 1 --json number,state,url`. Any failure gives `unknown` and one warning, never an exception.
- Work on efforts in parallel. Once the budget runs out, remaining checks report `timeout`.

**Feedback loop**:

- **Playground**: `tests/status.test.ts`
- **Experiment**: change the stub `gh` from open to merged between two calls; kill a tagged pane between two calls; make `gh` fail; delete a worktree by hand; make an earlier leg's check start failing
- **Check command**: `bun test ./tests/status.test.ts`

### Status and re-brief text

`renderStatus(view)` lists every effort with its phase, current leg, pane state, PR and next step, then decisions and warnings. `renderRebrief(view)` is a short role statement followed by the same status text.

The role statement says: you are Soyer, the orchestrator; you direct and remember, and workers do the work; propose one next step at a time and wait for the user's yes; record decisions with `apply`; give every leg a check that stays true once passed, such as a commit, file or PR. It includes the full command, `bun <plugin root>/src/cli.ts`, worked out from the running file.

`/soyer:status` uses a 60-second check budget. The hook uses 15 seconds.

### Promotion

`promote` does this, in order:

1. Fail with a clear message, writing nothing, when not in tmux, not in a git repo, or a prerequisite is missing. A missing or logged-out `gh` is a warning, not a failure.
2. Fail if another live pane has `@soyer_role=orchestrator` for this root, naming its window.
3. Create `.soyer/` with its `.gitignore`, and an empty contract if there is none. Never overwrite an existing one.
4. Tag `$TMUX_PANE` with `@soyer_role=orchestrator` and `@soyer_root`. Rename its window `soyer` and turn off `automatic-rename` for that window.
5. Print the re-brief and, as a fallback for naming, the line `/rename Soyer (<project>)`.

Always target `$TMUX_PANE`, never the active pane.

`commands/promote.md` runs this through a `!` line ending in `|| echo "exited $?"`, because a non-zero exit discards the command file. It then tells Claude to turn the conversation so far into a goal, efforts, legs and decisions, show them to the user, and save them with `apply` once they agree.

**Feedback loop**:

- **Playground**: `tests/promote.test.ts` with a real `tmux -L` server
- **Experiment**: outside tmux; inside tmux; twice in the same pane; from a second pane; from a linked worktree; with an existing contract
- **Check command**: `bun test ./tests/promote.test.ts`

### Hooks

- `SessionStart`: if this pane is the orchestrator, return the re-brief as `hookSpecificOutput.additionalContext`. For any other pane, print nothing. Register it without a source filter, so it covers startup, resume and clear.
- `UserPromptSubmit`: return `hookSpecificOutput.sessionTitle` as `Soyer (<project>)` when the prompt starts with `/soyer:promote` inside tmux, or when this pane is the orchestrator and `session_title` is missing. The docs say this field works like `/rename`, but it is **untested**; check it once in a live session and keep the `/rename` fallback either way.

`tests/rebrief.test.ts` must read `hooks/hooks.json`, find the command registered for `SessionStart`, and run that exact command with `CLAUDE_PLUGIN_ROOT` set. Calling the TypeScript file directly would miss a wrong registration.

**Feedback loop**:

- **Playground**: `tests/rebrief.test.ts`
- **Experiment**: `source` of `clear`; an orchestrator pane and an ordinary pane; pass leg 1's check between two re-briefs and assert the reported leg moves to 2; add a decision and assert it appears
- **Check command**: `bun test ./tests/rebrief.test.ts`

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/contract.test.ts` | Validation, location, apply, tracked contract refused |
| `tests/checks.test.ts` | Pass, fail, timeout with no survivors |
| `tests/promote.test.ts` | Success, every refusal, second promotion, re-adoption of tagged workers |
| `tests/status.test.ts` | Every effort phase, outside changes, GitHub unreachable |
| `tests/rebrief.test.ts` | The registered hook, live changes, silent in other panes |

Tests must **fail, not skip**, when tmux is missing. Each file uses its own socket and kills its own server afterwards. Never touch the default tmux server.

### Manual Testing

- [ ] Install from the local folder, run `/soyer:promote` in a real session, then `/clear`, and ask "what's next?"
- [ ] Confirm the session title changes to `Soyer (<project>)`

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Contract | Malformed file | Hand edit | No status | Name the bad field; never overwrite the file |
| Contract | Hostile contract | A cloned repo commits `.soyer/` | Checks run someone else's commands | Refuse tracked contracts |
| Checks | Check is slow | Full test suite | Slow status or start | Budget, reported as `timeout` |
| Checks | Check stops passing later | Leg 1's check is "tests pass" and leg 3 breaks them | Current leg jumps back | Warning; role text asks for checks that stay true |
| State | GitHub unreachable | Offline or logged out | Merged efforts look active | `unknown` plus a warning |
| Tags | tmux server restarted | Reboot | No panes known | Expected: git, PRs and checks still give the current leg |
| Hook | bun missing | Fresh machine | No re-brief | `run.sh` prints one line to stderr and exits 0 |

## Validation Commands

```bash
bun install
bunx tsc --noEmit
bun run lint
bun run format:check
bun test
```

## Open Items

- [ ] Confirm that `UserPromptSubmit` receives the typed text `/soyer:promote`. If not, the title is set on the next prompt.
