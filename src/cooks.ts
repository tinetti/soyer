import { basename } from "node:path";
import { claudesIn, processes, type ProcessTable } from "./processes.ts";
import { paneState, type PaneState } from "./state.ts";
import { isLead, isOrchestrator, listPanes, ownPane, type Pane } from "./tmux.ts";

/** A cook that Soyer launched belongs to its effort. Any other was opened by hand. */
export const isLaunched = (pane: Pane) => pane.root !== "" && pane.effort !== "";

/** tmux lists a pane once for each session that its window is linked to. */
export const sessionsOf = (id: string | null, panes: Pane[]) =>
  new Set(panes.filter((pane) => pane.id === id).map((pane) => pane.session));

/** The panes of some tmux sessions, each once. */
export function panesIn(sessions: Set<string>, panes: Pane[]): Pane[] {
  return unique(panes.filter((pane) => sessions.has(pane.session)));
}

export const unique = (panes: Pane[]): Pane[] => [
  ...new Map(panes.map((pane) => [pane.id, pane])).values(),
];

/** Whether the claude that registered in this pane still runs there. */
export const isRegistered = (pane: Pane, table: ProcessTable) =>
  !pane.dead && pane.cook !== "" && claudesIn(pane.pid, table).includes(Number(pane.cook));

/** Whether the claude that has the role in this pane still runs there. */
export function holderRuns(pane: Pane, table: ProcessTable): boolean {
  const claudes = claudesIn(pane.pid, table);
  // An earlier version of Soyer did not note which one it was.
  return pane.orchestrator === ""
    ? claudes.length > 0
    : claudes.includes(Number(pane.orchestrator));
}

/**
 * Whether the claude that registered in this pane is the one with the role. If ps could not tell
 * which one has it, it counts as Soyer. Any other claude there was opened by hand.
 */
export const isSoyer = ({ role, orchestrator, cook }: Pane) =>
  role === "orchestrator" && (orchestrator === "" || orchestrator === cook);

/** An orchestrator whose session has ended keeps its role until another session takes over. */
export const isLive = (pane: Pane, table: ProcessTable | null) =>
  isOrchestrator(pane, pane.root) && (!table || holderRuns(pane, table));

/** The live orchestrator that a cook belongs to: its project's, or that of its tmux session. */
export function orchestratorOf(cook: Pane, panes: Pane[], table: ProcessTable): Pane | null {
  const live = panes.filter((pane) => isLive(pane, table));
  const ofProject = (root: string) => live.find((pane) => pane.root === root) ?? null;
  if (isLaunched(cook)) return ofProject(cook.root);
  return panesIn(sessionsOf(cook.id, panes), live)[0] ?? ofProject(cook.follows);
}

/** An orchestrator as one word that is safe inside a tmux command, whatever its path holds. */
export const identify = (orchestrator: Pane | null): string =>
  orchestrator
    ? `${orchestrator.id}:${Buffer.from(orchestrator.root).toString("base64url")}`
    : "none";

const short = (name: string) => (name.length > 60 ? `${name.slice(0, 59)}…` : name);

/** What a cook is told. It may have been the orchestrator, or had another one. */
export function placeText(
  cook: Pane,
  orchestrator: Pane | null,
  lead: Pane | undefined,
  command: string,
): string {
  if (isLead(cook)) return leadPlaceText(cook, orchestrator);
  const launched = isLaunched(cook);
  if (!orchestrator)
    return launched
      ? "Soyer: your project has no Soyer now. You are still a cook: finish your leg and stop as usual."
      : "Soyer: there is no Soyer in this tmux session now. Anything earlier in this conversation that named one, or made you Soyer, no longer applies.";
  const { root } = orchestrator;
  const here = launched ? "your project" : "this tmux session";
  const scope = launched || orchestrator.session === cook.session ? here : `the project ${root}`;
  const leg = `${cook.number && `leg ${cook.number}, `}${short(cook.leg)}`;
  const effort = `${short(cook.effort)}${lead ? ` > lead in pane ${lead.id}` : ""}`;
  const place = launched ? `${effort} > ${leg}` : "opened by hand";
  return [
    whereText(orchestrator, scope),
    `You are a cook: Soyer > ${place}.`,
    "Anything earlier in this conversation that made you Soyer, or named another session as Soyer, no longer applies.",
    "Do not start, launch or finish efforts, unless the user types /soyer:cook.",
    launched
      ? "Do only your leg. When it is done, or if you are stuck, say so and stop."
      : `If the user asks for work that may clash with the plan of ${root}, check it from that folder with: ${command} status`,
  ].join(" ");
}

