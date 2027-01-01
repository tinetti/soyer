# Soyer's status board: two architectures

> **Outcome, 2026-12-31: neither option was chosen.** The board will be a count in tmux's status line plus a popup that lists the work and jumps to a worker. tmux is on screen in every window and outlives each Claude session, so this needs neither Claude Code's pane API (Option A) nor a separate program that takes over launches and approvals (Option B). The rest of this document is kept as it was written before that decision.

Written on 2026-12-31 as input for an adversarial review. Nothing here is built or decided, and this document makes no recommendation.

- **Option A, inside Claude Code:** Soyer stays a Claude Code plugin, and draws the board in a pane that Claude Code places beside the chat.
- **Option B, Soyer as the program:** `soyer` is its own terminal program. It opens a tmux session with its board beside an orchestrator chat, and runs Claude Code sessions in tmux panes.

A third idea, Soyer embedding Claude Code in its own interface, was set aside: Soyer would have to rebuild terminal handling, or Claude Code's chat, prompts and permissions.

## The problem

One developer runs several Claude Code sessions on one project, in tmux. They chose two reasons for wanting a board:

- **Losing the big picture:** which efforts and legs are done, running or still to come.
- **Workers stuck unnoticed:** a worker waits on a question or has stopped, and they find out late.

They did not choose "running `/soyer:status` interrupts the chat" as a reason. No specific incident has been recorded for either reason.

## What Soyer is today

A Claude Code plugin of about 2,500 lines of TypeScript, run by bun, with no runtime dependencies.

| Part | Where | Depends on Claude Code? |
| --- | --- | --- |
| Plan, in `.soyer/contract.json` | `src/contract.ts` | No |
| Progress, worked out from git, GitHub, tmux and each leg's check | `src/state.ts` | No |
| Creating worktrees, windows and worker panes | `src/launch.ts`, `src/layout.ts` | Only in that it starts `claude` |
| Worker states (working, attention, done), stored as tags on tmux panes | `src/hooks/worker-state.ts`, `src/tmux.ts` | Yes, its hooks report them |
| Running a leg's check when a worker stops | `src/settle.ts` | Started by a hook |
| Approval before launches, merges and worktree deletion | `src/guard.ts` | Yes, it uses Claude Code's permission prompt |
| Re-briefing the orchestrator after `/clear` | `src/hooks/session-start.ts` | Yes |
| Waking the orchestrator when a worker stops | `src/wait.ts` | Yes, through a background command |

The orchestrator is a Claude Code session in its own tmux window, named `soyer`. A project has one at a time.

## Requirements for either option

The user agreed to these during the interview, **before** raising Option B:

1. A worker's state change shows within 5 seconds, without a model turn.
2. The board shows every effort and its legs, in plan order. An effort whose PR is merged collapses to one line.
3. Things that need attention are easy to spot: they differ by symbol and text as well as color, and a "N need you" count stays visible while the board scrolls.
4. Checks re-run only when something changes (a worker stops, a new commit, a changed plan) or on a manual refresh, and never while that effort's worker is busy. PRs are looked up every minute.
5. Selecting a leg that has a worker jumps to its tmux pane.
6. The tmux window name shows the count, such as `soyer !2`, so that it is visible from other windows in the session.
7. The board opens on promote and returns after `/clear`, a resume or a restart. Worker sessions never show it.
8. If a refresh fails, the last good board stays, marked stale with its age and the reason.

Requirement 7 was worded for Option A. Under Option B it becomes "the board is there whenever `soyer` is running".

```
feat-login       no PR
 ✓ 1 design
 ✓ 2 tests
 ! 3 build    needs answer
 ○ 4 pr

✓ fix-cache      PR #42 merged
```

## Option A: inside Claude Code

### How it works

- The plugin gains a hooks module, named under `modules` in `hooks/hooks.json`, beside its existing shell hooks.
- The module opens a pane, and a timer in it runs a Soyer command for the current state and redraws.
- Everything else stays as it is. You start Claude Code, run `/soyer:promote`, and approve each launch in Claude Code's prompt.

### For

- It adds to what exists, and changes none of Soyer's approval, waking or planning flows.
- The plan, the conversation and the board are in one place, with nothing new to start.
- Claude Code handles drawing, layout, scrolling and input, so Soyer needs no terminal interface of its own.
- It is what the user first asked for.

### Against

- **Placement depends on Claude Code.** The pane sits beside the chat only in the fullscreen layout, which the API's documentation says is off by default in tmux. Otherwise it is drawn above the prompt. A pane that opens by itself needs 144 columns, or 110 once the user has asked for it. The user has fullscreen on and 171-column windows, but a split window is too narrow.
- **It lives and dies with one session.** If the orchestrator exits, the board goes too, while the workers keep running.
- **It ties Soyer to Claude Code's hooks module API**, which Soyer does not control. Soyer uses none of it today.
- The module has no Node or DOM access and reaches everything through Claude Code's API, so it cannot simply import Soyer's code. It has to run the CLI and read its output.
- It is visible only in the orchestrator's window. Requirement 6 exists to make up for that.

