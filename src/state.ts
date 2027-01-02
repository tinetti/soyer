import { join } from "node:path";
import { type CheckResult, isOverdue, runCheck } from "./checks.ts";
import { type Contract, type Effort, type Leg, load } from "./contract.ts";
import { branches, uncommitted, type Worktree, worktrees } from "./git.ts";
import { findPr, type PrLookup, type PullRequest } from "./github.ts";
import { isLead, listPanes, type Pane } from "./tmux.ts";

/** Only a lead is ever idle: its turn has ended, and a wait will wake it. */
const PANE_STATES = ["starting", "working", "attention", "idle", "done"] as const;
export type PaneState = (typeof PANE_STATES)[number] | "exited";

export interface LegView {
  leg: Leg;
  number: number;
  result: CheckResult["kind"] | "not-run";
  pane?: { id: string; state: PaneState };
}

export interface EffortView {
  effort: Effort;
  phase: "not-started" | "active" | "legs-done" | "finished" | "worktree-missing";
  current: LegView | null;
  legs: LegView[];
  /** The cook that leads the effort. Without one, or once it has exited, Soyer runs it. */
  lead?: LegView["pane"];
  pr: PullRequest | "none" | "unknown";
  /** Where its branch is checked out, which may be the main checkout. */
  worktree: Worktree | null;
  /** Once its PR is merged: whether the worktree has, or may have, work that finish refuses to delete. */
  uncommitted: boolean;
}

export interface ProjectView {
  contract: Contract;
  efforts: EffortView[];
  warnings: string[];
}

/**
 * Works progress out afresh: from git, GitHub, tmux and the legs' checks. Everything that decides
 * something uses this, and only the board shows saved results. With `only`, the view has just that
 * effort.
 */
export async function deriveState(
  root: string,
  options: { checkBudgetMs: number; only?: string },
): Promise<ProjectView> {
  const contract = await load(join(root, ".soyer", "contract.json"));
  const efforts = contract.efforts.filter(({ id }) => id === (options.only ?? id));
  const [panes, known, trees, lookups] = await Promise.all([
    listPanes(),
    branches(root),
    worktrees(root),
    Promise.all(efforts.map((effort) => findPr(root, effort.branch))),
  ]);
  const own = panes.filter((pane) => pane.root === root);
  const deadline = Date.now() + options.checkBudgetMs;

  const derived = await Promise.all(
    efforts.map((effort, index) =>
      deriveEffort(effort, {
        pr: lookups[index]!.pr,
        hasBranch: known.has(effort.branch),
        worktree: findWorktree(root, effort, trees),
        panes: own.filter((pane) => pane.effort === effort.id),
        deadline,
      }),
    ),
  );
  return {
    contract,
    efforts: derived.map((item) => item.view),
    warnings: [...githubWarning(efforts, lookups), ...derived.flatMap((item) => item.warnings)],
  };
}

export function findEffort(view: ProjectView, id: string): EffortView {
  const found = view.efforts.find((item) => item.effort.id === id);
  if (found) return found;
  const known = view.contract.efforts.map((effort) => effort.id).join(", ");
  throw new Error(`there is no effort ${id}; the contract has ${known || "none yet"}`);
}

function githubWarning(efforts: Effort[], lookups: PrLookup[]): string[] {
  const reason = lookups.flatMap((lookup) => ("reason" in lookup ? [lookup.reason] : []))[0];
  if (reason === undefined) return [];
  const ids = efforts.filter((_, index) => lookups[index]!.pr === "unknown");
  return [
    `GitHub could not be reached (${reason}). PRs are unknown for ${ids.map((effort) => effort.id).join(", ")}, ` +
      `so an effort that was merged may look active or not started`,
  ];
}

export function findWorktree(root: string, effort: Effort, trees: Worktree[]): Worktree | null {
  const path = join(root, ".worktrees", effort.id);
  return (
    trees.find((tree) => tree.branch === effort.branch) ??
    trees.find((tree) => tree.branch === null && tree.path === path) ??
    null
  );
}

interface Facts {
  pr: EffortView["pr"];
  hasBranch: boolean;
  worktree: Worktree | null;
  panes: Pane[];
  deadline: number;
}

async function deriveEffort(
  effort: Effort,
  { pr, hasBranch, worktree, panes, deadline }: Facts,
): Promise<{ view: EffortView; warnings: string[] }> {
  const legs = effort.legs.map((leg, index): LegView => {
    const pane = paneView(panes.filter((candidate) => candidate.leg === leg.id));
    return { leg, number: index + 1, result: "not-run", ...(pane && { pane }) };
  });
  const lead = paneView(panes.filter(isLead));
  const view = (phase: EffortView["phase"], current: LegView | null = null): EffortView => ({
    effort,
    phase,
    current,
    legs,
    ...(lead && { lead }),
    pr,
    worktree,
    uncommitted: false,
  });

  if (typeof pr === "object" && pr.state === "MERGED") {
    const dirty =
      worktree !== null &&
      (await uncommitted(worktree.path).then(
        (files) => files.length > 0,
        () => true,
      ));
    return { view: { ...view("finished"), uncommitted: dirty }, warnings: [] };
  }
  if (!worktree && !hasBranch) return { view: view("not-started", legs[0]), warnings: [] };
  if (!worktree)
    return {
      view: view("worktree-missing"),
      warnings: [
        `${effort.id}: branch ${effort.branch} exists, but no worktree has it checked out`,
      ],
    };

  for (const current of legs) {
    if (current.pane?.state !== "working")
      current.result = (await runCheck(current.leg, worktree.path, deadline - Date.now())).kind;
    if (current.result !== "pass")
      return { view: view("active", current), warnings: laterWorkers(effort, current, legs) };
  }
  return { view: view("legs-done"), warnings: [] };
}

function paneView(panes: Pane[]): LegView["pane"] {
  const pane = panes.find((candidate) => !candidate.dead) ?? panes[0];
  return pane && { id: pane.id, state: paneState(pane) };
}

/** How the cook that Soyer launched in a pane is doing. */
export function paneState(pane: Pane): PaneState {
  if (pane.dead) return "exited";
  if (isOverdue(pane)) return "attention";
  return PANE_STATES.find((state) => state === pane.state) ?? "starting";
}

/** The first leg after the current one that still has a live worker. */
export function laterWorker(current: LegView, legs: LegView[]): LegView | undefined {
  return legs
    .slice(current.number)
    .find((candidate) => candidate.pane && candidate.pane.state !== "exited");
}

function laterWorkers(effort: Effort, current: LegView, legs: LegView[]): string[] {
  const later = laterWorker(current, legs);
  if (!later) return [];
  const problem = {
    fail: `leg ${current.number}'s check no longer passes`,
    timeout: `leg ${current.number}'s check did not finish in time`,
    "not-run": `leg ${current.number} is being worked on`,
    pass: "",
  }[current.result];
  return [`${effort.id}: ${problem}, but leg ${later.number} has a live cook`];
}
