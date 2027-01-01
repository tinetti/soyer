import {
  isLaunched,
  isLive,
  isRegistered,
  panesIn,
  sessionsOf,
  unregisteredWarning,
} from "./cooks.ts";
import {
  arrange,
  clearEffortCommands,
  effortCommands,
  type EffortKey,
  orderPanes,
  reorder,
} from "./layout.ts";
import { processes } from "./processes.ts";
import { listPanes, literal, ownPane, type Pane, tmux, tmuxAll, WINDOW } from "./tmux.ts";

const COOKS = "cooks";

/** The window where a pane belongs: Soyer's, the one for cooks opened by hand, or an effort's. */
type Place = typeof WINDOW | typeof COOKS | EffortKey;

export interface Plan {
  /** Where panes belong. Those that are not in it stay. */
  places: Map<string, Place>;
  /** Whether Soyer has to leave its window, because other panes remain there. */
  leaves: boolean;
}

/** Decides where the panes of a tmux session belong, given which cooks there were opened by hand. */
export function plan(panes: Pane[], session: string, soyer: Pane, byHand: Set<string>): Plan {
  const placeOf = (pane: Pane, all: Pane[]): Place | null => {
    if (pane.id === soyer.id) return WINDOW;
    if (isLaunched(pane)) {
      if (pane.root !== soyer.root) return null;
      const effort = { root: pane.root, id: pane.effort };
      const windows = all.filter((other) => isIn(other, effort));
      const near = windows.length === 0 || windows.some((other) => other.session === session);
      return near ? effort : null;
    }
    if (!byHand.has(pane.id)) return null;
    return pane.windowRoot !== "" && pane.windowRoot !== soyer.root ? null : COOKS;
  };
  const here = (all: Pane[]) => panesIn(new Set([session]), all);

  const leaves = here(panes).some((pane) => {
    if (pane.windowId !== soyer.windowId || pane.id === soyer.id) return false;
    const place = placeOf(pane, panes);
    return !place || isIn(pane, place);
  });
  // A window that Soyer keeps is nobody else's, whatever its tags say.
  const tagged = leaves
    ? panes
    : panes.map((pane) =>
        pane.windowId === soyer.windowId
          ? { ...pane, windowRoot: "", windowEffort: "", windowCooks: "" }
          : pane,
      );
  const places = here(tagged).flatMap((pane): [string, Place][] => {
    const place = placeOf(pane, tagged);
    return place ? [[pane.id, place]] : [];
  });
  return { places: new Map(places), leaves };
}

/** Whether a pane's window is tagged for a place. Soyer's window has no tag. */
function isIn(pane: Pane, place: Place): boolean {
  if (place === WINDOW) return false;
  if (place === COOKS) return pane.windowCooks !== "";
  return pane.windowRoot === place.root && pane.windowEffort === place.id;
}

