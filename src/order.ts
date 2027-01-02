import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { load, locate, MODELS, REASONING } from "./contract.ts";
import { isLive } from "./cooks.ts";
import { hasOwnWork } from "./git.ts";
import { processes } from "./processes.ts";
import { ASKING, COMMAND } from "./render.ts";
import { run } from "./run.ts";
import { type Form, parseRequest, type Request, startsCook } from "./syntax.ts";
import { listPanes, ownPane, type Pane } from "./tmux.ts";

/** A cook that the user asked for with /soyer:cook, until Claude has worked out the rest. */
export interface Order extends Request {
  id: string;
}

const DAY_MS = 24 * 60 * 60_000;

/** The command file puts this on the last line, because Claude Code cuts the text at a ```. */
const COMPLETE = "SOYER_COOK_ARGS_COMPLETE";

/** The lines before the cook's prompt and brief in what Claude sends. */
export const PROMPT_LINE = "=====SOYER-PROMPT=====";
export const BRIEF_LINE = "=====SOYER-BRIEF=====";

/** Whether Claude has to send the cook's prompt, instead of Soyer having it already. */
export const isWritten = (form: Form) => form === "request" || form === "suggested";

/** A command that somebody typed after < may do real work first. */
const COMMAND_LIMIT_MS = 10 * 60_000;
/** How long that command may clean up once it is stopped. */
const COMMAND_GRACE_S = 5;
const COMMAND_FAILED = "SOYER_COMMAND_FAILED:";

const folder = (root: string) => join(root, ".soyer", "orders");
const open = (root: string, id: string) => join(folder(root), `${id}.json`);
const started = (root: string, id: string) => join(folder(root), `${id}.started.json`);

/** Saves what the user typed after /soyer:cook, and returns what Claude has to do with it. */
export async function order(cwd: string, raw: string): Promise<string> {
  const lines = raw.replace(/\n$/, "").split("\n");
  if (lines.pop() !== COMPLETE)
    throw new Error(
      "the text was cut short, probably by ``` in it. Put the text in a file and refer to that",
    );
  const request = parseRequest(lines.join("\n"));

  const place = await locate(cwd);
  if (!place)
    throw new Error(`${cwd} is not in a git repo; type this in a session of the project instead`);
  await load(place.path);
  await findSoyer(place.root);

  // Only now, because the command really runs and may take minutes.
  if (request.form === "command") request.text = await outputOf(place.root, request.text);
  const saved: Order = { id: crypto.randomUUID(), ...request };
  makeFolder(folder(place.root));
  removeOld(place.root);
  write(open(place.root, saved.id), saved);
  const writes = request.form === "request" || request.handoff;
  return renderInstructions(saved, writes && (await hasOwnWork(cwd)) ? cwd : null);
}

/** Runs a slash command in a claude of its own, and returns what it printed. */
async function outputOf(root: string, command: string): Promise<string> {
  // Its hooks would otherwise change the labels, state and role of this pane.
  const unset = [
    ...["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "TMUX", "TMUX_PANE"],
    ...Object.keys(process.env).filter((name) => name.startsWith("SOYER_")),
  ].flatMap((name) => ["-u", name]);
  const rules =
    "A script passes your final message, verbatim, to a new claude session as its first prompt. " +
    "Carry out the user's command, then reply with only its output. If the command produces a " +
    "prompt or command for the user to paste or run, reply with exactly that text, unchanged. Add " +
    "no introduction, code fence, notes or reminders. If this is no command but text that begins with a path, do not act on it. If the command does not exist, cannot be " +
    `completed, or has nothing to pass on, reply with only one line: ${COMMAND_FAILED} and the reason.`;
  const { code, stdout, stderr, timedOut } = await runUntilStopped(
    [
      ...(["env", ...unset, "claude", "-p", "--no-session-persistence"] as [string, ...string[]]),
      ...["--append-system-prompt", rules, "--", command],
    ],
    { cwd: root, timeoutMs: COMMAND_LIMIT_MS, graceS: COMMAND_GRACE_S, keepOutput: true },
  );
  const text = stdout.trim();
  if (timedOut)
    throw new Error(`${command} did not finish in ${COMMAND_LIMIT_MS / 60_000} minutes`);
  if (code !== 0)
    throw new Error(
      `${command} failed: ${text || stderr.trim() || `claude exited with status ${code}`}`,
    );
  if (!text) throw new Error(`${command} printed nothing`);
  const failed = text.lastIndexOf(COMMAND_FAILED);
  if (failed !== -1)
    throw new Error(
      `${command} gave no prompt: ${text.slice(failed + COMMAND_FAILED.length).trim()}`,
    );
  if (startsCook(text))
    throw new Error(
      `${command} printed a /soyer:cook line, and a cook with that would start another one. Type ` +
        `that line yourself: ${text}`,
    );
  return text;
}

/** Runs a command that does not outlive this process, if that is told to stop. */
async function runUntilStopped(...[argv, options]: Parameters<typeof run>) {
  const controller = new AbortController();
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  const stop = (signal: NodeJS.Signals) => {
    controller.abort();
    process.exit(128 + constants.signals[signal]);
  };
  for (const signal of signals) process.on(signal, stop);
  try {
    return await run(argv, { ...options, signal: controller.signal });
  } finally {
    for (const signal of signals) process.off(signal, stop);
  }
}

/** The pane of the project's live Soyer, and the one that this runs in. */
export async function findSoyer(root: string): Promise<{ soyer: Pane; own: string }> {
  const own = ownPane();
  if (!own) throw new Error("not inside tmux. Start Claude Code in a tmux session and try again");
  const [panes, table] = await Promise.all([listPanes(), processes().catch(() => null)]);
  const soyer = panes.find((pane) => pane.root === root && isLive(pane, table));
  if (!soyer)
    throw new Error("this project has no Soyer. Run /soyer:soyer in a Claude session first");
  return { soyer, own };
}

/** An order, or the effort that it has started. That is empty while another call is claiming it. */
export function readOrder(root: string, id: string): Order | { effort: string } {
  const again = "ask the user to type /soyer:cook again";
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`${id} is not the id of an order; ${again}`);
  const found = read(open(root, id));
  if (found) return found as unknown as Order;
  const claimed = read(started(root, id));
  if (claimed) return { effort: typeof claimed.effort === "string" ? claimed.effort : "" };
  throw new Error(`there is no order ${id}, because it is too old; ${again}`);
}

