import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setUpBoard } from "./board-setup.ts";
import { load, locate, refuseTracked, save } from "./contract.ts";
import { cookTree, holderRuns, isLaunched, isLive, panesIn, sessionsOf, unique } from "./cooks.ts";
import { readEvents } from "./events.ts";
import { checkPrereqs } from "./prereqs.ts";
import { claudeAbove, claudesIn, isClaude, processes, type ProcessTable } from "./processes.ts";
import { COMMAND, renderRebrief } from "./render.ts";
import { deriveState } from "./state.ts";
import {
  isOrchestrator,
  listPanes,
  NEWS_COMMAND,
  ownPane,
  PREVIOUS_WINDOW,
  type Pane,
  ROLE_TAGS,
  tagCommands,
  tmux,
  tmuxAll,
  WINDOW,
} from "./tmux.ts";
import { isWaiting, releaseWait } from "./wait.ts";

/** Claude Code exits about a second after SIGTERM. The whole takeover may take 10 seconds. */
const EXIT_LIMIT_MS = 8000;

/** An orchestrator that has to go, and its claude if that still runs. */
interface Rival {
  pane: Pane;
  pid: number | null;
}

/**
 * Makes this pane the only orchestrator of its project and tmux session. Returns the brief. If that
 * would end a running one whose pane is not in `approved`, it changes nothing and says what to ask.
 */
