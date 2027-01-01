# Implementation Spec: Cook Command - Phase 2, Forms that use the conversation

**Contract**: ./contract.md
**Estimated Effort**: M

Needs phase 1. Checked against `main` at 79396d8, reviewed and corrected on 2027-01-01.

## Technical Approach

The parser already recognises every form. This phase makes `task` print the right instructions for each, and lets `cook` accept a prompt or a brief that Claude wrote. The wording of the instructions comes from `bin/pane` in claude-tmux, where it has been tried with real sessions, so adapt that and do not start afresh.

`< /command` is different: `task` itself runs the command with `claude -p` and keeps its output as the task's text. From there it is an ordinary prompt.

All of these often give a prompt that is a slash command, such as `/ideation:execute-spec …` or `/goal …`. Claude Code only runs it if it is the whole first prompt, but Soyer's brief is the first prompt now. So for such a leg, the brief goes into `--append-system-prompt` and the leg's prompt is passed alone.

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

**Inner-loop command**: `bun test ./tests/cook-forms.test.ts ./tests/cook-slash.test.ts`

**Playground**: The test suite, whose `claude` stub records its arguments

**Why this approach**: What matters is the exact text and arguments passed on. Whether Claude follows the instructions is checked with real sessions.

## File Changes

### New Files

| File Path | Purpose |
| --- | --- |
| `tests/cook-forms.test.ts` | Instructions, briefs and `< /command` |
| `tests/cook-slash.test.ts` | Slash-command prompts |

### Modified Files

| File Path | Changes |
| --- | --- |
| `src/task.ts` | Instructions for each form; running a command for its output |
| `src/cook.ts` | `prompt`, `brief`, `model` and `reasoning` in the choice, as the form allows |
| `src/launch.ts` | Split the brief from a slash-command prompt; add the handoff brief to the cook's brief |
| `bin/worker.sh` | Accept a prompt file |
| `commands/cook.md` | The other forms in `argument-hint` |
| `tests/helpers/fixture.ts` | Let the `claude` stub answer `-p` with a given output and exit code |
| `README.md` | The forms |

## Implementation Details

### Slash-command prompts

Do this first.

```typescript
/** Whether Claude Code would run this prompt as a command. A second slash means a path. */
export const isSlashCommand = (prompt: string) => /^\/[\w:-]+(\s|$)/.test(prompt);
```

- For such a leg, `renderBrief()` leaves out the prompt, and says instead: "Your first prompt is a command that does this leg." Write the prompt to its own file in `.soyer/briefs/`, and pass it to `worker.sh`:

```sh
# worker.sh <session name> <brief file> <prompt file, or empty> [claude options]
[ -n "$prompt" ] && exec claude --name "$name" "$@" --append-system-prompt "$brief" -- "$prompt"
exec claude --name "$name" "$@" -- "$brief"
```

- This applies to every leg, planned ones too. A planned leg whose prompt is a command does not run it today.
- `open()` in `src/launch.ts` starts leads with `worker.sh` too, so it passes an empty prompt file for them.
- The separate brief keeps the other sections, `ASKING` included.
- A prompt file that cannot be read, or is empty, is an error in the pane, as for the brief.

**Feedback loop**:

- **Playground**: `tests/cook-slash.test.ts`
- **Experiment**: `/goal x`, `/a:b`, `/goal` and a newline with more text, `/etc/hosts is wrong`, ` /goal` with a leading space, with a handoff brief, and a relaunch; compare the stub's recorded arguments
- **Check command**: `bun test ./tests/cook-slash.test.ts`

### Instructions for each form

| Form | Text goes to Claude as | `cook` requires | `cook` refuses | The leg's prompt |
| --- | --- | --- | --- | --- |
| `prompt` | The cook's prompt | | `prompt`, `brief` | The typed text |
| `request` | A request to write a prompt from | `prompt` | `brief` | Claude's prompt |
| `prompt` with `--handoff` | The cook's prompt, to write a brief for | `brief` | `prompt` | The typed text |
| `request` with `--handoff` | A request to write both from | `prompt`, `brief` | | Claude's prompt |
| `suggested` | Nothing; find the last suggestion | `prompt` | `brief` | The suggested command |
| `command` | The output, already the prompt | | `prompt`, `brief` | The output |
| `command` with `--handoff` | The output, to write a brief for | `brief` | `prompt` | The output |

Every form still asks for `goal`, files, and perhaps `branch` and `check`, in the same one call. The prompt and the brief follow the lines, each after its separator. This shape ran without a prompt, with a code block that has braces and quotes in it:

```sh
COMMAND cook <id> 2>&1 <<'SOYER_COOK_CHOICE_END_9d27f4'
branch: feat/phase-2
goal: Build phase 2
=====SOYER-PROMPT=====
/ideation:execute-spec docs/ideation/x/spec-phase-2.md
=====SOYER-BRIEF=====
# What was decided
SOYER_COOK_CHOICE_END_9d27f4
```

`model: ` and `reasoning: ` lines are allowed for `suggested` only. The end marker is never `EOF`, because a prompt or brief may have such a line.

Adapt these rules from `bin/pane`:

- **Prompt rules:** only what the request asks for; the concrete path, branch or name for every reference to the conversation; as short as that allows; only the command if the request asks for one. Before the call, reread it as someone who has seen nothing else.
- **Brief rules:** Markdown, at most 60 lines: goal, paths, branches, commands, decisions and why, current state, known pitfalls. Nothing about committing or reporting.
- **Unknown references:** start nothing, name what is unclear and ask. Anything else that is left open is for the cook to decide.

