import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Contract, Task } from "./contract.ts";
import { addWorktree, ignoreWorktrees } from "./git.ts";
import { isPrCheck } from "./github.ts";
import { addPane, openWindow, reusePane, type Worker } from "./layout.ts";
import { renderLeadPrompt } from "./lead.ts";
import { leadName, sessionName } from "./names.ts";
import { overlapWarnings } from "./overlap.ts";
import { ASKING, renderDecisions } from "./render.ts";
import { deriveState, findTask, type ProjectView, type TaskView } from "./state.ts";
import { isSlashCommand } from "./syntax.ts";
import { isLead, isOrchestrator, listPanes, liveLead, ownPane, type Pane } from "./tmux.ts";

const WORKER = join(import.meta.dir, "..", "bin", "worker.sh");

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface LaunchOptions {
  checkBudgetMs: number;
  /** Launch a cook that leads the task, instead of one for its current leg. */
  lead: boolean;
}

/** Creates a task's worktree and window, and launches its current leg or a lead. */
export async function start(
  root: string,
  id: string,
  { checkBudgetMs, lead }: LaunchOptions,
): Promise<string> {
  const again = `launch ${id}${lead ? " --lead" : ""}`;
  const view = await deriveState(root, { checkBudgetMs: 0 });
  const item = findTask(view, id);
  const { task, phase } = item;
  if (phase === "finished") throw new Error(`${id} is finished; its PR is merged`);
  refuseMainCheckout(root, item);
  if (phase !== "not-started" && phase !== "worktree-missing")
    throw new Error(
      `${id} is already started. Use ${again} for ${lead ? "a lead" : "its current leg"}`,
    );
  orchestrator(await listPanes(), root);

  const { path, warnings } = await prepareWorktree(root, view, item);
  const lines = [`Created the worktree ${path} on ${task.branch}`, ...warnings];
  try {
    if (phase === "not-started")
      lines.push(
        lead
          ? await launchLead(root, view.contract, task, path)
          : (await launchLeg(root, view.contract, task, 1, path)).text,
      );
    else {
      // The branch has earlier work, so its checks decide where to continue.
      const now = findTask(await deriveState(root, { checkBudgetMs }), id);
      lines.push(
        now.phase === "legs-done"
          ? "Every leg is done, so no cook was launched"
          : await launchCurrent(root, view.contract, now, lead),
      );
    }
  } catch (error) {
    throw new Error(
      `the worktree ${path} is ready, but no cook was launched: ${reason(error)}. ` +
        `Once that is fixed, continue with ${again}`,
      { cause: error },
    );
  }
  return lines.join("\n");
}

/** Where a task's worktree is created. */
export const worktreePath = (root: string, task: string) => join(root, ".worktrees", task);

/** Creates a task's worktree. A new branch starts from `base`, or else from a fresh one. */
export async function prepareWorktree(
  root: string,
  view: ProjectView,
  { task, pr }: TaskView,
  base?: string,
): Promise<{ path: string; warnings: string[] }> {
  const path = worktreePath(root, task.id);
  await ignoreWorktrees(root);
  await addWorktree(root, path, task.branch, base);
  const warnings = overlapWarnings(view, task.id);
  if (pr === "unknown")
    warnings.push(`PRs could not be looked up, so an earlier one for ${task.branch} may be merged`);
  return { path, warnings };
}

/** Launches the current leg of a started task, or a lead for it. */
export async function launch(
  root: string,
  id: string,
  { checkBudgetMs, lead }: LaunchOptions,
): Promise<string> {
  const view = await deriveState(root, { checkBudgetMs });
  return launchCurrent(root, view.contract, findTask(view, id), lead);
}

async function launchCurrent(
  root: string,
  contract: Contract,
  item: TaskView,
  lead: boolean,
): Promise<string> {
  const { task, phase, current, worktree } = item;
  if (phase === "finished") throw new Error(`${task.id} is finished; its PR is merged`);
  refuseMainCheckout(root, item);
  if (!worktree)
    throw new Error(`${task.id} has no worktree. Use start ${task.id}${lead ? " --lead" : ""}`);
  if (!current) throw new Error(`every leg of ${task.id} is done`);
  if (lead) return launchLead(root, contract, task, worktree.path);
  const { text } = await launchLeg(root, contract, task, current.number, worktree.path);
  return current.result === "timeout"
    ? `${text}\nThe check of this leg timed out, so it may already have been done`
    : text;
}

