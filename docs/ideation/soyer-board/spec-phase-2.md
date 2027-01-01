# Implementation Spec: Soyer Board - Phase 2: Popup and jump

**Contract**: ./contract.md
**Estimated Effort**: M

## Technical Approach

Prefix then S opens a tmux popup that runs `soyer board`. It is a small full-screen program without dependencies: it reads the panes every second, draws a list and waits for a key. Enter moves the client that opened it to the chosen pane.

Drawing is a pure function from data, size and cursor to lines of text, so most of it is tested without a terminal. The list comes from `boardCooks()` and `cookStatus()` of phase 1. This phase decides nothing about what needs the user.

`tests/wording.test.ts` fails if the README, a command, a hook description or a message in `src` says "orchestrator". Everything that people or sessions read says Soyer instead. Names inside the code, such as `src/orchestrator.ts`, the role tag and the CLI subcommand, keep the word, and so do these specs when they mean the code.

Tested in tmux 3.6b on 2026-12-31: a popup refreshes while open; `switch-client -c <client> -t <pane>` from inside it reaches any pane of any session and the popup closes; `display-popup` does not expand `#{client_name}` itself, so `run-shell` has to; with `-E`, Escape goes to the program; a key bound through `if-shell` on a session option opens a popup in that session and shows a message in another.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **A popup running a small Soyer program** — rejected: tmux's `display-menu`. It does not scroll, and silently fails to open when taller than the terminal.
- **Cooks that need the user come first in the popup, then the plan** — rejected: plan order only. Prefix, S, Enter reaches the first one that needs the user.
- **Anything that needs the user counts until they visit its pane** — rejected: counting prompts until Claude Code reports an answer. A seen one stays listed.
- **Soyer sets up the status line and key at takeover** — rejected: lines the user pastes into their tmux config. The key belongs to the whole tmux server, so it acts only in a Soyer's session.
- **The count covers one Soyer, in its own tmux session** — rejected: one total in every tmux session. The popup follows the same rule.

Out of scope: launching, merging or finishing from the popup, several Soyers in one popup, mouse support and filtering by text.

## Feedback Strategy

**Inner-loop command**: `bun test ./tests/board-popup.test.ts`

**Playground**: the pure renderer for layout, and `attachClient()` from phase 1 for the real popup.

**Why this approach**: layout mistakes show up as text in milliseconds, and only keys and jumps need a client.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `src/popup.ts` | Reads, draws, handles keys and jumps |
| `src/render-board.ts` | Data to lines |
| `tests/board-popup.test.ts` | Layout, keys and jumps |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/board-setup.ts` | Bind the key |
| `src/cli.ts` | The internal command `board <client> <session-id>` |
| `tests/board-setup.test.ts` | The key: free, taken, already Soyer's, in a session without a Soyer, two Soyers |
| `README.md` | The key and the popup |

### Deleted Files

None.

## Implementation Details

### Layout

```
Soyer: my-app                     2 need you · 1 running

NEEDS YOU
> ! feat-login / 3 build   asked a question        4m
  ! window editor          stopped                 1m
  · fix-cache / 2 tests    check failed · seen    12m

COOKS
    feat-export / lead     waiting for its legs
    feat-export / 1 plan   working

OPENED BY HAND
    window notes           open