And add one of Soyer's own, when the session's folder is not clean or its branch has commits that the remote's default branch lacks:

- **Files that the cook will not have:** its worktree starts from the remote's default branch. For a file that is only in this folder, give the absolute path, and say that it is not in the cook's worktree.

For `suggested`:

- The suggestion is the command that Claude most recently suggested before this message. If there is none, or it is unclear which, start nothing and list the candidates.
- A slash command, or `claude` with a prompt: the prompt is that command, unchanged. Pass `model` and `reasoning` only if the suggestion named them, and only if the user typed no flag for them.
- Any other shell command is not work for a cook: say that `/tmux:pane ^` runs it.

### Briefs

The cook cannot read files outside its own folder without asking the user, in `default` and `acceptEdits` mode. So the brief's text goes into the cook's own brief, and the file is a record:

- `cook` writes it to `.soyer/handoffs/<effort id>.<leg id>.md` in the main checkout, which git ignores, after the effort is saved and before the worktree. It stays there after `finish`.
- `renderBrief()` adds a section if that file exists: "Handoff brief from the session that started this (also in <absolute path>):", and then its text. A relaunch gets it the same way.
- The leg's prompt stays exactly what the user typed or Claude wrote. Do not add the path to it, as `bin/pane` does: after a slash command, that would become part of its arguments. For such a leg, the section is in the system prompt with the rest of the brief.

### `< /command`

**Pattern to follow**: the `claude -p` part of `bin/pane`

1. Run it in the project's main checkout:
   `claude -p --no-session-persistence --append-system-prompt "<as in bin/pane, with SOYER_COMMAND_FAILED:>" -- "<command>"`, with stdin empty.
2. Remove `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, `TMUX`, `TMUX_PANE` and every `SOYER_` variable from its environment, so that its hooks leave the labels, states and roles of this pane alone. `run()` has no option for that, so start it as `env -u <name> … claude -p …`.
   Give `run()` a `timeoutMs` of 10 minutes, because its default is 10 seconds. It already closes stdin.
3. Use the trimmed output as the task's text. It fails if it timed out, the exit code is not 0, the output is empty, or it contains `SOYER_COMMAND_FAILED:`; then no task is saved and the error gives the reason.
4. Do the state checks of phase 1 first, because the command really runs and may take minutes.
5. The instructions show the output between markers, and say that it is the cook's prompt and not for Claude to carry out.

**Feedback loop**:

- **Playground**: `tests/cook-forms.test.ts`, with the stub answering `-p`
- **Experiment**: output of one line, several lines, one that starts with `/`, none, the failure marker, exit code 1; and each form with a field that it requires missing, and one that it refuses present
- **Check command**: `bun test ./tests/cook-forms.test.ts`

## Testing Requirements

| Test File | Key cases |
| --- | --- |
| `tests/cook-forms.test.ts` | Every row of the forms table; the instructions contain the text, the task's id and one call; the brief's text and absolute path are in the cook's brief, the file exists, and `git status` is clean; a prompt with a line `EOF` and one with a separator line in it; flags of the user win over those of a suggestion; the child of `< /command` has none of the removed variables, and a failure leaves no task, effort or worktree |
| `tests/cook-slash.test.ts` | The experiments above; the brief in the system prompt has the goal, decisions, check and any handoff brief, and the command's arguments are as typed; other prompts are passed as before |

### Manual Testing

With real sessions, from a hand-opened pane, before the contract's trial. The session that runs the build does these, after the automated build. Add the results to `docs/research/live-tests.md`.

- [ ] A cook that was given a slash command runs it, can say which leg it does, and still can after `/clear`
- [ ] `< request` that refers to "the second option" names it in the prompt
- [ ] `^` after Claude suggested a slash command
- [ ] `--handoff` in `default` mode, and the cook uses the brief without asking for permission
- [ ] `< /command` whose output is a `/goal` line
- [ ] `< /command` that takes over two minutes: does Claude still get the instructions and call `cook`? If not, name the limit in the README
- [ ] `< do that` in a new session gets a question and starts nothing

If the brief does not survive `/clear` in the system prompt, stop and tell the user: the other way is the session-start hook, which the contract rejected as more work.

## Failure Modes

| Component | Failure Mode | Trigger | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| Instructions | Claude does the work itself | It reads the request as its own | No cook, and changes in the wrong folder | The instructions say so first; the manual test checks it |
| Instructions | An approval prompt after a question | `allowed-tools` holds only for the turn of the command | The user approves one Bash call | Accepted; the README says so |
| `suggested` | The wrong command | Several suggestions | The wrong work starts | It lists candidates when unclear; the reply shows the prompt |
| `< /command` | It takes over two minutes | A long command | Claude Code may move it to the background or stop it | Nothing is saved until it ends; the README says so |
| `< /command` | It needs a permission | `-p` cannot ask | The command fails | The error gives its output |
| `< /command` | It changes files | The command is not read-only | Changes in the main checkout | The README says that it really runs |
| Slash prompt | The command is not installed in the cook | A project command that is not on the default branch | Claude Code says that it is unknown | The cook stops, and its label says that it needs attention |
| Slash prompt | Very long brief | Many decisions | The argument could be too long for the system | Accepted; macOS allows about 1 MB |

## Validation Commands

```bash
bun test ./tests/cook-forms.test.ts ./tests/cook-slash.test.ts
bun run typecheck && bun run lint && bun run format:check
bun test --parallel=4 --shard=1/2
bun test --parallel=4 --shard=2/2
claude plugin validate .
```

---

_This spec is ready for implementation once phase 1 is done. Follow the patterns and validate at each step._