/** Moves every cook in this tmux session to its window. Not complete if something failed. */
export async function organize(): Promise<{ text: string; complete: boolean }> {
  const id = ownPane();
  if (!id)
    throw new Error("not inside tmux. Run this in the tmux session that you want to tidy up");
  const [panes, table] = await Promise.all([listPanes(), processes()]);
  const own = panes.find((pane) => pane.id === id);
  if (!own) throw new Error(`tmux has no pane ${id}`);
  const around = sessionsOf(id, panes);
  const live = panes.filter((pane) => around.has(pane.session) && isLive(pane, table));
  const soyer = live.find((pane) => pane.root === own.root) ?? live[0];
  if (!soyer)
    throw new Error(
      "this tmux session has no live orchestrator. " +
        "Run /soyer:orchestrator in one of its Claude sessions first",
    );

  const { session } = soyer;
  const inSession = async () => panesIn(new Set([session]), await listPanes());
  const here = panesIn(new Set([session]), panes);
  const byHand = here.filter(
    (pane) => !isLaunched(pane) && !isLive(pane, table) && isRegistered(pane, table),
  );
  const { places, leaves } = plan(panes, session, soyer, new Set(byHand.map((pane) => pane.id)));

  const problems: string[] = [];
  /** Goes on after a failure, and ignores it if the pane or window has been closed meanwhile. */
  const attempt = async (target: string, what: string, act: () => Promise<unknown>) => {
    try {
      await act();
      return true;
    } catch (error) {
      const left = await listPanes();
      if (left.some((pane) => pane.id === target || pane.windowId === target))
        problems.push(`${what}: ${error instanceof Error ? error.message : error}`);
      return false;
    }
  };
  /** Opens a window for a pane after Soyer's. A pane that is alone takes its window along. */
  const open = async (pane: Pane, place: Place, after: string) => {
    const window = ["-t", `=${session}:${after}`, "-n", nameOf(place)];
    const stays = `Pane ${pane.id} stays in window ${pane.window}`;
    const command = ["break-pane", "-d", "-a", "-s", pane.id, ...window];
    if (await attempt(pane.id, stays, () => tmux(...command)))
      await attempt(pane.id, unfinished(pane, place), () => setUp(pane, place));
  };

  const before = await look();
  try {
    if (leaves) {
      await open(soyer, WINDOW, soyer.windowId);
      const now = await inSession();
      const left = now.find((pane) => pane.windowId === soyer.windowId && pane.id !== soyer.id);
      const moved = now.find((pane) => pane.id === soyer.id)?.windowId !== soyer.windowId;
      if (left && moved && left.window === WINDOW)
        await attempt(left.windowId, `Window ${left.windowId} keeps the name ${WINDOW}`, () =>
          giveNameBack(left),
        );
    } else await attempt(soyer.id, unfinished(soyer, WINDOW), () => clear(soyer));

    for (const [id, place] of places) {
      if (place === WINDOW) continue;
      // Windows come and go with each move.
      const now = await inSession();
      const pane = now.find((candidate) => candidate.id === id);
      if (!pane) continue;
      const target = now.find((candidate) => isIn(candidate, place))?.windowId;
      if (target === pane.windowId) continue;
      if (target === undefined) {
        const after = now.find((candidate) => candidate.id === soyer.id) ?? pane;
        await open(pane, place, after.windowId);
        continue;
      }
      await attempt(id, `Pane ${id} stays in window ${pane.window}`, async () => {
        // Once arranged, there is room for one more.
        await spread(target, place);
        const mates = now.filter((candidate) => candidate.windowId === target);
        const beside = place === COOKS ? mates.at(-1)! : mates[0]!;
        await tmux("join-pane", "-d", "-v", "-s", id, "-t", beside.id);
      });
    }

    const windows = new Map<string, Place>();
    const now = await inSession();
    for (const pane of now) {
      const place = places.get(pane.id);
      if (!place) continue;
      const mates = now.filter((other) => other.windowId === pane.windowId);
      if (place === WINDOW ? mates.length === 1 : isIn(pane, place))
        windows.set(pane.windowId, place);
    }
    for (const [window, place] of windows) {
      const mates = now.filter((pane) => pane.windowId === window);
      await attempt(window, `Window ${nameOf(place)} could not be arranged`, async () => {
        await setUp(mates[0]!, place);
        if (mates.length === 1) return;
        if (typeof place === "object")
          await reorder(
            window,
            orderPanes(place, mates).map((pane) => pane.id),
          );
        await spread(window, place);
      });
    }
  } finally {
    await restore(before, (view, act) =>
      attempt(view.pane, `The view of pane ${view.pane} could not be restored`, act),
    );
  }

  const inHere = (views: View[]) => views.filter((view) => view.session === session);
  const changes = describe(inHere(before), inHere(await look()));
  const warnings = unregisteredWarning(here, table).map((warning) => `Warning: ${warning}`);
  const lines = [...changes, ...problems];
  if (lines.length === 0) lines.push("Everything is already in place");
  return { text: [...lines, ...warnings].join("\n"), complete: problems.length === 0 };
}

const nameOf = (place: Place) => (typeof place === "string" ? place : place.id);

const unfinished = (pane: Pane, place: Place) =>
  `The window of pane ${pane.id} could not be set up as ${nameOf(place)}`;

/** Takes away what a window had for another purpose. */
async function clear(pane: Pane, place: Place = WINDOW): Promise<void> {
  const commands = [
    ...(pane.windowEffort && typeof place === "string" ? clearEffortCommands(pane.id) : []),
    ...(pane.windowCooks && place !== COOKS
      ? [["set-option", "-w", "-u", "-t", pane.id, "@soyer_window_cooks"]]
      : []),
  ];
  if (commands.length > 0) await tmuxAll(...commands);
}

