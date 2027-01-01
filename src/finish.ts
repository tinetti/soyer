import { removeWorktree } from "./git.ts";
import { removeReport } from "./reports.ts";
import { deriveState, findEffort } from "./state.ts";
import { isLead, listPanes, type Pane, tmux } from "./tmux.ts";
import { releaseWait } from "./wait.ts";

/** A lead that is idle only waits for news of legs, and none of them is busy either. */
const isBusy = (pane: Pane) =>
  !pane.dead && pane.state !== "done" && !(isLead(pane) && pane.state === "idle");

/** Removes an effort's worktree, then closes Soyer's panes. The branch is kept. */
export async function finish(root: string, id: string): Promise<string> {
  const { effort, worktree } = findEffort(await deriveState(root, { checkBudgetMs: 0 }), id);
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
    await removeWorktree(root, worktree.path);
    done.push(`Removed the worktree ${worktree.path}. The branch ${effort.branch} is kept`);
  }
  releaseWait(root, id);
  for (const leg of effort.legs) removeReport(root, id, leg.id);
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
