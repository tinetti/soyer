# Context Map: soyer

**Phase**: 3
**Gates**: 5/5 ready
**Verdict**: GO

Phases 1 and 2 are built. This map covers phase 3 (worker hooks, `settle`, events, `wait`, labels) and keeps what still matters from earlier phases at the end. The scout only read code, the tmux manual and the installed Claude Code binary's strings; it ran no tests. Claims marked "unverified" were not tested.

## Gates

| Gate                 | Phase 1 | Phase 2 | Phase 3 | Evidence for phase 3 |
| -------------------- | ------- | ------- | ------- | -------------------- |
| Scope clarity        | ready   | ready   | ready   | `docs/ideation/soyer/spec-phase-3.md` names 7 new and 8 modified files with the change each needs. Small extra edits are likely in `src/launch.ts`, `src/hooks/session-start.ts` and `src/promote.ts` (see Dependencies). Spec gaps are listed under Risks with suggested resolutions |
| Pattern familiarity  | ready   | ready   | ready   | The spec names no pattern files; the analogues are in this repo. Read all of `hooks/`, `bin/`, `src/hooks/`, `src/{checks,cli,finish,guard,launch,layout,names,promote,render,run,state,tmux}.ts`, the fixture, and the rebrief and layout tests |
| Dependency awareness | ready   | ready   | ready   | Consumers of each modified file are mapped below, including the tests that assert on current text |
| Edge case coverage   | ready   | ready   | ready   | Spec experiments and failure table, plus the concrete races under Risks |
| Test strategy        | ready   | ready   | ready   | `bun test ./tests/watch.test.ts`, `./tests/pane-labels.test.ts`, `./tests/rebrief.test.ts`, on real tmux through the fixture. Installed: bun 1.4.5, tmux 3.6b, claude 2.1.358. Live-session checks remain manual |

## Key Patterns

### Phase 3

- `hooks/run.sh` — model for `hooks/worker.sh`: leave unless in tmux, `cd` to the plugin folder so the project's `bunfig.toml` and `.env` are not loaded, then `exec bun`. The `SOYER_EFFORT` test must come first.
- `src/hooks/input.ts:6-17` — `answer()` catches every error and exits 0, which is right for worker hooks. It prints only when the handler returns an object, so return `null`: stdout from `SessionStart` and `UserPromptSubmit` hooks becomes model context.
- `src/tmux.ts:36-96` — `ownPane()`, `tmux()`, `listPanes()`, `tagPane()`. `call()` already adds `-u`, escapes a trailing `;` and limits calls to 5 s.
- `src/checks.ts:7-23` — `runCheck(leg, worktree, timeoutMs)` returns `pass`, `fail` with the last 10 lines, or `timeout`. A timeout has no output tail. Settle should use it unchanged.
- `src/run.ts:21-60` — `run()` waits for the command, so it **cannot** start a detached settle. Use `spawn` with `detached: true`, `stdio: "ignore"` and `unref()`. Inherited pipes would keep the `Stop` hook open.
- `src/layout.ts:10-24` — `LABELS`, `label` and `BORDER`, the only place label text lives. `src/layout.ts:66-71` tags before `respawn-pane`, so nothing newer is overwritten.
- `src/state.ts:84-91` (`findWorktree`, private) and `:67` (`findEffort`) — `EffortView.worktree` gives the real path. `deriveState(root, { checkBudgetMs: 0 })` runs no leg checks, but still calls `gh`.
- `src/render.ts:8-11` — `COMMAND` is the only correct way to print a Soyer command.
- `src/promote.ts:32,36` — `.soyer/.gitignore` already ignores everything in `.soyer/`, so `events/` and `wait.pid` need no git work.

### Earlier phases (reference)

- `/Users/tinetti/Projects/claude-tmux/bin/pane:412-474` and that repo's `CLAUDE.md` ("Constraints that are easy to break") — tmux lessons. Soyer must not depend on that repo.
- `/Users/tinetti/Projects/waybill/tests/helpers/repo-fixture.js:1-100`, `/Users/tinetti/Projects/waybill/tests/bang-lines.test.js:1-60`, `/Users/tinetti/Projects/waybill/commands/status.md` — fixture, bang-line test and command file models.
- `/Users/tinetti/.claude/plugins/marketplaces/claude-plugins-official/plugins/hookify/hooks/hooks.json` — hook config shape. No `matcher` means every source.

## Dependencies

### Files modified in phase 3

