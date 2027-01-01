import type { EffortView, ProjectView } from "./state.ts";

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

const UNFINISHED: EffortView["phase"][] = ["active", "legs-done", "worktree-missing"];

/** One line for each unfinished effort that plans to touch the same files. */
export function overlapWarnings(view: ProjectView, id: string): string[] {
  const mine = view.efforts.find((item) => item.effort.id === id)?.effort.files ?? [];
  return view.efforts
    .filter((item) => item.effort.id !== id && UNFINISHED.includes(item.phase))
    .flatMap(({ effort }) => {
      const shared = sharedFiles(mine, effort.files);
      return shared.length > 0 ? [`Overlaps ${effort.id}: ${shared.join(", ")}`] : [];
    });
}
