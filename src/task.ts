import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { load, locate } from "./contract.ts";
import { isLive } from "./cooks.ts";
import { processes } from "./processes.ts";
import { ASKING, COMMAND } from "./render.ts";
import { parseRequest, type Request } from "./syntax.ts";
import { listPanes, ownPane, type Pane } from "./tmux.ts";

/** A cook that the user asked for with /soyer:cook, until Claude has worked out the rest. */
export interface Task extends Request {
  id: string;
}

const DAY_MS = 24 * 60 * 60_000;

/** The command file puts this on the last line, because Claude Code cuts the text at a ```. */
const COMPLETE = "SOYER_COOK_ARGS_COMPLETE";

const folder = (root: string) => join(root, ".soyer", "tasks");
const open = (root: string, id: string) => join(folder(root), `${id}.json`);
const started = (root: string, id: string) => join(folder(root), `${id}.started.json`);

/** Saves what the user typed after /soyer:cook, and returns what Claude has to do with it. */
export async function task(cwd: string, raw: string): Promise<string> {
  const lines = raw.replace(/\n$/, "").split("\n");
  if (lines.pop() !== COMPLETE)
    throw new Error(
      "the text was cut short, probably by ``` in it. Put the text in a file and refer to that",
    );
  const request = parseRequest(lines.join("\n"));
  if (request.form !== "prompt" || request.handoff)
    throw new Error(
      `${request.handoff ? "--handoff" : request.form === "suggested" ? "^" : "<"} is not supported yet; type the cook's prompt itself`,
    );

  const place = await locate(cwd);
  if (!place)
    throw new Error(`${cwd} is not in a git repo; type this in a session of the project instead`);
  await load(place.path);
  await findSoyer(place.root);

  const saved: Task = { id: crypto.randomUUID(), ...request };
  makeFolder(place.root);
  removeOld(place.root);
  write(open(place.root, saved.id), saved);
  return renderInstructions(saved);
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

/** A task, or the effort that it has started. That is empty while another call is claiming it. */
export function readTask(root: string, id: string): Task | { effort: string } {
  const again = "ask the user to type /soyer:cook again";
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`${id} is not the id of a task; ${again}`);
  const found = read(open(root, id));
  if (found) return found as unknown as Task;
  const claimed = read(started(root, id));
  if (claimed) return { effort: typeof claimed.effort === "string" ? claimed.effort : "" };
  throw new Error(`there is no task ${id}, because it is too old; ${again}`);
}

/** Takes a task for an effort, which only one call can do. Returns whether this one did. */
export function claimTask(root: string, task: Task, effort: string): boolean {
  try {
    renameSync(open(root, task.id), started(root, task.id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  write(started(root, task.id), { ...task, effort });
  return true;
}

/** Gives back a task whose effort could not be saved. */
export function releaseTask(root: string, task: Task): void {
  // Without the effort that claimTask() added, or the task would still count as claimed.
  write(started(root, task.id), task);
  renameSync(started(root, task.id), open(root, task.id));
}

function makeFolder(root: string): void {
  try {
    // Not recursive: if .soyer is gone, so is the project's plan, and git would not ignore a new one.
    mkdirSync(folder(root));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/** Removes what nobody will come back to, including tasks that have started an effort. */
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
 * The shape of the call matters: Claude Code would ask for approval if anything followed the marker
 * on its line, or for JSON.
 */
function renderInstructions({ id, text, name }: Task): string {
  const line = `----- ${id} -----`;
  const end = "SOYER_COOK_CHOICE_END_9d27f4";
  return `The user typed /soyer:cook to start a cook: a new Claude session that does the work below, on its own branch and in its own worktree. Do not do the work yourself. Start the cook even if you were told not to start efforts, because the user asked for it here.

This is the cook's prompt, between the two lines. It reaches the cook exactly as it is, so do not repeat or improve it:
${line}
${text}
${line}

Work out:
${
  name === undefined
    ? "- branch: a name for its new branch. Follow the project's own naming. If it has none, use feat/ or fix/ and a few words.\n"
    : ""
}- goal: one sentence that says what will be true when the work is done.
- file: each path that it will probably touch, relative to the top of the project, one on each line. A trailing slash means a whole directory. Leave these lines out if it is unclear.
- check: only if a specific one is obvious. It is a shell command on one line, run from the top of the new worktree, that exits 0 once the work is done. It must fail now, and stay true once it passes. The existing test suite is not one, because it passes already. If nothing specific is obvious, leave the line out: the work then counts as done once its branch has a pull request.

Ask the user only if you cannot tell what the text refers to. ${ASKING}

Then make exactly one Bash call, with a timeout of 600000. Keep this shape, with nothing after the marker on the first line, and fill in the lines between:

${COMMAND} cook ${id} 2>&1 <<'${end}'
${name === undefined ? "branch: <branch>\n" : ""}goal: <goal>
file: <path>
check: <command>
${end}

${
  name === undefined ? "" : `The user named the branch: ${name}. `
}If it tells you to make the call again, do so. After any other failure, do not: tell the user what it says.
If it prints more for you to do, do that. Then tell the user in a few lines what was started: the branch, the check and the pane, and any warnings.`;
}