- `hooks/hooks.json` — read by `fixture.hook()`, `tests/rebrief.test.ts:98` and `tests/guard-launch.test.ts:39`. `SessionStart` and `UserPromptSubmit` already have an orchestrator hook. Add the worker hook **after** it: the rebrief test reads `hooks.SessionStart[0].hooks[0].timeout`. Update the `description` too.
- `tests/helpers/fixture.ts:283-304` — `hook()` throws unless **exactly one** command matches, so registering a second `SessionStart` hook breaks the rebrief and promote tests at once. Run every matching command and combine the output. Also:
  - The matcher subject is `source ?? tool_name`; add `notification_type` for `Notification`.
  - `ExecOptions` has no `env`, but worker hooks need `SOYER_ROOT`, `SOYER_EFFORT` and `SOYER_LEG`.
  - `exec` uses `spawnSync`, which blocks the test. A running `wait` and simultaneous slow cases need an async spawn, or hooks fired by the stub inside its pane.
  - `CLAUDE_STUB` (lines 45-53) ends with `exec sleep 3600`. Fire hooks only when told to: `tests/launch.test.ts:69` and `tests/layout.test.ts:149` expect the state to stay `starting`.
- `src/cli.ts` — consumed by `commands/*.md`, `COMMAND` and the fixture's `CLI`. `tests/status.test.ts:223` expects usage to contain `promote | apply | status`, so append `wait`. `settle` is internal; keep it out of the usage line.
- `src/tmux.ts` (`Pane`, `FIELDS`, `listPanes`) — consumed by `src/state.ts`, `src/promote.ts`, `src/launch.ts`, `src/layout.ts`, `src/finish.ts`, `src/hooks/input.ts`. `Pane` lacks the turn counter, `started_at`, leg number and the reported tag. Append new fields in the same order in `FIELDS` and the mapping at lines 68-82.
- `src/layout.ts` (`BORDER`) — `tests/layout.test.ts:143-157` expects `leg 1 one · starting`, `leg 1 one · needs attention`, `leg 1 one · exited`, and the default title on the user's own panes. The new prefixed labels still contain those strings.
- `src/render.ts` (`renderRole`, `renderRebrief`, `renderStatus`) — `renderRebrief` is consumed by `src/promote.ts:42` and `src/hooks/session-start.ts:9`; `renderRole` also by the error path at `session-start.ts:12`. `nextStep` (line 94) is private; `wait` needs it, or a smaller version, for its "Next:" line.
- `README.md` — replace line 5 ("does not notice yet when a worker stops") and line 28 ("For now a worker counts as busy...").

### Not in the spec's list, but likely to need a small change

- `src/launch.ts:113-121` — the worker's tags. A relaunch must clear the "reported" tag and must not reuse a turn number (see Settling).
- `src/hooks/session-start.ts` and `src/promote.ts` — pass the wait status to the re-brief, including the path where the status cannot be worked out.

### Not affected

- `src/guard.ts:98-104` asks only for `start`, `launch` and `finish`, so `wait` does not prompt. `hooks/guard.sh:9` does start bun for it, which is harmless. Worth one test.
- `src/finish.ts:12` refuses unless a live worker is `done`. Phase 3 finally sets that state; no code change is needed.

## Conventions

- **Naming**: kebab-case files; tests at `tests/<component>.test.ts`; plain terms effort, leg, approval. Pane options use `@soyer_`.
- **Imports**: ES modules, relative imports **with the `.ts` extension**, `node:` prefix, inline `type` imports. No runtime dependencies.
- **Error handling**: throw `Error` with a lower-case, specific message that says how to fix it; `src/cli.ts` prints `soyer: <message>` and exits 1 (unknown command: 2). `run()` never throws: 127 means not started, -1 means killed.
- **Types**: strict, `noUncheckedIndexedAccess`; interfaces for records, unions for outcomes; unknown JSON is validated by hand.
- **Comments**: few, one-line, giving a reason.
- **Testing**: `bun:test`, `setDefaultTimeout(TEST_TIMEOUT)` (30 s), `afterEach(closeAll)`, a new `createFixture()` per test, real git and a private tmux server (200x50). Tests first, per the user's instructions.
- **Formatting**: prettier at width 100, including `README.md`, `commands/*.md` and JSON; `docs/` is excluded.
- **Project rules**: use bun, not node or npm. Work only in `/Users/tinetti/Projects/soyer/.worktrees/ideation-soyer`, branch `ideation/soyer`. Log gap decisions in the implementation notes, as phases 1 and 2 did.

### Verification commands

```bash
bun test ./tests/watch.test.ts          # must stay under 100 s
bun test ./tests/pane-labels.test.ts
bun test ./tests/rebrief.test.ts
bunx tsc --noEmit
bun run lint
bun run format:check
bun test
```

## Risks

### Before starting