Enter go to pane   Esc close
```

```typescript
export interface BoardRow { pane?: string; text: string; heading?: boolean }
export function boardRows(cooks: BoardCook[], now: number): BoardRow[];
export function renderBoard(
  view: { title: string; rows: BoardRow[]; message?: string },
  size: { width: number; height: number },
  cursor: string | undefined,
): string[]; // exactly `height` lines, none wider than `width`
```

**Key decisions**:

- NEEDS YOU lists unseen needs first and then seen ones, each oldest first. A cook appears in one section only.
- Other cooks are in the order of `cookTree()`: by effort, the lead first and then the newest leg.
- States differ by text and symbol, not only by color: `!` needs the user, `·` seen.
- Times are `<1m`, `4m`, `2h` or `3d`.
- The title and the last line stay in place while the list scrolls. The cursor stays in view and on the same pane when the list changes. If that pane is gone, it moves to the nearest row.
- With no cooks the popup says so and names `/soyer:status`.
- Window names and ids come from outside, so remove control characters, and cut text by display width with `Bun.stringWidth`.

**Feedback loop**:

- **Playground**: renderer tests without tmux
- **Experiment**: 0, 1 and 60 cooks at 80x24, 100x30 and 30x8; wide characters and an escape code in a window name
- **Check command**: `bun test ./tests/board-popup.test.ts`

### Popup program

| Key | Action |
| --- | --- |
| Up, Down, k, j | Move, stopping at the ends |
| Enter | Go to the pane |
| Escape, q, Ctrl-C | Close |

**Implementation steps**:

1. Read the root from the session's `@soyer_board_root`, and the project's name from its contract. If the contract can't be read, use the folder's name.
2. Draw once from the first read, before anything slower.
3. Set raw mode, and hide the cursor. Restore both on every way out, including SIGHUP and SIGTERM.
4. Redraw each second, on a key and on a resize. If tmux does not answer, keep the last list and say how old it is.
5. On Enter, check that the pane still exists. Then mark its need as seen and run `switch-client -c <client> -t <pane>`. Exit if that worked; otherwise stay open and show `That pane is gone`.

**Key decisions**:

- A lone `\x1b` closes, and `\x1b[A` or `\x1bOA` is an arrow. Input can arrive in one piece or several, so wait 50 ms after a lone `\x1b`.
- Mark as seen only for a pane that the client really moved to.

**Feedback loop**:

- **Playground**: two attached clients on the fixture's server
- **Experiment**: open from a window in an unrelated folder; jump within the window, to another window and to another session; close the chosen pane while the popup is open; shrink the client; measure from the key to the first drawn list
- **Check command**: `bun test ./tests/board-popup.test.ts`

### Key

```
bind-key -T prefix S if-shell -F '#{@soyer_board_root}' \
  { run-shell -b "tmux display-popup -c '#{client_name}' -E -w 80% -h 80% \"#{@soyer_board_command} board '#{client_name}' '#{session_id}'\"" } \
  { display-message "Soyer is not running in this tmux session" }
```

**Key decisions**:

- The binding is the same text for every Soyer, because the command comes from a session option. A second Soyer or a plugin update needs no new binding.
- It is free if `list-keys -T prefix S` prints nothing, and Soyer's own if it mentions `@soyer_board_root`. Otherwise leave it and return a warning that names the key and says how to bind another one.
- It stays when a board is removed, because another Soyer may use it. In a session without one it shows only the message.
- `@soyer_board_command` is quoted for a shell, and here passes through two. Test it with a path that holds a space and a quote.

## Testing Requirements

| Test File | Coverage |
| --- | --- |
| `tests/board-popup.test.ts` | Contract criterion 5 |
| `tests/board-setup.test.ts` | The key's part of criterion 4 |

**Key scenarios**:

- Prefix S, then Enter, reaches the first cook that needs the user, within 1 second to the first list
- Two clients on two sessions: only the one that opened the popup moves
- 60 cooks in a 24-row terminal: the last one can be reached and opened
- Prefix S in a session without a Soyer shows only the message
- A refresh does not change how long a cook has been waiting

### Manual Testing

- [ ] Open the popup over a busy Claude session in the user's terminal, and close it with Escape
- [ ] Jump to a launched cook and to a hand-opened one

## Error Handling

| Error Scenario | Handling Strategy |
| --- | --- |
| The pane is gone | Say so and stay open |
| The client is gone | Exit |
| bun cannot start | tmux shows the error and closes the popup; the status line says that the count stopped |
| The session has no board any more | Exit with one line |

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Jump | Both terminals move | Two clients share one tmux session | tmux shows the same window in both | Accept: that is how tmux sessions work |
| Popup | Terminal too small | Fewer than 8 rows or 30 columns | Little is readable | Draw the title and the rows that fit, and never fail |
| Keys | Escape read as an arrow | A slow connection splits the code | The popup closes | Wait 50 ms after a lone `\x1b` |
| List | Row moves under the cursor | A cook changes state as the user presses Enter | Wrong pane | The cursor follows the pane, not the row |

## Validation Commands

```bash
bun run typecheck
bun run lint
bun run format:check
bun test ./tests/board-popup.test.ts
bun test ./tests/board-setup.test.ts
bun test ./tests/wording.test.ts
bun run test
```

## Rollout Considerations

The key is bound at the next `/soyer:soyer` or session start. To remove it, run `tmux unbind-key S`. Until 1.x there is no upgrade path between versions, so do not recognize or convert anything of an earlier build. The user tries the count and the popup with real sessions after this phase. Cooks that Soyer launches use the installed plugin and not `--plugin-dir`, so a trial with launched cooks needs a release (see Releasing in the README). Before one, only Soyer's own session and hand-opened sessions can be tried, each started with `--plugin-dir`.