/** A worker must not share the folder that the user works in. */
function refuseMainCheckout(root: string, { task, worktree }: TaskView): void {
  if (worktree?.path === root)
    throw new Error(
      `${task.branch} is checked out in the main checkout. Switch that to another branch, ` +
        `then use start ${task.id}`,
    );
}

function orchestrator(panes: Pane[], root: string): Pane {
  const pane = panes.find((candidate) => isOrchestrator(candidate, root));
  if (!pane)
    throw new Error("this project has no Soyer. Run /soyer:soyer in a Claude session first");
  return pane;
}

async function launchLead(
  root: string,
  contract: Contract,
  task: Task,
  cwd: string,
): Promise<string> {
  const panes = await listPanes();
  const live = liveLead(panes, root, task.id);
  if (live)
    throw new Error(
      `${task.id} already has a lead in pane ${live.id}. Continue there, or close it first`,
    );
  const previous = panes.filter(
    (pane) => isLead(pane) && pane.root === root && pane.task === task.id,
  );
  const attempt = nextAttempt(previous);
  const { text } = await open(root, task, panes, previous, {
    name: leadName(task.id, attempt),
    // No leg's brief can have this name, because that has a dash there.
    brief: { file: `${task.id}.lead.md`, text: renderLeadPrompt(contract, task) },
    cwd,
    // A leg's variable could come from a session that this one was launched in.
    env: { SOYER_LEAD: "1", SOYER_LEG: "" },
    tags: { role: "lead", leg: "", attempt: String(attempt) },
  });
  return text;
}

/** Launches the cook of a leg, if nothing else works in the task's worktree. */
export async function launchLeg(
  root: string,
  contract: Contract,
  task: Task,
  number: number,
  cwd: string,
): Promise<Launched> {
  const leg = task.legs[number - 1]!;
  const panes = await listPanes();
  const lead = liveLead(panes, root, task.id);
  if (lead && lead.id !== ownPane())
    throw new Error(
      `the lead in pane ${lead.id} runs ${task.id}, and launches its legs. Continue there, or close it first`,
    );
  const own = panes.filter((pane) => !isLead(pane) && pane.root === root && pane.task === task.id);
  const busy = own.find((pane) => !pane.dead && blocks(task, number, pane));
  if (busy)
    throw new Error(
      `${busy.leg} already has a live cook in pane ${busy.id}. Continue there, or close it first`,
    );

  const previous = own.filter((pane) => pane.leg === leg.id);
  const attempt = nextAttempt(previous);
  return open(root, task, panes, previous, {
    name: sessionName(task, number, attempt),
    brief: {
      file: `${task.id}-${leg.id}.md`,
      text: renderBrief(root, contract, task, number),
    },
    ...(isSlashCommand(leg.prompt) && {
      // No other leg's brief can have this name, because a leg's id has no dots.
      prompt: { file: `${task.id}-${leg.id}.prompt.md`, text: leg.prompt },
    }),
    options: [
      ...(leg.model ? ["--model", leg.model] : []),
      ...(leg.reasoning ? ["--effort", leg.reasoning] : []),
    ],
    cwd,
    // A lead's shell has that variable, and a leg must not act as a lead.
    env: { SOYER_LEG: leg.id, SOYER_LEAD: "" },
    tags: { leg: leg.id, number: String(number), attempt: String(attempt) },
  });
}

const nextAttempt = (previous: Pane[]) =>
  Math.max(0, ...previous.map((pane) => Number(pane.attempt) || 1)) + 1;

/** A file in .soyer/briefs/. */
interface BriefFile {
  file: string;
  text: string;
}