- **Two phase 1 files are still not committed.** `git status` shows `bunfig.toml` and `tests/fixture.test.ts` as intent-to-add only, and neither earlier commit has them. Every shipped command passes `--config=.../bunfig.toml`, so commit both.

### Settling

- **Checking the counter and then setting `done` is a race.** A prompt typed between the two leaves a false "safe to close". Do both in one tmux command: `if-shell -F -t <pane> '<turn and attempt still match>' 'set-option -p ...'`. Write the event only if it applied. Likewise, increase the counter with `set-option -p -F` and a `#{e|+|:...}` format rather than reading and writing it. The tmux manual documents both `-F` flags; test the exact formats.
- **Relaunch in the same pane.** `respawn-pane` keeps the pane id, so a slow settle from the old attempt could mark the new worker done if the turn counter restarts. Compare `@soyer_attempt` as well, or never reset the counter.
- **A turn can continue without `UserPromptSubmit`.** Another plugin's `Stop` hook can keep the worker going, and a finished background task may start a turn without a prompt event (unverified). The pane could then be `done` while the worker is busy, and `PostToolUse` as specified only acts on `attention`. Suggested: on `PostToolUse`, also leave `done` and increase the counter. Log it, since it widens the spec's table.
- **Detached means nobody sees errors.** An unreadable contract, a leg no longer in the plan or a missing worktree must end as a `needs-attention` event, not silence.
- **Where it runs**: hooks run from the plugin folder, so `place()` in `src/cli.ts:10` would find Soyer's own repo. Pass the root explicitly.
- **Pane gone during the check**: its tags cannot be read or set. Decide whether to drop the result; if the leg passed, an event is still useful.
- **Two checks at once**: `status` runs a leg's check whenever its pane is not `working` (`src/state.ts:130`). Keep the state `working` while settling, so status does not run the same check in the same worktree.

### Worker hooks

- **Exit codes**: exit code 2 from `Stop` or `UserPromptSubmit` blocks the worker. `worker.sh` must always end in 0, and print nothing to stdout.
- **`PostToolUse` runs on every tool call.** Read `@soyer_state` with one `tmux show-options -pqv` in the shell, and start bun only when it matters.
- **One prompt, two events.** `PermissionRequest` and `Notification` can both fire for the same prompt, possibly seconds apart, which would wake the orchestrator twice. Write `waiting` only when the state was not already `attention`.
- **A permitted tool that fails** may fire `PostToolUseFailure` instead of `PostToolUse` (that name exists in 2.1.358; behaviour unverified), leaving `attention` until the turn ends. Consider registering it too.
- **Pane check**: compare the pane's root, effort and leg tags with the `SOYER_*` variables.
- **`SessionStart` with source `compact`** is not in the spec's table; treat it like `clear`, unchanged.
- **`SessionEnd`** is in the table with "No change", yet tests must assert that every event in the table is registered. Suggested: do not register it, assert the rest, and log the decision.
- **`AskUserQuestion`** needs a live session to check. If that is not possible, registering `PreToolUse` for `AskUserQuestion` is safe once `waiting` is written only on a change of state. It must be a separate entry from the guard's `Bash|ExitWorktree`.
- `StopFailure`, `PermissionRequest`, `permission_prompt` and `elicitation_dialog` all appear in the installed 2.1.358 binary.

### Labels

- **Commas**: `done, safe to close` sits inside `#{?...}`, so write `#,`. The same applies to styles such as `#[fg=red,bold]`.
- **Dead and done**: `BORDER` tests `pane_dead` first, so a dead `done` pane shows `exited` today. Show `exited` only when the pane is dead and its state is not `done`.
- `display-message -p` may print `#[...]` styles as text; strip them in tests before comparing whole labels.
- `status` still calls a dead `done` pane "exited" (`src/state.ts:141`). That is about the process; no change is required.

### Events and the wait