const whereText = ({ id, window }: Pane, scope: string) =>
  `Soyer, the orchestrator of ${scope}, is now the Claude session in pane ${id} (window ${short(window)}).`;

/** A lead goes on running its effort, whoever the orchestrator is. */
function leadPlaceText({ effort }: Pane, orchestrator: Pane | null): string {
  const id = short(effort);
  if (!orchestrator)
    return `Soyer: your project has no Soyer now. You are still the lead cook of ${id}: go on with it as usual.`;
  return [
    whereText(orchestrator, "your project"),
    `You are a lead cook: Soyer > ${id} > lead.`,
    "Anything earlier in this conversation that named another session as Soyer no longer applies.",
    `Go on running ${id}, and launch only its legs, unless the user types /soyer:cook. Other efforts, finishing and changes to the plan belong in Soyer's pane.`,
  ].join(" ");
}

export interface LaunchedCook {
  effort: string;
  /** Whether it leads the effort. Then it has no leg. */
  lead: boolean;
  leg: string;
  number: string;
  pane: string;
  state: PaneState;
}

/** The cooks of a project, under their parents. */
export interface CookTree {
  /** The pane of the project's live orchestrator. */
  orchestrator: string | null;
  launched: LaunchedCook[];
  byHand: { pane: string; window: string }[];
  /** What other projects have in the same tmux session. */
  others: ({ project: string } & (LaunchedCook | { orchestrator: string }))[];
  warnings: string[];
}

/** Lists a project's cooks, and everybody else in its orchestrator's tmux session. */
export async function cookTree(root: string): Promise<CookTree> {
  const warnings: string[] = [];
  const [panes, table] = await Promise.all([
    listPanes(),
    processes().catch((error: Error) => {
      warnings.push(`${error.message}. Cooks that have quit may still be listed`);
      return null;
    }),
  ]);
  const orchestrator = panes.find((pane) => pane.root === root && isLive(pane, table)) ?? null;
  const here = panesIn(sessionsOf(orchestrator?.id ?? ownPane(), panes), panes);

  const tree: CookTree = {
    orchestrator: orchestrator?.id ?? null,
    launched: unique(panes)
      .filter((pane) => isLaunched(pane) && pane.root === root)
      .map(launchedCook)
      .sort(byPlace),
    byHand: [],
    others: [],
    warnings,
  };
  for (const pane of here) {
    const registered = table ? isRegistered(pane, table) : !pane.dead && pane.cook !== "";
    const project = basename(pane.root);
    if (isLaunched(pane)) {
      if (pane.root !== root) tree.others.push({ project, ...launchedCook(pane) });
    } else if (isLive(pane, table)) {
      if (pane.root !== root) tree.others.push({ project, orchestrator: pane.id });
    } else if (registered) tree.byHand.push({ pane: pane.id, window: pane.window });
  }
  if (table) warnings.push(...unregisteredWarning(here, table));
  return tree;
}

/** Counts the claudes among these panes that Soyer does not know yet. Empty if there are none. */
export function unregisteredWarning(panes: Pane[], table: ProcessTable): string[] {
  const { length } = panes.filter((pane) => {
    // A cook that is still starting registers by itself.
    const starting = isLaunched(pane) && paneState(pane) === "starting";
    if (pane.dead || starting || isRegistered(pane, table)) return false;
    return claudesIn(pane.pid, table).length > 0;
  });
  if (length === 0) return [];
  return [
    `${length} Claude ${length === 1 ? "session" : "sessions"} in this tmux session ` +
      `started before Soyer was installed or updated, and will register at the next prompt there`,
  ];
}

const launchedCook = (pane: Pane): LaunchedCook => ({
  effort: pane.effort,
  lead: isLead(pane),
  leg: pane.leg,
  number: pane.number,
  pane: pane.id,
  state: paneState(pane),
});

type Place = Pick<LaunchedCook, "effort" | "lead" | "number">;

/** By effort, with the lead first and then the newest leg. */
export const byPlace = (a: Place, b: Place) =>
  a.effort.localeCompare(b.effort) ||
  Number(b.lead) - Number(a.lead) ||
  Number(b.number) - Number(a.number);
