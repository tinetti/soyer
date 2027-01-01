import { unique } from "./cooks.ts";
import {
  isLead,
  listPanes,
  literal,
  type Pane,
  tagCommands,
  tagPane,
  tmux,
  tmuxAll,
} from "./tmux.ts";

export interface Worker {
  cwd: string;
  env: Record<string, string>;
  command: string[];
  tags: Record<string, string>;
}

/** An effort of a project, as its window and panes are tagged. */
export interface EffortKey {
  root: string;
  id: string;
}

// Worked out by tmux itself, so that it is right even when nothing of Soyer's is running.
const exited = "#{&&:#{pane_dead},#{!=:#{@soyer_state},done}}";

/** The label of a cook in each of its states. */
function labels(cook: string, states: Record<string, string>): string {
  const label = (text: string, mark = "", colour = "") =>
    // A comma would end a branch of the format.
    `${colour && `#[fg=${colour}]`}${mark}${cook} · ` +
    `${text.replaceAll(",", "#,")}${colour && "#[default]"}`;
  const live = Object.entries({
    starting: label("starting"),
    working: label("working"),
    attention: label("needs attention", "! ", "yellow"),
    ...Object.fromEntries(
      Object.entries(states).map(([state, text]) => [
        state,
        state === "done" ? label(text, "✓ ", "green") : label(text),
      ]),
    ),
  }).reduce(
    (otherwise, [state, text]) => `#{?#{==:#{@soyer_state},${state}},${text},${otherwise}}`,
    label("#{@soyer_state}"),
  );
  return ` #{?${exited},${label("exited", "✗ ", "red")},${live}} `;
}

const LEG = labels("leg #{@soyer_number} #{@soyer_leg}", { done: "done, safe to close" });
const LEAD = labels("lead", { idle: "waiting for its legs", done: "every leg done" });
// Panes that are not Soyer's get tmux's default title.
const BORDER =
  `#{?#{==:#{@soyer_role},lead},${LEAD},#{?@soyer_leg,${LEG},` +
  `#{?pane_active,#[reverse],}#{pane_index}#[default] "#{pane_title}"}}`;

const start = ({ cwd, env }: Worker) => [
  ...["-c", literal(cwd)],
  ...Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
];

/** Opens an effort's window after another one, with a worker in it. Returns the worker's pane. */
export async function openWindow(
  after: string,
  effort: EffortKey,
  worker: Worker,
): Promise<string> {
  const pane = await create(worker, [
    ...["new-window", "-d", "-a", "-t", after, "-n", literal(effort.id)],
  ]);
  await tmuxAll(...effortCommands(pane, effort));
  return pane;
}

/** The commands that set up the window of a pane for an effort, apart from its name. */
export const effortCommands = (pane: string, effort: EffortKey): string[][] =>
  Object.entries({
    "automatic-rename": "off",
    "pane-border-status": "top",
    "pane-border-format": BORDER,
    // Not @soyer_root and @soyer_effort: panes without their own value would inherit those.
    "@soyer_window_root": effort.root,
    "@soyer_window_effort": effort.id,
  }).map(([name, value]) => ["set-option", "-w", "-t", pane, name, value]);

/** The commands that undo this when the window gets another purpose. */
export const clearEffortCommands = (pane: string): string[][] =>
  [
    ...["pane-border-status", "pane-border-format", "main-pane-width"],
    ...["@soyer_window_root", "@soyer_window_effort"],
  ].map((name) => ["set-option", "-w", "-u", "-t", pane, name]);

/**
 * The order of the panes in an effort's window: first the current leg's, then the lead, then the
 * other legs downwards, then the rest. The current leg is the one just launched, if any, or else the
 * live one with the highest number, or else the highest dead one.
 */
