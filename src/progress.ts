import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cookStatus, mayWork } from "./board.ts";
import { runCheck } from "./checks.ts";
import { type Effort, type Leg, load } from "./contract.ts";
import { branches, headOf, type Worktree, worktrees } from "./git.ts";
import { findPr, isPrCheck, isPullRequest, type PullRequest } from "./github.ts";
import { findWorktree } from "./state.ts";
import { listPanes } from "./tmux.ts";

/** How long all checks of a refresh may take together. */
const CHECK_BUDGET_MS = 60_000;

const RESULTS = ["pass", "fail", "timeout"] as const;

export interface SavedCheck {
  /** The command that ran. Another one makes this out of date. */
  check: string;
  /** HEAD of the worktree before the check started. */
  commit: string;
  result: (typeof RESULTS)[number];
  /** In ms. */
  at: number;
}

export interface SavedPr {
  pr: PullRequest | "none";
  /** In ms. */
  at: number;
}

/** What is known of one effort. Its checks are by leg. */
export interface Results {
  pr?: SavedPr;
  checks: Map<string, SavedCheck>;
}

const folder = (root: string) => join(root, ".soyer", "progress");
const checkFile = (root: string, effort: string, leg: string) =>
  join(folder(root), "checks", effort, `${leg}.json`);
const prFile = (root: string, effort: string) => join(folder(root), "prs", `${effort}.json`);

/** Saves a check's result. Nothing depends on that, so a failure to save is ignored. */
export const saveCheck = (root: string, effort: string, leg: string, saved: SavedCheck): void =>
  write(root, checkFile(root, effort, leg), saved);

export const savePr = (root: string, effort: string, saved: SavedPr): void =>
  write(root, prFile(root, effort), saved);

function write(root: string, file: string, value: SavedCheck | SavedPr): void {
  const temporary = join(dirname(file), `${crypto.randomUUID()}.tmp`);
  try {
    makeFolder(root, dirname(file));
    writeFileSync(temporary, JSON.stringify(value));
    renameSync(temporary, file);
  } catch {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Its folder is not one.
    }
  }
}

