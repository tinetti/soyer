import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { load, locate, refuseTracked, save } from "./contract.ts";
import { readEvents } from "./events.ts";
import { checkPrereqs } from "./prereqs.ts";
import { orchestratorTitle, renderRebrief } from "./render.ts";
import { deriveState } from "./state.ts";
import { isOrchestrator, listPanes, ownPane, tagPane, tmux } from "./tmux.ts";
import { isWaiting } from "./wait.ts";

/** Makes this pane the project's orchestrator and returns the text to show. */
export async function promote(cwd: string, checkBudgetMs: number): Promise<string> {
  const pane = ownPane();
  if (!pane) throw new Error("not inside tmux. Start Claude Code in a tmux session and try again");
  const { missing, warnings } = await checkPrereqs();
  if (missing.length > 0) throw new Error(`not installed: ${missing.join(", ")}`);
  const place = await locate(cwd);
  if (!place) throw new Error(`${cwd} is not in a git repo`);
  const { root, path } = place;

  const panes = await listPanes();
  if (!panes.some((candidate) => candidate.id === pane))
    throw new Error(`tmux has no pane ${pane}, so this session cannot be promoted`);
  const other = panes.find((candidate) => candidate.id !== pane && isOrchestrator(candidate, root));
  if (other)
    throw new Error(
      `this project already has an orchestrator: pane ${other.id} in window ${other.window} of ` +
        `tmux session ${other.session}. Use that one, or close its pane first`,
    );

  await refuseTracked(root);
  if (existsSync(path)) await load(path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(join(dirname(path), ".gitignore"), "*\n");
  if (!existsSync(path))
    save(path, { version: 1, project: basename(root), goal: "", efforts: [], decisions: [] });

  await tagPane(pane, { role: "orchestrator", root });
  await tmux("rename-window", "-t", pane, "soyer");
  await tmux("set-option", "-w", "-t", pane, "automatic-rename", "off");

  const view = await deriveState(root, { checkBudgetMs });
  view.warnings.unshift(...warnings);
  const rebrief = renderRebrief(view, readEvents(root), await isWaiting(root));
  return `${rebrief}\n\n/rename ${orchestratorTitle(basename(root))}`;
}
