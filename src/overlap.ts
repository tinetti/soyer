import type { ProjectView, TaskView } from "./state.ts";

const normalise = (path: string) => path.replace(/\/{2,}/g, "/").replace(/^(\.\/)+|^\.$/, "");

function contains(folder: string, path: string): boolean {
  if (folder === "") return true;
  return folder.endsWith("/") && (path.startsWith(folder) || `${path}/` === folder);
}

/** The paths that both lists cover. A trailing slash means a whole directory. */
export function sharedFiles(mine: string[], theirs: string[]): string[] {
  const shared = new Set<string>();
  for (const a of mine.map(normalise)) {
    for (const b of theirs.map(normalise)) {
      if (a === b || contains(b, a)) shared.add(a || "./");
      else if (contains(a, b)) shared.add(b);
    }
  }
  return [...shared];
}

const UNFINISHED: TaskView["phase"][] = ["active", "legs-done", "worktree-missing"];

/** One line for each unfinished task that plans to touch the same files. */
export function overlapWarnings(view: ProjectView, id: string): string[] {
  const mine = view.tasks.find((item) => item.task.id === id)?.task.files ?? [];
  return view.tasks
    .filter((item) => item.task.id !== id && UNFINISHED.includes(item.phase))
    .flatMap(({ task }) => {
      const shared = sharedFiles(mine, task.files);
      return shared.length > 0 ? [`Overlaps ${task.id}: ${shared.join(", ")}`] : [];
    });
}
