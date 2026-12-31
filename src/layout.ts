import { literal, tagCommands, tagPane, tmux, tmuxAll } from "./tmux.ts";

export interface Worker {
  cwd: string;
  env: Record<string, string>;
  command: string[];
  tags: Record<string, string>;
}

const label = (text: string, mark = "", colour = "") =>
  // A comma would end a branch of the format.
  `${colour && `#[fg=${colour}]`}${mark}leg #{@soyer_number} #{@soyer_leg} · ` +
  `${text.replaceAll(",", "#,")}${colour && "#[default]"}`;

const LABELS = {
  starting: label("starting"),
  working: label("working"),
  attention: label("needs attention", "! ", "yellow"),
  done: label("done, safe to close", "✓ ", "green"),
};

const live = Object.entries(LABELS).reduce(
  (otherwise, [state, text]) => `#{?#{==:#{@soyer_state},${state}},${text},${otherwise}}`,
  label("#{@soyer_state}"),
);
// Worked out by tmux itself, so that it is right even when nothing of Soyer's is running.
const exited = "#{&&:#{pane_dead},#{!=:#{@soyer_state},done}}";
// Panes that are not Soyer's get tmux's default title.
const BORDER =
  `#{?@soyer_leg, #{?${exited},${label("exited", "✗ ", "red")},${live}} ,` +
  `#{?pane_active,#[reverse],}#{pane_index}#[default] "#{pane_title}"}`;

const start = ({ cwd, env }: Worker) => [
  ...["-c", literal(cwd)],
  ...Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
];

/** Opens an effort's window after another one, with a worker in it. Returns the worker's pane. */
export async function openWindow(
  after: string,
  effort: { root: string; id: string },
  worker: Worker,
): Promise<string> {
  const pane = await create(worker, [
    ...["new-window", "-d", "-a", "-t", after, "-n", literal(effort.id)],
  ]);
  const options = {
    "automatic-rename": "off",
    "pane-border-status": "top",
    "pane-border-format": BORDER,
    // Not @soyer_root and @soyer_effort: panes without their own value would inherit those.
    "@soyer_window_root": effort.root,
    "@soyer_window_effort": effort.id,
  };
  for (const [name, value] of Object.entries(options))
    await tmux("set-option", "-w", "-t", pane, name, value);
  return pane;
}

/** Adds a worker to an effort's window, large on the left. Returns its pane. */
export function addPane(window: string, worker: Worker): Promise<string> {
  return keepingZoom(window, async () => {
    // The main pane has the window's full height, so once arranged there is room to split it.
    await arrange(window);
    const { first } = await survey(window);
    const pane = await create(worker, ["split-window", "-d", "-v", "-t", first]);
    await makeMain(window, pane);
    return pane;
  });
}

/** Starts a worker in a pane whose process has exited. */
export async function reusePane(window: string, pane: string, worker: Worker): Promise<void> {
  // The tags come first, so that nothing the worker reports can be overwritten. It is all one step,
  // because a dead pane with a new worker's tags looks as if that worker had exited.
  await tmuxAll(...tagCommands(pane, worker.tags), [
    ...["respawn-pane", "-t", pane, ...start(worker), "--"],
    ...worker.command,
  ]);
  await keepingZoom(window, () => makeMain(window, pane));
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
    first: panes[0]![0]!,
    active: panes.find((pane) => pane[1] === "1")![0]!,
    zoomed: panes[0]![2] === "1",
  };
}

async function makeMain(window: string, pane: string): Promise<void> {
  const { first, active } = await survey(window);
  if (first !== pane) {
    // Even with -d, tmux moves the focus when the active pane is the target, but not the source.
    const [source, target] = active === first ? [first, pane] : [pane, first];
    await tmux("swap-pane", "-d", "-s", source, "-t", target);
  }
  await arrange(window);
}

async function arrange(window: string): Promise<void> {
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