/** Never creates .soyer: if that is gone, so is the plan, and git would not ignore a new one. */
function makeFolder(root: string, path: string): void {
  if (path !== folder(root)) makeFolder(root, dirname(path));
  try {
    mkdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export function readCheck(root: string, effort: string, leg: string): SavedCheck | undefined {
  const { check, commit, result, at } = read(checkFile(root, effort, leg));
  const known = RESULTS.find((kind) => kind === result);
  if (!known || typeof check !== "string" || typeof commit !== "string" || !isTime(at)) return;
  return { check, commit, result: known, at };
}

export function readPr(root: string, effort: string): SavedPr | undefined {
  const { pr, at } = read(prFile(root, effort));
  if ((pr !== "none" && !isPullRequest(pr)) || !isTime(at)) return;
  return { pr, at };
}

const isTime = (value: unknown): value is number => typeof value === "number" && value > 0;

/** A file that is missing or damaged has no fields. */
function read(file: string): Record<string, unknown> {
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}

const newer = <T extends { at: number }>(a: T | undefined, b: T | undefined) =>
  a && b ? (b.at > a.at ? b : a) : (a ?? b);

/**
 * Reads the saved results of some efforts. Of `known`, which may hold what could not be saved, the
 * newer results stay.
 */
export function readResults(
  root: string,
  efforts: Effort[],
  known?: Map<string, Results>,
): Map<string, Results> {
  return new Map(
    efforts.map(({ id, legs }) => {
      const before = known?.get(id);
      const pr = newer(before?.pr, readPr(root, id));
      const checks = legs.flatMap((leg) => {
        const check = newer(before?.checks.get(leg.id), readCheck(root, id, leg.id));
        return check ? [[leg.id, check] as const] : [];
      });
      return [id, { ...(pr && { pr }), checks: new Map(checks) }];
    }),
  );
}

/** What the board shows of a project's plan. */
export interface Progress {
  project: string;
  efforts: Effort[];
  results: Map<string, Results>;
  /** Null if git could not tell. */
  git: { branches: Set<string>; worktrees: Worktree[] } | null;
  /** Why some of it may be out of date. */
  problems: Set<string>;
}

/** Reads the plan and what was saved of it, without running a check, gh or glab. */
export async function readProgress(root: string, known?: Map<string, Results>): Promise<Progress> {
  const { project, efforts } = await load(join(root, ".soyer", "contract.json"));
  const problems = new Set<string>();
  const git = await Promise.all([branches(root), worktrees(root)]).then(
    ([branches, worktrees]) => ({ branches, worktrees }),
    (error) => {
      problems.add(`No checks were run: ${reasonOf(error)}`);
      return null;
    },
  );
  return { project, efforts, results: readResults(root, efforts, known), git, problems };
}

export interface RefreshOptions {
  /** Whether the user asked. Then current legs are checked again even if nothing has changed. */
  again: boolean;
  /** Stops the checks and lookups that this started. Nothing is saved for them. */
  signal: AbortSignal;
  budgetMs?: number;
  /** Called after each change to the progress. */
  changed?: () => void;
  /** Called for an effort whose check has to wait, because a cook may be working there. */
  busy?: (effort: string) => void;
}

/** Looks up every PR and runs the checks whose results are out of date. */
export async function refreshProgress(
  root: string,
  progress: Progress,
  { again, signal, budgetMs = CHECK_BUDGET_MS, changed = () => {}, busy }: RefreshOptions,
): Promise<void> {
  const { results, git, problems } = progress;
  let deadline: number | undefined;

  const lookUp = async ({ id, branch }: Effort, found: Results) => {
    const lookup = await findPr(root, branch, signal);
    if (signal.aborted) return;
    if (lookup.pr === "unknown")
      problems.add(`${lookup.service} could not be reached: ${lookup.reason}`);
    else {
      found.pr = { pr: lookup.pr, at: Date.now() };
      savePr(root, id, found.pr);
    }
    changed();
  };

  /** Runs one check, unless a cook may be working there. Returns its result, or null if it has none. */
  const check = async (
    effort: Effort,
    leg: Leg,
    worktree: string,
    commit: string,
    before: SavedCheck | undefined,
  ) => {
    // At the last moment, because a cook may have started since the popup opened.
    if (await mayHaveWorkingCook(root, effort.id)) {
      busy?.(effort.id);
      return null;
    }
    const started = Date.now();
    deadline ??= started + budgetMs;
    // A check that never started did not time out either.
    if (signal.aborted || started >= deadline) return null;
    const { kind } = await runCheck(leg, worktree, deadline - started, signal);
    if (signal.aborted) return null;
    const at = Date.now();
    const other = readCheck(root, effort.id, leg.id);
    // A cook that has stopped since had its own check, which saw more of its work.
    if (other && other.at > started && other.at <= at) return other;
    // Running out of this short time says nothing against a pass, which had longer.
    if (kind === "timeout" && before?.result === "pass" && before.check === leg.check) {
      problems.add(
        `${effort.id}: the check of ${leg.id} took too long, so this is its last result`,
      );
      return before;
    }
    const saved: SavedCheck = { check: leg.check, commit, result: kind, at };
    saveCheck(root, effort.id, leg.id, saved);
    return saved;
  };

  const checkLegs = async (effort: Effort, found: Results, worktree: string) => {
    for (const leg of effort.legs) {
      const commit = await headOf(worktree);
      if (signal.aborted) return;
      let saved = newer(found.checks.get(leg.id), readCheck(root, effort.id, leg.id));
      // A PR can be opened without a new commit.
      const passing = saved?.result === "pass" || !isPrCheck(leg.check, effort.branch);
      const fresh = saved?.check === leg.check && saved.commit === commit && passing;
      if (!saved || !fresh || (again && saved.result !== "pass")) {
        const result = await check(effort, leg, worktree, commit, saved);
        if (!result) return;
        saved = result;
      }
      found.checks.set(leg.id, saved);
      changed();
      if (saved.result !== "pass") return;
    }
  };

  await Promise.all(
    progress.efforts.map(async (effort) => {
      const found = results.get(effort.id)!;
      // First, because a merged effort needs no checks.
      await lookUp(effort, found);
      const { pr } = found.pr ?? {};
      if (signal.aborted || !git || (typeof pr === "object" && pr.state === "MERGED")) return;
      const worktree = findWorktree(root, effort, git.worktrees);
      if (!worktree) return;
      try {
        await checkLegs(effort, found, worktree.path);
      } catch (error) {
        problems.add(`${effort.id} was not checked: ${reasonOf(error)}`);
        changed();
      }
    }),
  );
}

async function mayHaveWorkingCook(root: string, effort: string): Promise<boolean> {
  const now = Date.now() / 1000;
  return (await listPanes()).some(
    (pane) => pane.root === root && pane.effort === effort && mayWork(cookStatus(pane, now)),
  );
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