export async function takeOver(
  cwd: string,
  checkBudgetMs: number,
  approved: string[] = [],
): Promise<string> {
  const id = ownPane();
  const before = await listPanes();
  await refuseLaunched(before, id);
  if (!id) throw new Error("not inside tmux. Start Claude Code in a tmux session and try again");
  const { missing, warnings } = await checkPrereqs();
  if (missing.length > 0) throw new Error(`not installed: ${missing.join(", ")}`);
  const place = await locate(cwd);
  if (!place) throw new Error(`${cwd} is not in a git repo`);
  const { root, path } = place;

  const panes = await listPanes();
  const own = panes.find((pane) => pane.id === id);
  if (!own) throw new Error(`tmux has no pane ${id}, so this session cannot become Soyer`);
  const held = own.role === "orchestrator" ? own.root : "";
  const inTheWay = findRivals(panes, id, root);
  const rivals = inTheWay.length > 0 ? examine(inTheWay, await processes()) : [];
  const running = rivals.filter(({ pid }) => pid !== null).map(({ pane }) => pane);
  if (running.some((pane) => !approved.includes(pane.id))) return renderAsk(running);
  const claude = await ownClaude(own);

  await refuseTracked(root);
  if (existsSync(path)) await load(path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(join(dirname(path), ".gitignore"), "*\n");
  if (!existsSync(path))
    save(path, { version: 1, project: basename(root), goal: "", efforts: [], decisions: [] });

  // A later claude in this pane does not have the role of the earlier one.
  const isOther = held === root && claude !== "" && own.orchestrator !== claude;
  if (held !== root || isOther || rivals.length > 0) {
    const projects = new Set(rivals.map(({ pane }) => pane.root));
    // Its own wait for this project can still wake this session.
    if (held !== root || (isOther && own.orchestrator !== "")) projects.add(held).add(root);
    projects.delete("");
    for (const project of projects) releaseWait(project);
    await stop(rivals);
    await claim(id, root, claude, rivals);
    projects.delete(root);
    warnings.push(...(await abandoned(projects, held)));
  }
  await nameWindows(own, rivals);
  warnings.push(...(await setUpBoard(id, root)));

  const [view, cooks] = await Promise.all([deriveState(root, { checkBudgetMs }), cookTree(root)]);
  view.warnings.unshift(...warnings);
  return [
    ...(rivals.length > 0 ? [rivals.map(replaced).join("\n")] : []),
    renderRebrief(view, readEvents(root), await isWaiting(root), cooks),
  ].join("\n\n");
}

/** The running orchestrators that a takeover from this pane would end. Fails if there is any doubt. */
export async function runningRivals(cwd: string): Promise<Pane[]> {
  const id = ownPane();
  const place = await locate(cwd);
  if (!id || !place) throw new Error("not in tmux, or not in a git repo");
  const rivals = findRivals(await listPanes(), id, place.root);
  if (rivals.length === 0) return [];
  return examine(rivals, await processes())
    .filter(({ pid }) => pid !== null)
    .map(({ pane }) => pane);
}

export const nameSoyer = (pane: Pane) => `the Soyer of ${pane.root} in ${where(pane)}`;

/** The command line goes through the guard, which shows the user Claude Code's approval box. */
function renderAsk(running: Pane[]): string {
  const command = [COMMAND, "orchestrator", "--replace", ...running.map(({ id }) => id)].join(" ");
  return [
    `This session is not Soyer yet. Nothing has changed, because becoming Soyer would end a running Claude session: ${running.map(nameSoyer).join(", and ")}.`,
    `To go on, run this with the Bash tool, as the only command in its call. Claude Code then asks the user to approve it:\n  ${command}`,
    "If it prints a brief, this session is Soyer. If the user says no, the running Soyer stays and this session does not become Soyer, so do not try another way. Where Claude Code cannot ask, the command is denied: tell the user to quit the running Soyer and type /soyer:soyer again.",
  ].join("\n\n");
}

/** The pid of the claude that this runs for, or empty if there is no telling. */
async function ownClaude(own: Pane): Promise<string> {
  const table = await processes().catch(() => null);
  if (!table) return "";
  const above = claudeAbove(process.pid, own.pid, table).at(-1);
  const claudes = claudesIn(own.pid, table);
  return String(above ?? (claudes.length === 1 ? claudes[0] : ""));
}

/** A launched cook would abandon its leg, and its pane belongs to an effort. */
async function refuseLaunched(panes: Pane[], id: string | null): Promise<void> {
  const own = panes.find((pane) => pane.id === id);
  const launched = own && !own.dead && isLaunched(own);
  if (!process.env.SOYER_EFFORT && !launched) return;
  const root = launched ? own.root : (process.env.SOYER_ROOT ?? "");
  const table = await processes().catch(() => null);
  const holder = panes.find((pane) => pane.root === root && isLive(pane, table));
  throw new Error(
    "Soyer launched this session as a cook, so it cannot become Soyer. " +
      (holder
        ? `Soyer is in ${where(holder)}`
        : "Its project has no Soyer now. Run /soyer:soyer in a session that you opened yourself"),
  );
}

const where = ({ id, window, session }: Pane) =>
  `pane ${id} in window ${window} of tmux session ${session}`;

/** The other orchestrators of this project, in any session, and of this session, for any project. */
function findRivals(panes: Pane[], id: string, root: string): Pane[] {
  const here = new Set(panesIn(sessionsOf(id, panes), panes).map((pane) => pane.id));
  return unique(panes).filter(
    (pane) =>
      pane.id !== id && pane.role === "orchestrator" && (pane.root === root || here.has(pane.id)),
  );
}

/** Finds the claude to stop in each pane, or refuses if there is any doubt about one of them. */
function examine(panes: Pane[], table: ProcessTable): Rival[] {
  const doubts: string[] = [];
  const rivals = panes.map((pane): Rival => {
    // The pid of a dead pane may since belong to another program.
    if (pane.dead || !holderRuns(pane, table)) return { pane, pid: null };
    const claudes = claudesIn(pane.pid, table);
    if (claudes.length > 1)
      doubts.push(
        `${where(pane)} has the role, but several Claude sessions run there side by side. ` +
          `Quit all of them in pane ${pane.id}, or close it`,
      );
    else if (pane.orchestrator === "")
      doubts.push(
        `${where(pane)} has the role, but it is not known whether the Claude session there is ` +
          `Soyer. Quit it in pane ${pane.id}, or close that pane`,
      );
    return { pane, pid: claudes[0]! };
  });
  if (doubts.length > 0) throw new Error(`${doubts.join(". ")}. Then try again`);
  return rivals;
}

/** Ends the rivals' sessions but keeps their panes. Fails if one of them does not exit. */
async function stop(rivals: Rival[]): Promise<void> {
  const running = rivals.filter(({ pid }) => pid !== null).map(({ pane }) => pane.id);
  if (running.length === 0) return;
  for (const id of running)
    await ifThere(id, () => tmux("set-option", "-p", "-t", id, "remain-on-exit", "on"));
  // Only what is still there now may be signalled, because a pid can be reused.
  const now = unique(await listPanes()).filter((pane) => running.includes(pane.id));
  const targets = examine(now, await processes()).filter(({ pid }) => pid !== null);
  for (const { pid } of targets) {
    try {
      process.kill(pid!, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  const deadline = Date.now() + EXIT_LIMIT_MS;
  let left = targets;
  for (;;) {
    const table = await processes().catch(() => null);
    if (table) left = left.filter(({ pid }) => isClaude(table.get(pid!)));
    if (left.length === 0) return;
    if (Date.now() >= deadline) break;
    await Bun.sleep(100);
  }
  const gone = targets.filter((target) => !left.includes(target));
  throw new Error(
    [
      `Soyer in ${left.map(({ pane }) => where(pane)).join(", and the one in ")} did not exit, ` +
        `so it keeps the role. Its background wait has ended`,
      ...(gone.length > 0
        ? [`The one in ${gone.map(({ pane }) => where(pane)).join(", and in ")} has exited`]
        : []),
      `Quit it, or close its pane, then try again`,
    ].join(". "),
  );
}

/** Does something to a pane, unless that has been closed. */
async function ifThere(id: string, act: () => Promise<unknown>): Promise<void> {
  try {
    await act();
  } catch (error) {
    if ((await listPanes()).some((pane) => pane.id === id)) throw error;
  }
}

/** Moves the role to this pane in one step, and lets every cook know that something changed. */
async function claim(
  id: string,
  root: string,
  orchestrator: string,
  rivals: Rival[],
): Promise<void> {
  const known = new Set(rivals.map(({ pane }) => pane.id));
  for (;;) {
    const panes = await listPanes();
    const other = findRivals(panes, id, root).find((pane) => !known.has(pane.id));
    if (other) throw new Error(`${where(other)} became Soyer at the same moment. Try again`);
    const old = unique(panes).filter((pane) => known.has(pane.id));
    try {
      await tmuxAll(
        ...old.flatMap((pane) =>
          ROLE_TAGS.map((name) => ["set-option", "-p", "-u", "-t", pane.id, `@soyer_${name}`]),
        ),
        ...tagCommands(id, { role: "orchestrator", root, orchestrator }),
        NEWS_COMMAND,
      );
      return;
    } catch (error) {
      // tmux stops at the first pane that is gone, so go on without it.
      const left = new Set((await listPanes()).map((pane) => pane.id));
      if (old.every((pane) => left.has(pane.id))) throw error;
    }
  }
}

/** Warns about other projects that lost their orchestrator: always for this pane's own. */
async function abandoned(projects: Set<string>, held: string): Promise<string[]> {
  const panes = unique(await listPanes());
  return [...projects].flatMap((root) => {
    if (panes.some((pane) => isOrchestrator(pane, root))) return [];
    const cooks = panes.filter((pane) => !pane.dead && isLaunched(pane) && pane.root === root);
    if (cooks.length === 0 && root !== held) return [];
    const still =
      cooks.length > 0 ? `, but still has cooks in ${cooks.map((pane) => pane.id).join(", ")}` : "";
    return [
      `the project ${root} has no Soyer now${still}. ` +
        `To give it one, run /soyer:soyer there in another tmux session`,
    ];
  });
}

async function nameWindows(own: Pane, rivals: Rival[]): Promise<void> {
  await tmux("rename-window", "-t", own.id, WINDOW);
  await tmux("set-option", "-w", "-t", own.id, "automatic-rename", "off");
  for (const { pane, pid } of rivals) {
    if (pane.window !== WINDOW || pane.windowId === own.windowId) continue;
    // By itself, tmux would name it after the folder of its pane, and a dead pane has none.
    const isDead = pane.dead || pane.pid === pid;
    await ifThere(pane.id, () =>
      isDead
        ? tmux("rename-window", "-t", pane.id, PREVIOUS_WINDOW)
        : tmux("set-option", "-w", "-t", pane.id, "automatic-rename", "on"),
    );
  }
}

const replaced = ({ pane, pid }: Rival) =>
  `Replaced the Soyer of ${pane.root} in ${where(pane)}. Its Claude session ` +
  `${pid === null ? "had already ended" : "has exited"}; claude --resume, run in that folder, brings the conversation back.`;