## Option B: Soyer as the program

### How it works

- You run `soyer` in a project. It creates or joins the project's tmux session, and shows its board in a pane beside an orchestrator chat.
- The board is a long-running program that uses Soyer's existing code directly.
- Workers are still ordinary Claude Code sessions in tmux panes.
- You launch a worker with a key on the board. Pressing it is the approval.
- A smaller Claude Code plugin remains. Its hooks report worker states, guard merges and worktree deletion, and re-brief the orchestrator chat after `/clear`.

### For

- The board doesn't depend on any Claude Code session, layout or width. It stays up through `/clear`, a crash or a restart of the orchestrator chat.
- It uses Soyer's existing state code in the same process and language.
- Launching needs no model turn.
- A long-running process could replace the background `wait` for noticing workers that exited or never started.
- It could later run agents other than Claude Code. Nobody has asked for that.

### Against

- **Soyer must build and maintain a terminal interface:** drawing, resizing, scrolling, keys and mouse. That means a first runtime dependency, or hand-written terminal code.
- **It is two systems, not one.** The plugin is still needed, so there are two things to install and keep at matching versions.
- **Approvals split in two.** The current guard sees only commands that Claude runs. Launches from the board need their own confirmation, and the overlap warning, which today appears only in the guard's prompt, must be shown there too.
- **The chat and the board can disagree.** If the user launches from the board, the orchestrator chat must be told, or its advice will be out of date.
- **It changes more than was asked for.** Promotion, approvals, waking and the way Soyer starts are all affected, and the version just merged was built around the current ones.
- The board takes width from the orchestrator chat all the time, or needs its own window, where it is no longer beside the chat.

## Side by side

| | A: inside Claude Code | B: Soyer as the program |
| --- | --- | --- |
| How you start | `claude`, then `/soyer:promote` | `soyer` |
| Who draws the board | Claude Code | Soyer |
| If the orchestrator chat exits | Board gone, workers continue | Board and workers continue |
| If the board fails | Chat continues | Chat and workers should continue, as separate tmux panes |
| Approving a launch | Claude Code's prompt | A key on the board, plus the guard for launches by Claude |
| Visible from other windows | Only the `soyer !2` name | The same, unless the board is shown in more places |
| Main outside dependency | Claude Code's hooks module API | A terminal interface library, if one is used |
| Claude Code plugin | The whole product | Still needed, but smaller |
| Changes to existing behaviour | Few | Many |

## What is known, and how

**Checked on this machine, with Claude Code 2.1.358:**

- A throwaway plugin with both shell hooks and a pane module passes `claude plugin validate`.
- The user's settings have `tui` set to `fullscreen`, and their tmux windows are 171 columns wide.
- Soyer's hooks, wait and approvals work in tmux, as recorded in [live-tests.md](../live-tests.md) and the tests.

**Read in the API's documentation, not tried:**

- The width and layout rules for panes, timers, running commands, and scrolling.
- `/clear` raises no new `session.start` for a hooks module. Whether an open pane survives `/clear` is not known.

**Assumed, and not tested at all:**

- Option A's pane works well in tmux while the chat is busy, and its module can switch tmux to another pane.
- Option A's pane comes back after a resume or restart without the user doing anything.
- Option B's board can sit beside the orchestrator chat without making either too narrow.
- Option B's terminal interface is small enough to maintain.
- The orchestrator chat can be kept in step with launches made from Option B's board.

## Possible middle path

Build only the board from Option B, as `soyer board`, in a tmux pane beside today's orchestrator. Promotion, approvals and waking stay as they are. It gives up Option A's native pane and takes on Option B's terminal interface, but puts off the rest of Option B. It is listed so that the review can attack it too, including the claim that it can be separated from the rest.

## Questions for the review

1. Does either option fix "workers stuck unnoticed" better than the `soyer !2` window name alone?
2. Is the board needed at all, or would the window name plus the existing `/soyer:status` be enough?
3. Which assumptions above would sink an option if they were false, and what is the cheapest test of each?
4. Does Option B solve a problem the user has, or one that came from working through Option A's limits?
5. How likely is Claude Code to change in a way that breaks each option? Option B still relies on its hooks.
6. Is a key press on the board as safe an approval as Claude Code's prompt?
7. If Option A is built first and Option B follows, how much is thrown away? And the other way round?
8. What is missing from this document that would change the answer?