/** Takes an order for an effort, which only one call can do. Returns whether this one did. */
export function claimOrder(root: string, order: Order, effort: string): boolean {
  try {
    renameSync(open(root, order.id), started(root, order.id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  write(started(root, order.id), { ...order, effort });
  return true;
}

/** Gives back an order whose effort could not be saved. */
export function releaseOrder(root: string, order: Order): void {
  // Without the effort that claimOrder() added, or the order would still count as claimed.
  write(started(root, order.id), order);
  renameSync(started(root, order.id), open(root, order.id));
}

/** Makes a folder in .soyer. */
export function makeFolder(path: string): void {
  try {
    // Not recursive: if .soyer is gone, so is the project's plan, and git would not ignore a new one.
    mkdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/** Removes what nobody will come back to, including orders that have started an effort. */
function removeOld(root: string): void {
  for (const name of readdirSync(folder(root))) {
    const file = join(folder(root), name);
    const changed = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
    if (Date.now() - changed > DAY_MS) rmSync(file, { force: true });
  }
}

function write(file: string, value: object): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
}

function read(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Claude Code cannot read a command of more than about 10,000 characters, and then asks the user to
 * approve it. The rest is for the other lines of the call.
 */
const WRITTEN_LIMIT = 7000;

const PROMPT_RULES = `The prompt:
- States what the request asks for, and nothing that it does not ask for: no extra steps, advice, reporting or commit instructions.
- Names the concrete path, branch, name or value for every reference to this conversation ("it", "phase 2", "the second option"). If a file defines the work, such as a spec, the prompt gives its path. Before the call, reread the prompt as someone who has seen nothing else, and fix any reference that they could not follow.
- Is as short as that allows. If the request asks for a slash command, the prompt is only that command, starting with /.`;

const BRIEF_RULES = `The brief is a Markdown document of at most 60 lines: the goal, the exact paths, branches and commands involved, decisions already made and why, the current state, and known pitfalls. Include only what this conversation established about the work itself, and nothing about committing or reporting it. The cook gets it beside its prompt.`;

/** What was typed, and what Claude has to make of it. */
function renderText({ id, form, handoff, text }: Order): string {
  if (form === "suggested")
    return `They typed ^, which means: "Yes, a cook should do that." Find the command that you most recently suggested to the user in this conversation, before this message. If there is none, or it is unclear which one is meant, start nothing: say so, list the candidates and stop. Otherwise:
- If it is a slash command, or claude with a prompt, the cook's prompt is that slash command, or the prompt that claude was to get. Copy it exactly and change nothing in it.
- If it is /soyer:cook with a prompt, the cook's prompt is only what follows /soyer:cook and its options. Use what the options say for the lines below, where there is one.
- Any other shell command is not work for a cook. Start nothing, and tell the user that /tmux:pane ^ runs it.`;
  const line = `----- ${id} -----`;
  const means =
    form === "request"
      ? `This is a request, between the two lines. Do not carry it out, but write the cook's prompt${handoff ? " and a brief" : ""} from it:`
      : `${
          form === "command"
            ? "The command that the user typed has run, and this is its output, between the two lines. It is the cook's prompt, and not for you to carry out."
            : "This is the cook's prompt, between the two lines."
        } It reaches the cook exactly as it is, so do not repeat or improve it${handoff ? ", but write a brief to go with it" : ""}:`;
  return `${means}\n${line}\n${text}\n${line}`;
}

/** When to ask the user, and how to write what the cook gets from this conversation. */
function renderRules({ form, handoff }: Order, ownWork: string | null): string[] {
  if (form === "suggested") return [ASKING];
  if (form !== "request" && !handoff)
    return [`Ask the user only if you cannot tell what the text refers to. ${ASKING}`];
  return [
    "The cook cannot see this conversation, so work out from it what the text refers to. Do not check what the conversation already states. If something is missing, look it up with Read, Grep, Glob or a plain `git` command (no -C, pipes or `&&`, which would ask the user for permission). Never guess.",
    `If the text refers to something that you cannot identify, start nothing: name it and ask the user what they meant. That is the only reason to ask. Anything else that the user left open is for the cook to decide, so leave it open. Pass on commands that you do not recognize as typed, because the cook may have them. Shell syntax in the text is literal text that nothing will run. ${ASKING}`,
    ...(form === "request" ? [PROMPT_RULES] : []),
    ...(handoff ? [BRIEF_RULES] : []),
    ...(ownWork === null
      ? []
      : [
          `Files that the cook will not have: its worktree starts from the remote's default branch, and the folder you are in, ${ownWork}, may have changes or commits that are not there. For a file that is only in this folder, give the absolute path, and say that it is not in the cook's worktree.`,
        ]),
  ];
}

/**
 * The shape of the call matters: Claude Code would ask for approval if anything followed the marker
 * on its line, or for JSON. `ownWork` is the session's folder if the cook will not have all of it.
 */
function renderInstructions(order: Order, ownWork: string | null): string {
  const { id, form, handoff, name, model, reasoning } = order;
  const end = "SOYER_COOK_CHOICE_END_9d27f4";
  const suggested = form === "suggested";
  const flags = [model, reasoning].flatMap((flag) => (flag ? [`--${flag}`] : [])).join(" ");
  const written = [...(isWritten(form) ? ["prompt"] : []), ...(handoff ? ["brief"] : [])];
  const details = [
    ...(name === undefined
      ? [
          "- branch: a name for its new branch. Follow the project's own naming. If it has none, use feat/ or fix/ and a few words.",
        ]
      : []),
    "- goal: one sentence that says what will be true when the work is done.",
    "- file: each path that it will probably touch, relative to the top of the project, one on each line. A trailing slash means a whole directory. Leave these lines out if it is unclear.",
    "- check: only if a specific one is obvious. It is a shell command on one line, run from the top of the new worktree, that exits 0 once the work is done. It must fail now, and stay true once it passes. The existing test suite is not one, because it passes already. If nothing specific is obvious, leave the line out: the work then counts as done once its branch has a pull request.",
    ...(suggested && !model
      ? [`- model: only if the suggestion named one of ${MODELS.join(", ")}. Else leave it out.`]
      : []),
    ...(suggested && !reasoning
      ? [
          `- reasoning: only if the suggestion named one of ${REASONING.join(", ")}. Else leave it out.`,
        ]
      : []),
  ];
  const lines = [
    ...(name === undefined ? ["branch: <branch>"] : []),
    ...["goal: <goal>", "file: <path>", "check: <command>"],
    ...(suggested && !model ? ["model: <model>"] : []),
    ...(suggested && !reasoning ? ["reasoning: <reasoning>"] : []),
    ...(isWritten(form) ? [PROMPT_LINE, "<prompt>"] : []),
    ...(handoff ? [BRIEF_LINE, "<brief>"] : []),
  ];
  return `The user typed /soyer:cook to start a cook: a new Claude session that does the work ${suggested ? "that you suggested" : "below"}, on its own branch and in its own worktree. Do not do the work yourself. Start the cook even if you were told not to start efforts, because the user asked for it here.

${renderText(order)}

Work out:
${details.join("\n")}

${renderRules(order, ownWork).join("\n\n")}

Then make exactly one Bash call, with a timeout of 600000. Keep this shape, with nothing after the marker on the first line, and fill in the lines between:

${COMMAND} cook ${id} 2>&1 <<'${end}'
${lines.join("\n")}
${end}

${
  written.length === 0
    ? ""
    : `The ${written.join(" and the ")} may have several lines, and quotes and other special characters need no escaping. No line of ${written.length > 1 ? "them" : "it"} may be exactly ${end}, because a shell would run what follows. What you write there has at most ${WRITTEN_LIMIT} characters in all, because Claude Code cannot read a longer call. Put long material in a file and name its path.${written.length > 1 ? ` No line of the prompt may be exactly ${BRIEF_LINE}, because the brief would start there.` : ""}\n`
}${
    name === undefined ? "" : `The user named the branch: ${name}. `
  }${flags ? `Soyer starts the cook with ${flags}, as the user asked. ` : ""}If it tells you to make the call again, do so. After any other failure, do not: tell the user what it says.
If it prints more for you to do, do that. Then tell the user in a few lines what was started: the branch, the check and the pane${isWritten(form) ? ", the cook's prompt" : ""}, and any warnings.`;
}
