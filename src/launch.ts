import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Contract, Effort } from "./contract.ts";
import { addWorktree, ignoreWorktrees } from "./git.ts";
import { addPane, openWindow, reusePane, type Worker } from "./layout.ts";
import { sessionName } from "./names.ts";
import { overlapWarnings } from "./overlap.ts";
import { deriveState, type EffortView, findEffort } from "./state.ts";
import { isOrchestrator, listPanes, type Pane } from "./tmux.ts";

const WORKER = join(import.meta.dir, "..", "bin", "worker.sh");

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Creates an effort's worktree and window, and launches its current leg. */
export async function start(root: string, id: string, checkBudgetMs: number): Promise<string> {
  const view = await deriveState(root, { checkBudgetMs: 0 });
  const item = findEffort(view, id);
  const { effort, phase } = item;
  if (phase === "finished") throw new Error(`${id} is finished; its PR is merged`);
  refuseMainCheckout(root, item);
  if (phase !== "not-started" && phase !== "worktree-missing")
    throw new Error(`${id} is already started. Use launch ${id} for its current leg`);
  orchestrator(await listPanes(), root);

  const path = join(root, ".worktrees", id);
  await ignoreWorktrees(root);
  await addWorktree(root, path, effort.branch);
  const lines = [`Created the worktree ${path} on ${effort.branch}`, ...overlapWarnings(view, id)];
  if (item.pr === "unknown")
    lines.push(`GitHub could not be reached, so an earlier PR for ${effort.branch} may be merged`);
  try {
    if (phase === "not-started") lines.push(await launchLeg(root, view.contract, effort, 1, path));
    else {
      // The branch has earlier work, so its checks decide where to continue.
      const now = findEffort(await deriveState(root, { checkBudgetMs }), id);
      lines.push(
        now.phase === "legs-done"
          ? "Every leg is done, so no cook was launched"
          : await launchCurrent(root, view.contract, now),
      );
    }
  } catch (error) {
    throw new Error(
      `the worktree ${path} is ready, but no cook was launched: ${reason(error)}. ` +
        `Once that is fixed, continue with launch ${id}`,
      { cause: error },
    );
  }
  return lines.join("\n");
}

/** Launches the current leg of a started effort. */
export async function launch(root: string, id: string, checkBudgetMs: number): Promise<string> {
  const view = await deriveState(root, { checkBudgetMs });
  return launchCurrent(root, view.contract, findEffort(view, id));
}

async function launchCurrent(root: string, contract: Contract, item: EffortView): Promise<string> {
  const { effort, phase, current, worktree } = item;
  if (phase === "finished") throw new Error(`${effort.id} is finished; its PR is merged`);
  refuseMainCheckout(root, item);
  if (!worktree) throw new Error(`${effort.id} has no worktree. Use start ${effort.id}`);
  if (!current) throw new Error(`every leg of ${effort.id} is done`);
  const launched = await launchLeg(root, contract, effort, current.number, worktree.path);
  return current.result === "timeout"
    ? `${launched}\nThe check of this leg timed out, so it may already have been done`
    : launched;
}

/** A worker must not share the folder that the user works in. */
function refuseMainCheckout(root: string, { effort, worktree }: EffortView): void {
  if (worktree?.path === root)
    throw new Error(
      `${effort.branch} is checked out in the main checkout. Switch that to another branch, ` +
        `then use start ${effort.id}`,
    );
}

function orchestrator(panes: Pane[], root: string): Pane {
  const pane = panes.find((candidate) => isOrchestrator(candidate, root));
  if (!pane)
    throw new Error("this project has no orchestrator. Run /soyer:orchestrator in one first");
  return pane;
}

async function launchLeg(
  root: string,
  contract: Contract,
  effort: Effort,
  number: number,
  cwd: string,
): Promise<string> {
  const leg = effort.legs[number - 1]!;
  const panes = await listPanes();
  const own = panes.filter((pane) => pane.root === root && pane.effort === effort.id);
  const busy = own.find((pane) => !pane.dead && blocks(effort, number, pane));
  if (busy)
    throw new Error(
      `${busy.leg} already has a live cook in pane ${busy.id}. Continue there, or close it first`,
    );

  const previous = own.filter((pane) => pane.leg === leg.id);
  const attempt = Math.max(0, ...previous.map((pane) => Number(pane.attempt) || 1)) + 1;
  const name = sessionName(effort, number, attempt);
  const brief = join(root, ".soyer", "briefs", `${effort.id}-${leg.id}.md`);
  mkdirSync(join(root, ".soyer", "briefs"), { recursive: true });
  writeFileSync(brief, renderBrief(contract, effort, number));

  const worker: Worker = {
    cwd,
    env: { SOYER_ROOT: root, SOYER_EFFORT: effort.id, SOYER_LEG: leg.id },
    command: ["sh", WORKER, name, brief],
    tags: {
      root,
      effort: effort.id,
      leg: leg.id,
      number: String(number),
      attempt: String(attempt),
      state: "starting",
      started_at: String(Math.floor(Date.now() / 1000)),
      // What an earlier worker in this pane left behind.
      settling: "",
      reported: "",
    },
  };
  const window = panes.find((pane) => pane.windowRoot === root && pane.windowEffort === effort.id);
  const spot = previous.find((pane) => pane.windowId === window?.windowId);
  let pane: string;
  if (!window)
    pane = await openWindow(orchestrator(panes, root).windowId, { root, id: effort.id }, worker);
  else if (!spot) pane = await addPane(window.windowId, worker);
  else {
    pane = spot.id;
    await reusePane(window.windowId, pane, worker);
  }
  return `Launched ${name} in pane ${pane}`;
}

/** Whether this live worker could still be changing the worktree that the leg needs. */
function blocks(effort: Effort, number: number, pane: Pane): boolean {
  const index = effort.legs.findIndex((leg) => leg.id === pane.leg);
  // A leg that has left the plan is not shown by status, so an idle worker there is no obstacle.
  return index === -1 ? pane.state !== "done" : index >= number - 1;
}

function renderBrief(contract: Contract, effort: Effort, number: number): string {
  const leg = effort.legs[number - 1]!;
  const decisions = contract.decisions.filter(
    (decision) => decision.effort === undefined || decision.effort === effort.id,
  );
  const sections = [
    `You are a cook for Soyer. You do one leg of an effort, in this worktree, on the branch ${effort.branch}.`,
    `Effort: ${effort.goal}\nLeg ${number} of ${effort.legs.length}: ${leg.title}`,
    leg.prompt,
  ];
  if (decisions.length > 0)
    sections.push(
      `Decisions already made:\n${decisions
        .map(({ decision, why }) => `- ${decision}. Why: ${why}`)
        .join("\n")}`,
    );
  sections.push(
    `The leg is done when this command, run from the top of the worktree, exits 0:\n\n${leg.check}`,
    "Do only this leg. When it is done, or if you are stuck, say so and stop.",
  );
  return `${sections.join("\n\n")}\n`;
}
