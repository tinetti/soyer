import type { BoardCook } from "./board.ts";
import type { PullRequest } from "./github.ts";
import type { Progress, SavedCheck } from "./progress.ts";
import { findWorktree } from "./state.ts";

export type LegState = "done" | "current" | "to-come" | "unknown";

export interface PlanLeg {
  number: number;
  title: string;
  state: LegState;
  /** Why it is the current leg. */
  result?: Exclude<SavedCheck["result"], "pass">;
  cook?: BoardCook;
  /** When the result that this shows was found, in ms. */
  at?: number;
}

export interface PlanTask {
  id: string;
  phase: "not-started" | "active" | "legs-done" | "merged" | "worktree-missing";
  pr: PullRequest | "none" | "unknown";
  /** When its PR was looked up, in ms. */
  at?: number;
  lead?: BoardCook;
  /** Empty for a merged task. */
  legs: PlanLeg[];
}

export interface PlanFacts extends Pick<Progress, "tasks" | "results" | "git"> {
  root: string;
  cooks: BoardCook[];
}

/** The whole plan in its order, from what is known already. The rules are deriveState()'s. */
export function planView({ root, tasks, results, git, cooks }: PlanFacts): PlanTask[] {
  return tasks.map((task): PlanTask => {
    const { id } = task;
    const { pr: saved, checks } = results.get(id) ?? { checks: new Map<string, SavedCheck>() };
    const pr: PlanTask["pr"] = saved?.pr ?? "unknown";
    const base = { id, pr, ...(saved && { at: saved.at }) };
    if (typeof pr === "object" && pr.state === "MERGED")
      return { ...base, phase: "merged", legs: [] };

    const own = cooks.filter(({ pane, kind }) => kind !== "hand" && pane.task === id);
    const lead = pick(own.filter(({ kind }) => kind === "lead"));
    const hasWorktree = !git || findWorktree(root, task, git.worktrees) !== null;
    const started = hasWorktree || git.branches.has(task.branch);

    let reached = started;
    const legs = task.legs.map((leg, index): PlanLeg => {
      const cook = pick(own.filter(({ pane, kind }) => kind === "leg" && pane.leg === leg.id));
      const view = { number: index + 1, title: leg.title, ...(cook && { cook }) };
      if (!reached) return { ...view, state: "to-come" };
      const check = checks.get(leg.id);
      reached = check?.result === "pass";
      if (!check) return { ...view, state: "unknown" };
      const { result, at } = check;
      return result === "pass"
        ? { ...view, state: "done", at }
        : { ...view, state: "current", result, at };
    });
    const phase = !started
      ? "not-started"
      : !hasWorktree
        ? "worktree-missing"
        : reached
          ? "legs-done"
          : "active";
    return { ...base, phase, ...(lead && { lead }), legs };
  });
}

/** Of several cooks in one place, one that is still open. */
const pick = (cooks: BoardCook[]) => cooks.find(({ pane }) => !pane.dead) ?? cooks[0];

/** The cooks that the plan shows. */
export const cooksIn = (plan: PlanTask[]): BoardCook[] =>
  plan
    .flatMap(({ lead, legs }) => [lead, ...legs.map(({ cook }) => cook)])
    .filter((cook) => cook !== undefined);

/** When the oldest result on show was found, in ms. */
export function oldest(plan: PlanTask[]): number | undefined {
  const times = plan
    .flatMap(({ at, legs }) => [at, ...legs.map((leg) => leg.at)])
    .filter((at) => at !== undefined);
  return times.length > 0 ? Math.min(...times) : undefined;
}