export function orderPanes(effort: EffortKey, panes: Pane[], launched?: string): Pane[] {
  const isOurs = (pane: Pane) => pane.root === effort.root && pane.effort === effort.id;
  const id = (pane: Pane) => Number(pane.id.slice(1));
  // Two panes can have the same leg, or both be leads, and must not change places each time.
  const newest = (a: Pane, b: Pane) => Number(b.attempt) - Number(a.attempt) || id(b) - id(a);
  const ours = panes.filter(isOurs);
  const leads = ours.filter(isLead).sort((a, b) => Number(a.dead) - Number(b.dead) || newest(a, b));
  const legs = ours
    .filter((pane) => !isLead(pane))
    .sort((a, b) => Number(b.number) - Number(a.number) || newest(a, b));
  const main =
    legs.find((pane) => pane.id === launched) ?? legs.find((pane) => !pane.dead) ?? legs[0];
  return [
    ...(main ? [main] : []),
    ...leads,
    ...legs.filter((pane) => pane !== main),
    ...panes.filter((pane) => !isOurs(pane)),
  ];
}

/** Puts the panes of a window in this order, without moving the focus. */
export async function reorder(window: string, wanted: string[]): Promise<void> {
  for (const [index, pane] of wanted.entries()) {
    const { panes, active } = await survey(window);
    const there = panes[index];
    if (there && there !== pane) await swap(there, pane, active);
  }
}

/** Adds a worker to an effort's window, in its place there. Returns its pane. */
export function addPane(window: string, effort: EffortKey, worker: Worker): Promise<string> {
  return keepingZoom(window, async () => {
    // The main pane has the window's full height, so once arranged there is room to split it.
    await arrange(window);
    const { first } = await survey(window);
    const pane = await create(worker, ["split-window", "-d", "-v", "-t", first]);
    await putInOrder(window, effort, pane);
    return pane;
  });
}

/** Starts a worker in a pane whose process has exited. */
export async function reusePane(
  window: string,
  effort: EffortKey,
  pane: string,
  worker: Worker,
): Promise<void> {
  // The tags come first, so that nothing the worker reports can be overwritten. It is all one step,
  // because a dead pane with a new worker's tags looks as if that worker had exited.
  await tmuxAll(...tagCommands(pane, worker.tags), [
    ...["respawn-pane", "-t", pane, ...start(worker), "--"],
    ...worker.command,
  ]);
  await keepingZoom(window, () => putInOrder(window, effort, pane));
}

async function create(worker: Worker, command: string[]): Promise<string> {
  const created = await tmux(
    ...command,
    ...["-P", "-F", "#{pane_id}", ...start(worker), "--"],
    ...worker.command,
  );
  const pane = created.trim();
  try {
    await tagPane(pane, worker.tags);
  } catch (error) {
    // Without its tags, nobody would know that this is a worker.
    await tmux("kill-pane", "-t", pane).catch(() => {});
    throw error;
  }
  return pane;
}

async function survey(window: string) {
  const format = "#{pane_id} #{pane_active} #{window_zoomed_flag}";
  const panes = (await tmux("list-panes", "-t", window, "-F", format))
    .trim()
    .split("\n")
    .map((line) => line.split(" "));
  return {
    panes: panes.map((pane) => pane[0]!),
    first: panes[0]![0]!,
    active: panes.find((pane) => pane[1] === "1")![0]!,
    zoomed: panes[0]![2] === "1",
  };
}

async function putInOrder(window: string, effort: EffortKey, launched: string): Promise<void> {
  const panes = unique(await listPanes()).filter((pane) => pane.windowId === window);
  // An earlier version of Soyer may have opened the window, without the labels of today.
  await tmuxAll(...effortCommands(launched, effort));
  await reorder(
    window,
    orderPanes(effort, panes, launched).map((pane) => pane.id),
  );
  await arrange(window);
}

async function swap(a: string, b: string, active: string): Promise<void> {
  // Even with -d, tmux moves the focus when the active pane is the target, but not the source.
  const [source, target] = active === a ? [a, b] : [b, a];
  await tmux("swap-pane", "-d", "-s", source, "-t", target);
}

/** Makes the first pane large on the left, and stacks the others on the right. */
export async function arrange(window: string): Promise<void> {
  await tmux("set-option", "-w", "-t", window, "main-pane-width", "66%");
  await tmux("select-layout", "-t", window, "main-vertical");
}

/** Splitting and arranging undo the user's zoom. */
async function keepingZoom<T>(window: string, change: () => Promise<T>): Promise<T> {
  const { zoomed, active } = await survey(window);
  try {
    return await change();
  } finally {
    if (zoomed && !(await survey(window)).zoomed) await tmux("resize-pane", "-Z", "-t", active);
  }
}
