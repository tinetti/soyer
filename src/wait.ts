import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isOverdue, isSettling } from "./checks.ts";
import { type Contract, load } from "./contract.ts";
import { readEvents, removeEvents, writeEvent } from "./events.ts";
import { renderEvent } from "./render.ts";
import { run } from "./run.ts";
import { changeState, isOrchestrator, listPanes, type Pane, tagPane } from "./tmux.ts";

const INTERVAL_MS = 1000;
/** A worker that has fired no hook by now is stuck before its first prompt. */
const START_LIMIT_S = 20;

const pidFile = (root: string) => join(root, ".soyer", "wait.pid");

function holder(root: string): number | null {
  try {
    return Number(readFileSync(pidFile(root), "utf8")) || null;
  } catch {
    return null;
  }
}

/** Whether a wait is running for this project. The pid may since belong to another program. */
export async function isWaiting(root: string): Promise<boolean> {
  const pid = holder(root);
  if (pid === null) return false;
  const { stdout } = await run(["ps", "-ww", "-o", "command=", "-p", String(pid)]);
  return /src\/cli\.ts wait\s*$/.test(stdout);
}

/** Ends a wait that belongs to an earlier session, because it can't wake this one. */
export function releaseWait(root: string): void {
  rmSync(pidFile(root), { force: true });
}

/** Waits for news about workers and prints it. Claude Code then wakes the session that ran it. */
export async function wait(root: string, print: (text: string) => Promise<unknown>): Promise<void> {
  const contractPath = join(root, ".soyer", "contract.json");
  await load(contractPath);
  const orchestrator = (await listPanes()).find((pane) => isOrchestrator(pane, root));
  if (!orchestrator)
    throw new Error(
      "this project has no orchestrator to wake. Run /soyer:orchestrator in one first",
    );
  if (await isWaiting(root)) {
    await print("Soyer is already waiting for this project, so there is no need for another wait.");
    return;
  }
  const temporary = `${pidFile(root)}.${process.pid}.tmp`;
  writeFileSync(temporary, `${process.pid}\n`);
  renameSync(temporary, pidFile(root));

  // Whoever wrote the file last is the one that waits.
  const replaced = async () => {
    if (holder(root) === process.pid) return false;
    await print("This wait has ended, because a newer wait or session took over from it.");
    return true;
  };

  try {
    for (;;) {
      const panes = await panesNow();
      if (await replaced()) return;
      if (panes) {
        if (!panes.some((pane) => pane.id === orchestrator.id && isOrchestrator(pane, root))) {
          await print("This wait has ended, because the orchestrator's pane is gone.");
          return;
        }
        for (const pane of panes) if (pane.root === root && pane.effort) await inspect(root, pane);
      }
      if (readEvents(root).length > 0) {
        // Workers often stop together.
        await Bun.sleep(INTERVAL_MS);
        // Nobody would read what a replaced wait prints, so the events are left for the next one.
        if (await replaced()) return;
        const events = readEvents(root);
        const contract = await load(contractPath).catch((): Contract | null => null);
        const lines = events.map(({ event }) => renderEvent(event, contract));
        await print([...lines, "Then start another wait."].join("\n"));
        // Only now, because a repeated event is better than a lost one.
        removeEvents(events);
        return;
      }
      await Bun.sleep(INTERVAL_MS);
    }
  } finally {
    if (holder(root) === process.pid) releaseWait(root);
  }
}

/** The panes, or null if tmux is too busy to say. */
async function panesNow(): Promise<Pane[] | null> {
  try {
    return await listPanes();
  } catch {
    return null;
  }
}

/** Notices what no hook can report: a worker that exited or never started, or a check that died. */
async function inspect(root: string, pane: Pane): Promise<void> {
  if (isOverdue(pane)) return reportOverdue(root, pane);
  const now = Date.now() / 1000;
  let kind: "exited" | "never-started";
  // The check of a worker that stopped and then exited will still report on it.
  if (pane.dead && pane.state !== "done" && !isSettling(pane)) kind = "exited";
  else if (!pane.dead && pane.state === "starting" && now - Number(pane.startedAt) > START_LIMIT_S)
    kind = "never-started";
  else return;
  if (pane.reported === kind) return;
  writeEvent(root, { kind, effort: pane.effort, leg: pane.leg, pane: pane.id });
  // If the pane has just been closed, there is nothing left to mark.
  await tagPane(pane.id, { reported: kind }).catch(() => {});
}

async function reportOverdue(root: string, { id, effort, leg, settling }: Pane): Promise<void> {
  // Only if the worker has not gone on since. If tmux is too busy to say, the next look will tell.
  const when = `#{&&:#{==:#{@soyer_state},working},#{==:#{@soyer_settling},${settling}}}`;
  const turn = await changeState(id, "attention", { when, sameTurn: true }).catch(() => null);
  if (turn === null) return;
  const detail = "the result of its check never came";
  writeEvent(root, { kind: "needs-attention", effort, leg, pane: id, detail });
}