- **The "Next:" line can break the 30-second goal.** `deriveState` runs checks for every effort and calls `gh` (up to 10 s). After a `still-checking` event at 20 s there is little time left. Use a small budget and fall back to the contract's leg order.
- **Print before deleting.** If `wait` dies in between, a repeat is better than a lost event. Ignore temporary names and unreadable files when listing events.
- **An orphaned wait blocks new ones.** If Claude Code quits and its `wait` survives, the pid file says "already waiting" but nobody will be woken. Waits after a restart were not tested (`docs/research/live-tests.md`). The spec exits only when the pane is gone. Also consider exiting when the parent process goes away; check how bun reports `process.ppid`.
- **Pid reuse**: a live pid may belong to another program. Check that it is really a `soyer wait`. Create the file exclusively, so two waits starting together cannot both win, and remove it on exit only if it is still your own. The re-brief must use the same function.
- **Which orchestrator pane**: remember the one found at the start. If another pane is promoted later, the old wait must not carry on for it.
- **tmux trouble**: `listPanes()` returns `[]` when the server is gone (exit) but throws on a timeout (retry, don't exit).
- **`exited` while still settling**: a worker can stop and quit while its check runs. The wait would report `exited`, then `done` would follow. Skip panes that are settling, or accept and log it.
- **Reported tag**: record which kind was reported. A pane reported `never-started` can start later and then exit, which must still be reported. Clear it on relaunch.
- **Pending events in status**: the failure table says status and the re-brief show kept events, but no mechanism is specified. Suggested: list them without deleting, so only `wait` consumes them.
- **Approval prompts for `wait`**: in default permission mode Claude Code may ask before running it. Consider an allow-rule tip in the README, for `wait` and `status` only.

### Tests

- **Time**: waiting for a 25 s check and a 20 s `never-started` one after the other wastes the 100 s limit. Use one fixture with several efforts, and age `never-started` by tagging an old `started_at`. `createFixture` changes `process.env`, so do not run fixtures in parallel. Slow tests need their own timeout above 30 s.
- **Leftover processes**: `settle` and `wait` are not tmux children, so `kill-server` does not stop them. End them before `close()` deletes the folder.
- The user's live tmux server must never be touched.

### Decision log check (phase 3)

- No contradictions found. Waking through a background wait, pane identity and `/clear` survival all match `docs/research/live-tests.md`. One mitigation is weaker than stated: the turn counter alone does not cover relaunches or turns that continue without a prompt.

### Outstanding manual checks

- Phase 3: three real workers (finish, permission prompt, quit); `/clear` with a wait running; quit and resume; whether `AskUserQuestion` triggers an `attention` event.
- Phase 2: answer a real `start` prompt in auto mode; decline a real `gh pr merge`; confirm `ExitWorktree` sends `action: "remove"`; confirm what `bypassPermissions` does with the hook's `deny`.
- Phase 1: whether `sessionTitle` from `UserPromptSubmit` works live, and whether the hook sees the typed `/soyer:promote`.

## Phase 2 record

Findings that still matter. The rest were resolved in code; see `docs/ideation/soyer/implementation-notes-phase-2.html`.

- **Window tags** are `@soyer_window_root` and `@soyer_window_effort`. Never put a pane tag's name on a window: panes without their own value inherit it, and `finish` would close the user's panes.
- **`#`** is legal in branch names; use `literal()` for `-n` and `-c`.
- **Launch rules**: any live worker on the current or a later leg blocks a launch (`src/launch.ts:137`). `start` also continues a branch that has no worktree. The main checkout is always refused.
- **Focus**: tmux 3.6b moves it on `swap-pane -d` when the active pane is the target; `makeMain` works around that and `keepingZoom` restores zoom.
- **Guard**: only exit code 2 blocks, and `guard.sh` turns any failure into 2. It reads only the tool's input, because a worker's own paths always contain `worktree`. A hook timeout probably lets the call through (unverified).
- **Finish**: refuses a detached worktree; git silently deletes ignored files with the worktree, which the README says.
- **Brief files** are `<effort>-<leg>.md`, which can collide between efforts, but each is written just before its launch.
- **Decision log (phase 2)**: no contradictions with logged reasons.

## Phase 1 record

Findings that still matter. See `docs/ideation/soyer/implementation-notes-phase-1.html`.

- **Toolchain**: keep TypeScript at `^6`; typescript-eslint 8.79.0 requires `<6.1.0`.
- **Paths**: git returns `/private/var/...` where `$TMPDIR` says `/var/...`; compare resolved paths, including `@soyer_root`.
- **Tracked contracts**: `load()` refuses anything git tracks under a folder that folds to `.soyer`. Every command that reads the contract, including `settle` and `wait`, must go through `load()`.
- **`locate()`** returns null only outside a git repo. A missing contract still returns its path, so check `existsSync`. Bare repos and submodules throw `NoMainCheckout`.
- **Effort ids**: `feat/a-b` and `feat-a/b` collide; validation reports it, ignoring case.
- **GitHub unknown plus a deleted branch** looks `not-started` even if the PR was merged.
- **Dead panes**: `exited` comes from `#{pane_dead}` and overrides `@soyer_state` in status.
- **Contract writes** go through `update()`, which holds `.soyer/contract.json.lock`. Phase 3 does not write the contract.
- **Bun settings**: bun must never start in the user's project without `--config` and `--tsconfig-override`; hooks `cd` to the plugin folder instead.
- **Manifests**: do not add a `repository` URL. In command files use bare `${CLAUDE_PLUGIN_ROOT}`.
- **Decision log (phase 1)**: no contradictions found.
