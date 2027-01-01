# Implementation Spec: Soyer Cooks - Phase 2: Organize

**Contract**: ./contract.md
**Estimated Effort**: M

## Technical Approach

`/soyer:organize` moves panes with tmux's `break-pane` and `join-pane`. Both keep the pane's id, options and process, so no session restarts.

It works in two steps. First a pure function takes the panes and returns where each belongs. Then a second part makes only the moves that are still needed and arranges the windows. Keeping the decision apart from tmux makes every state testable without a server, and makes a second run do nothing.

Phase 1 provides `src/cooks.ts` (who is a cook) and `src/processes.ts`. `src/layout.ts` already has the arranging, swapping and zoom handling.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **One window per effort, one for Soyer and one for hand-opened cooks** — rejected: Soyer beside the leads, or one window per cook. Closest to the layout version one already uses.
- **organize moves a hand-opened cook out of a window it shares with an editor or server, which stays behind** — rejected: leaving such windows alone. The user wants every cook in its place.
- **A cook launched for another project stays with that project, and organize leaves that project's windows alone** — rejected: treating those cooks as the new orchestrator's.
- **Sessions that have not registered are left alone and counted in a warning** — rejected: guessing from process names.
- **Try takeover, awareness and organize with real sessions separately from leads** — rejected: one trial after leads. The riskiest phase should not hold back the rest.

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/organize.test.ts`

**Playground**: the fixture's private tmux server, with cooks opened by `openCook` and efforts by `start`.

**Why this approach**: the result is pane geometry, which tmux reports as text.

**Whole suite**: `bun run test` runs the files on 4 workers and takes about 90 seconds. Use single files while building, and run the whole suite at the end.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `commands/organize.md` | The command, in the style of `commands/status.md` |
| `src/organize.ts` | Where each pane belongs, and the moves |
| `tests/organize.test.ts` | Every row below, on a real tmux server |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/cli.ts` | Add `organize` |
| `src/layout.ts` | Share the effort window's options and the arranging with `organize.ts` |
| `src/tmux.ts` | Read `@soyer_window_cooks` |
| `src/render.ts` | Role text: run `organize` when the user asks to tidy up |
| `tests/helpers/fixture.ts` | Window layouts and pane pids |
| `README.md` | The command, and the promise about the user's panes |

## Implementation Details

### Where each pane belongs

Only the tmux session that the command runs in is touched. It needs a live orchestrator in that session; without one, fail and suggest `/soyer:orchestrator`. Any cook may run it.

| Pane in this session | Goes to |
| --- | --- |
| The orchestrator | The window `soyer`. If its window also holds panes that stay, it moves to a new window |
| This project's launched cook, live or dead | Its effort's window in this session (`@soyer_window_root` and `@soyer_window_effort`), or a new one with the same name and options |
| The same, but the effort's window is in another tmux session | Stays |
| A registered cook opened by hand | The window tagged `@soyer_window_cooks`, named `cooks`, or a new one |
| The same, in a window of another project's effort | Stays |
| Another project's cook | Stays |
| A claude that has not registered | Stays; counted in a warning |
| Anything else, such as an editor, a server or a shell whose claude has quit | Stays |

A window that holds a pane which stays is never renamed or arranged, unless it is the effort's or the `cooks` window.

### Moving

1. Note the pane that has the focus in this session, and whether its window is zoomed.
2. Make the moves. Use `-d` everywhere. Open a new window with `break-pane`, after Soyer's. Before each `join-pane`, arrange the target window, so that there is room.
3. Arrange: effort windows with the current leg's pane large on the left and the others on the right in descending order of leg; the `cooks` window with `tiled`; nothing for a window with one pane. The current leg's pane is the live one with the highest leg number, or the highest dead one.
4. If the focused pane moved, select its new window and the pane. Otherwise the selection must be as it was. Restore the zoom only if the window kept its panes.
5. Print one line per window that changed, then the warning. Print "Everything is already in place" if nothing did.

If a move fails, for example because the terminal is too small, go on with the others, name the panes that stayed and exit with 1. A failed move leaves the pane where it was.

`break-pane` from a window whose name was set by Soyer leaves the name behind. Turn automatic naming back on for a window that Soyer's pane has left.

**Feedback loop**:

- **Playground**: `tests/organize.test.ts`
- **Experiment**: every row above; 0, 1 and 5 hand-opened cooks; the focused pane moving and staying; a zoomed window; 80 and 200 columns; a second run
- **Check command**: `bun test ./tests/organize.test.ts`

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/organize.test.ts` | Every row of the table; geometry of each window; the same pid in every pane before and after; focus; an editor stand-in that keeps its window; a second run leaves `#{window_layout}`, window ids and names identical; no orchestrator; a move that fails |

### Manual Testing

Covered by the contract's first trial. List it in the PR as outstanding.

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Moves | No room | Small terminal, many cooks | Some panes stay | Arrange before each join; report and go on |
| Moves | Pane closed meanwhile | User closes one | One move fails | Ignore it if the pane is gone |
| Moves | Window disappears | Its last pane moved out | Stale window id | Look windows up again after each move |
| Focus | User looks at another window afterwards | The active pane changed | Typing into the wrong session | Restore and test the focused pane |
| Tags | Effort tags inherited from a window | A pane without its own value reads the window's | The user's pane is treated as a cook | Keep the separate `@soyer_window_*` names |

## Validation Commands

```bash
bunx tsc --noEmit
bun run lint
bun run format:check
bun run test
```