interface Cook extends Pick<Worker, "cwd" | "env" | "tags"> {
  name: string;
  brief: BriefFile;
  /** A command to start with. Without one, the brief is the first prompt. */
  prompt?: BriefFile;
  /** More options for claude. */
  options?: string[];
}

interface Launched {
  pane: string;
  /** What to tell whoever launched it. */
  text: string;
}

/** Opens a cook in its task's window, in the same pane as the previous one if that is there. */
async function open(
  root: string,
  task: Task,
  panes: Pane[],
  previous: Pane[],
  cook: Cook,
): Promise<Launched> {
  const briefs = join(root, ".soyer", "briefs");
  mkdirSync(briefs, { recursive: true });
  const save = ({ file, text }: BriefFile) => {
    writeFileSync(join(briefs, file), text);
    return join(briefs, file);
  };
  const brief = save(cook.brief);
  const prompt = cook.prompt ? save(cook.prompt) : "";

  const key = { root, id: task.id };
  const worker: Worker = {
    cwd: cook.cwd,
    env: { SOYER_ROOT: root, SOYER_TASK: task.id, ...cook.env },
    command: ["sh", WORKER, cook.name, brief, prompt, ...(cook.options ?? [])],
    tags: {
      root,
      task: task.id,
      ...cook.tags,
      state: "starting",
      started_at: String(Math.floor(Date.now() / 1000)),
      // What an earlier worker in this pane left behind.
      settling: "",
      reported: "",
    },
  };
  const window = panes.find((pane) => pane.windowRoot === root && pane.windowTask === task.id);
  const spot = previous.find((pane) => pane.windowId === window?.windowId);
  let pane: string;
  if (!window) {
    // The user may have moved a lead out of the window, and it needs no orchestrator to go on.
    const after = liveLead(panes, root, task.id) ?? orchestrator(panes, root);
    pane = await openWindow(after.windowId, key, worker);
  } else if (!spot) pane = await addPane(window.windowId, key, worker);
  else {
    pane = spot.id;
    await reusePane(window.windowId, key, pane, worker);
  }
  return { pane, text: `Launched ${cook.name} in pane ${pane}` };
}

/** Whether this live worker could still be changing the worktree that the leg needs. */
function blocks(task: Task, number: number, pane: Pane): boolean {
  const index = task.legs.findIndex((leg) => leg.id === pane.leg);
  // A leg that has left the plan is not shown by status, so an idle worker there is no obstacle.
  return index === -1 ? pane.state !== "done" : index >= number - 1;
}

/** Where a cook's brief from the session that started it is kept. */
export const handoffFile = (root: string, task: string, leg: string) =>
  join(root, ".soyer", "handoffs", `${task}.${leg}.md`);

/** The brief itself and not only its path, because a cook would need approval to read the file. */
function renderHandoff(root: string, task: string, leg: string): string[] {
  const file = handoffFile(root, task, leg);
  try {
    const text = readFileSync(file, "utf8").trimEnd();
    return [`Handoff brief from the session that started this (also in ${file}):\n\n${text}`];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function renderBrief(root: string, contract: Contract, task: Task, number: number): string {
  const leg = task.legs[number - 1]!;
  const request = leg.check.startsWith("GITLAB_HOST=") ? "merge request" : "pull request";
  const sections = [
    `You are a cook for Soyer. You do one leg of a task, in this worktree, on the branch ${task.branch}.`,
    `Task: ${task.goal}\nLeg ${number} of ${task.legs.length}: ${leg.title}`,
    isSlashCommand(leg.prompt)
      ? "Your first prompt is this leg's work, or a command that does it."
      : leg.prompt,
    ...renderHandoff(root, task.id, leg.id),
    ...renderDecisions(contract, task),
    `The leg is done when this command, run from the top of the worktree, exits 0:\n\n${leg.check}`,
    ...(isPrCheck(leg.check, task.branch)
      ? [`So open a ${request} from this branch when the work is ready.`]
      : []),
    ASKING,
    "Do only this leg. When it is done, or if you are stuck, say so and stop.",
  ];
  return `${sections.join("\n\n")}\n`;
}