/** Gives the window of a pane the name and options of its place. */
async function setUp(pane: Pane, place: Place): Promise<void> {
  await clear(pane, place);
  await tmuxAll(
    ["rename-window", "-t", pane.id, literal(nameOf(place))],
    ["set-option", "-w", "-t", pane.id, "automatic-rename", "off"],
    ...(place === COOKS ? [["set-option", "-w", "-t", pane.id, "@soyer_window_cooks", "1"]] : []),
    ...(typeof place === "object" ? effortCommands(pane.id, place) : []),
  );
}

/** Names a window that Soyer has left after its purpose, or else lets tmux name it again. */
async function giveNameBack({ windowId, windowEffort, windowCooks }: Pane): Promise<void> {
  const name = windowEffort || (windowCooks && COOKS);
  if (name) await tmux("rename-window", "-t", windowId, literal(name));
  else
    await tmuxAll(
      // tmux does this by itself too, but only a moment later.
      ["rename-window", "-t", windowId, "#{E:automatic-rename-format}"],
      ["set-option", "-w", "-t", windowId, "automatic-rename", "on"],
    );
}

const spread = (window: string, place: Place) =>
  place === COOKS ? tmux("select-layout", "-t", window, "tiled") : arrange(window);

/** What the user sees of a pane in one tmux session. */
interface View {
  session: string;
  window: string;
  pane: string;
  current: boolean;
  active: boolean;
  zoomed: boolean;
  layout: string;
  /** Empty while tmux names the window, because that changes by itself. */
  fixedName: string;
  name: string;
}

async function look(): Promise<View[]> {
  const format = [
    ...["#{session_name}", "#{window_id}", "#{pane_id}", "#{window_active}", "#{pane_active}"],
    ...["#{window_zoomed_flag}", "#{window_layout}", "#{?automatic-rename,,#{window_name}}"],
    "#{window_name}",
  ].join("\t");
  const lines = (await tmux("list-panes", "-a", "-F", format)).split("\n").filter(Boolean);
  return lines.map((line) => {
    const [session, window, pane, current, active, zoomed, layout, fixedName, name] = line.split(
      "\t",
    ) as [string, string, string, string, string, string, string, string, string];
    const flags = { current: current === "1", active: active === "1", zoomed: zoomed === "1" };
    return { session, window, pane, ...flags, layout, fixedName, name };
  });
}

/** Zooms what was zoomed, unless it lost a pane, and selects what was selected in each session. */
async function restore(
  before: View[],
  attempt: (view: View, act: () => Promise<unknown>) => Promise<unknown>,
): Promise<void> {
  const now = await look();
  const zoomed = before.filter((view) => view.zoomed && view.active);
  // Zooming twice would undo it, and a linked window is listed more than once.
  for (const view of new Map(zoomed.map((view) => [view.window, view])).values()) {
    const { window, pane } = view;
    const there = now.filter((view) => view.window === window);
    const kept = before
      .filter((view) => view.window === window)
      .every((old) => there.some((view) => view.pane === old.pane));
    if (kept && !there[0]!.zoomed) await attempt(view, () => tmux("resize-pane", "-Z", "-t", pane));
  }
  for (const view of before.filter((view) => view.current && view.active)) {
    const { session, pane } = view;
    const there = now.find((view) => view.session === session && view.pane === pane);
    if (!there) continue;
    if (!there.current)
      await attempt(view, () => tmux("select-window", "-t", `=${session}:${there.window}`));
    if (!there.active) await attempt(view, () => tmux("select-pane", "-t", pane));
  }
}

/** One line for each window that is not as it was. */
function describe(before: View[], after: View[]): string[] {
  const windows = (views: View[]) => Map.groupBy(views, (view) => view.window);
  const key = (views: View[] = []) =>
    views.map(({ pane, layout, fixedName }) => [pane, layout, fixedName].join()).join("\n");
  const [old, now] = [windows(before), windows(after)];
  return [
    ...[...now]
      .filter(([window, views]) => key(views) !== key(old.get(window)))
      .map(([, views]) => `Window ${views[0]!.name}: ${views.map(({ pane }) => pane).join(", ")}`),
    ...[...old]
      .filter(([window]) => !now.has(window))
      .map(([, views]) => `Window ${views[0]!.name} closed, because its last pane moved`),
  ];
}
