import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isOverdue, isSettling, SETTLE_LIMIT_S, START_LIMIT_S } from "./checks.ts";
import { type Contract, load } from "./contract.ts";
import { unique } from "./cooks.ts";
import { about, listener, readEvents, removeEvents, writeEvent } from "./events.ts";
import { renderEvent } from "./render.ts";
import { run } from "./run.ts";
import {
  changeState,
  isLead,
  isOrchestrator,
  listPanes,
  ownPane,
  type Pane,
  tagPane,
} from "./tmux.ts";

const INTERVAL_MS = 1000;

/** A lead's wait has its own file, named after its effort. */
const pidFile = (root: string, led?: string) =>
  join(root, ".soyer", led === undefined ? "wait.pid" : `wait-${led}.pid`);

function holder(root: string, led?: string): number | null {
  try {
    return Number(readFileSync(pidFile(root, led), "utf8")) || null;
  } catch {
    return null;
  }
}

/**
 * Whether the orchestrator's wait is running, or that of an effort's lead. The pid may since belong
 * to another program.
 */
export async function isWaiting(root: string, led?: string): Promise<boolean> {
  const pid = holder(root, led);
  if (pid === null) return false;
  const { stdout } = await run(["ps", "-ww", "-o", "command=", "-p", String(pid)]);
  return /src\/cli\.ts( from=.*)? wait\s*$/.test(stdout);
}

/** Ends a wait that belongs to an earlier session, because it can't wake this one. */
export function releaseWait(root: string, led?: string): void {
  rmSync(pidFile(root, led), { force: true });
}

/**
 * Waits for news about workers and prints it. Claude Code then wakes the session that ran it. In a
 * lead's pane it is limited to the legs of that effort, which the orchestrator's wait leaves out.
 */
export async function wait(root: string, print: (text: string) => Promise<unknown>): Promise<void> {
  const contractPath = join(root, ".soyer", "contract.json");
  await load(contractPath);
  const before = await listPanes();
  const own = before.find((pane) => pane.id === ownPane());
  const lead = own && isLead(own) && !own.dead && own.root === root ? own : undefined;
  const led = lead?.effort;
  const owner = lead ?? before.find((pane) => isOrchestrator(pane, root));
  if (!owner)
    throw new Error(
      "this project has no Soyer to wake. Run /soyer:soyer in a Claude session first",
    );
  if (owner.id !== ownPane())
    throw new Error(
      "a wait wakes the session that runs it, so only Soyer and lead cooks can wait. " +
        `Soyer is in pane ${owner.id}`,
    );
  if (await isWaiting(root, led)) {
    const what = lead ? "this effort" : "this project";
    await print(`Soyer is already waiting for ${what}, so there is no need for another wait.`);
    return;
  }
  const temporary = `${pidFile(root, led)}.${process.pid}.tmp`;
  writeFileSync(temporary, `${process.pid}\n`);
  renameSync(temporary, pidFile(root, led));

  const isOwner = (pane: Pane) =>
    pane.id === owner.id &&
    (lead
      ? isLead(pane) && !pane.dead && pane.effort === led && pane.attempt === lead.attempt
      : isOrchestrator(pane, root));
  // Worked out at each look, because leads come and go.
  const isMine = (cook: Parameters<typeof listener>[0], panes: Pane[]) =>
    listener(cook, root, panes)?.effort === led;
  const news = (panes: Pane[]) => readEvents(root).filter(({ event }) => isMine(event, panes));

  // Whoever wrote the file last is the one that waits.
  const replaced = async () => {
    if (holder(root, led) === process.pid) return false;
    await print("This wait has ended, because a newer wait or session took over from it.");
    return true;
  };

  try {
    for (;;) {
      const panes = await panesNow();
      if (await replaced()) return;
      if (panes) {
        if (!panes.some(isOwner)) {
          const whose = lead ? "this lead cook has exited" : "Soyer's pane is gone";
          await print(`This wait has ended, because ${whose}.`);
          return;
        }
        for (const pane of unique(panes))
          if (pane.root === root && pane.effort && isMine(about(pane), panes))
            await inspect(root, pane);
        if (news(panes).length > 0) {
          // Workers often stop together.
          await Bun.sleep(INTERVAL_MS);
          // A lead may have come or gone meanwhile.
          const latest = (await panesNow()) ?? panes;
          const contract = await load(contractPath).catch((): Contract | null => null);
          // Nobody would read what a replaced wait prints, so the events are left for the next one.
          // Nothing that takes time may come between this and printing them.
          if (await replaced()) return;
          const events = news(latest);
          if (events.length > 0) {
            const lines = events.map(({ event }) =>
              renderEvent(event, contract, led !== undefined),
            );
            const then = lead ? ", unless every leg is done" : "";
            await print([...lines, `Then start another wait${then}.`].join("\n"));
            // Only now, because a repeated event is better than a lost one.
            removeEvents(events);
            return;
          }
        }
      }
      await Bun.sleep(INTERVAL_MS);
    }
  } finally {
    if (holder(root, led) === process.pid) releaseWait(root, led);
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
  writeEvent(root, { kind, ...about(pane) });
  // If the pane has just been closed, there is nothing left to mark.
  await tagPane(pane.id, { reported: kind }).catch(() => {});
}

async function reportOverdue(root: string, pane: Pane): Promise<void> {
  // Only if the worker has not gone on since. If tmux is too busy to say, the next look will tell.
  const when = `#{&&:#{==:#{@soyer_state},working},#{==:#{@soyer_settling},${pane.settling}}}`;
  // The time it was due, so that a user who has seen it has still seen it.
  const need = { code: "overdue", since: Number(pane.settling) + SETTLE_LIMIT_S };
  const change = { when, sameTurn: true, need };
  const turn = await changeState(pane.id, "attention", change).catch(() => null);
  if (turn === null) return;
  const detail = `the result of its ${isLead(pane) ? "legs' checks" : "check"} never came`;
  writeEvent(root, { kind: "needs-attention", ...about(pane), detail });
}
