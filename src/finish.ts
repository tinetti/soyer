import { countUnmerged, removeWorktree, uncommitted } from "./git.ts";
import { deriveState, type EffortView, findEffort } from "./state.ts";
import { isLead, listPanes, type Pane, tmux } from "./tmux.ts";
import { releaseWait } from "./wait.ts";

/** A lead that is idle only waits for news of legs, and none of them is busy either. */
const isBusy = (pane: Pane) =>
  !pane.dead && pane.state !== "done" && !(isLead(pane) && pane.state === "idle");

const USER_DECIDES = "Tell the user why finish refused. Only the user decides what happens next";
const MOST_FILES = 5;

/** Removes an effort's worktree, then closes Soyer's panes. The branch is kept. */
export async function finish(root: string, id: string): Promise<string> {
  const { effort, worktree, pr } = findEffort(await deriveState(root, { checkBudgetMs: 0 }), id);
  const ownPanes = async () =>
    (await listPanes()).filter((pane) => pane.root === root && pane.effort === id);

  const panes = await ownPanes();
  const busy = panes.find(isBusy);
  if (busy)
    throw new Error(
      `the ${isLead(busy) ? "lead" : `cook on ${busy.leg}`} in pane ${busy.id} is ${busy.state || "starting"}. ` +
        `Let it finish, or close it first`,
    );
  if (worktree?.path === root)
    throw new Error(`${effort.branch} is checked out in the main checkout, which is never removed`);
  if (worktree && worktree.branch === null)
    throw new Error(
      `${worktree.path} is not on its branch, so commits could be lost. ` +
        `Finish the rebase, or check out ${effort.branch} there`,
    );
  if (!worktree && panes.length === 0)
    throw new Error(`${id} has no worktree and no panes, so there is nothing to finish`);

  const done: string[] = [];
  if (worktree) {
    const files = await uncommitted(worktree.path);
    if (files.length > 0) {
      const more = files.length > MOST_FILES ? `, and ${files.length - MOST_FILES} more` : "";
      throw new Error(
        `${worktree.path} has uncommitted changes or untracked files: ` +
          `${files.slice(0, MOST_FILES).join(", ")}${more}. ` +
          `Nothing was deleted, and no pane was closed. ${USER_DECIDES}`,
      );
    }
    try {
      await removeWorktree(root, worktree.path);
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : error}. No pane was closed. ${USER_DECIDES}`,
        { cause: error },
      );
    }
    const kept = `The branch ${effort.branch} is kept${await unmerged(root, effort.branch, pr)}`;
    done.push(`Removed the worktree ${worktree.path}. ${kept}`);
  }
  releaseWait(root, id);
  let closed = 0;
  for (const pane of await ownPanes()) {
    try {
      await tmux("kill-pane", "-t", pane.id);
      closed++;
    } catch (error) {
      if ((await ownPanes()).some((left) => left.id === pane.id)) throw error;
    }
  }
  done.push(`Closed ${closed} ${closed === 1 ? "pane" : "panes"}`);
  return done.join("\n");
}

/** What to add about commits on the kept branch that its merged PR does not have. */
async function unmerged(root: string, branch: string, pr: EffortView["pr"]): Promise<string> {
  if (pr === "none" || (pr !== "unknown" && pr.state !== "MERGED")) return "";
  const head = pr === "unknown" ? undefined : pr.headRefOid;
  const count = head ? await countUnmerged(root, branch, head) : null;
  if (pr === "unknown" || count === null)
    return ". Soyer could not check whether it has unmerged commits";
  if (count === 0) return "";
  return `. It has ${count} unmerged ${count === 1 ? "commit" : "commits"}, not in PR #${pr.number}`;
}
