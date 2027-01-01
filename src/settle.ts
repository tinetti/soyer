import { join } from "node:path";
import type { NeedCode } from "./board.ts";
import { CHECK_LIMIT_MS, type CheckResult, runCheck } from "./checks.ts";
import { load } from "./contract.ts";
import { type WorkerEvent, writeEvent } from "./events.ts";
import { headOf, worktrees } from "./git.ts";
import { saveCheck } from "./progress.ts";
import { findWorktree } from "./state.ts";
import { changeState, listPanes } from "./tmux.ts";

/** Early enough for the orchestrator to hear of it within 30 seconds. */
const STILL_CHECKING_MS = 20_000;
/** A check can load the machine so much that tmux does not answer in time. */
const TMUX_ATTEMPTS = 3;

/** The turn that a cook has just ended. */
export interface Turn {
  pane: string;
  attempt: string;
  turn: string;
}

/** A worker whose turn has ended. */
export interface Job extends Turn {
  root: string;
  effort: string;
  leg: string;
}

export const settleArgs = ({ root, effort, leg, pane, attempt, turn }: Job): string[] => [
  ...["settle", root, effort, leg, pane, attempt, turn],
];

/** Runs the leg's check, then labels the worker's pane and stores an event for the orchestrator. */
export async function settle(
  job: Job,
  { checkMs = CHECK_LIMIT_MS, stillMs = STILL_CHECKING_MS } = {},
): Promise<void> {
  const { root, effort, leg, pane } = job;
  const store = (kind: WorkerEvent["kind"], detail?: string) =>
    writeEvent(root, { kind, effort, leg, pane, ...(detail && { detail }) });

  let notice: Promise<void> | undefined;
  const timer = setTimeout(() => {
    notice = isCurrent(job)
      .then((current) => (current ? store("still-checking") : undefined))
      .catch(() => {});
  }, stillMs);
  const problem = await check(job, checkMs);
  clearTimeout(timer);
  await notice;

  let outcome: Outcome;
  try {
    outcome = await endTurn(job, problem === null ? "done" : "attention", problem?.code);
  } catch (error) {
    // The worker may have gone on since, so this must not say that the leg is done.
    const reason = error instanceof Error ? error.message : error;
    const result = problem?.text ?? "its check passes";
    store("needs-attention", `its pane could not be updated (${reason}); ${result}`);
    return;
  }
  // Whoever closed the pane knows that the leg was not done.
  if (problem === null && outcome !== "superseded") store("done");
  else if (problem !== null && outcome === "applied") store("needs-attention", problem.text);
}

export type Outcome = "applied" | "closed" | "superseded";

/** Changes the state of a cook's pane, unless the cook has gone on since. */
export async function endTurn(
  { pane, attempt, turn }: Turn,
  state: string,
  code?: NeedCode,
): Promise<Outcome> {
  const need = code && { code, since: Math.floor(Date.now() / 1000) };
  // In one step with the change, so that a prompt typed just now can't be followed by "done".
  const when = `#{&&:#{==:#{@soyer_turn},${turn}},#{==:#{@soyer_attempt},${attempt}}}`;
  for (let left = TMUX_ATTEMPTS - 1; ; left--) {
    try {
      if ((await changeState(pane, state, { when, sameTurn: true, need })) !== null)
        return "applied";
      const open = (await listPanes()).some((candidate) => candidate.id === pane);
      return open ? "superseded" : "closed";
    } catch (error) {
      if (left === 0) throw error;
      await Bun.sleep(1000);
    }
  }
}

/** Whether the worker is still where it was when its turn ended. */
async function isCurrent({ pane, attempt, turn }: Turn): Promise<boolean> {
  return (await listPanes()).some(
    (candidate) =>
      candidate.id === pane && candidate.turn === turn && candidate.attempt === attempt,
  );
}

interface Problem {
  code: NeedCode;
  text: string;
}

/** Why the leg is not done, or null if it is. Nobody sees this process, so nothing is thrown. */
async function check(job: Job, timeoutMs: number): Promise<Problem | null> {
  try {
    const contract = await load(join(job.root, ".soyer", "contract.json"));
    const effort = contract.efforts.find((candidate) => candidate.id === job.effort);
    const leg = effort?.legs.find((candidate) => candidate.id === job.leg);
    if (!effort || !leg) throw new Error("the leg is no longer in the plan");
    const worktree = findWorktree(job.root, effort, await worktrees(job.root));
    if (!worktree) throw new Error(`no worktree has ${effort.branch} checked out`);
    // Without the commit, nobody could tell later whether the result is out of date.
    const commit = await headOf(worktree.path).catch(() => null);
    const result = await runCheck(leg, worktree.path, timeoutMs);
    if (commit !== null)
      saveCheck(job.root, effort.id, leg.id, {
        ...{ check: leg.check, commit, result: result.kind, at: Date.now() },
      });
    return describe(result);
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    return { code: "check-broken", text: `its check could not run: ${reason}` };
  }
}

function describe(result: CheckResult): Problem | null {
  switch (result.kind) {
    case "pass":
      return null;
    case "timeout":
      return { code: "check-slow", text: "its check did not finish in time" };
    case "fail":
      return {
        code: "check-failed",
        text: `its check does not pass (exit code ${result.exitCode})${result.tail && `: ${result.tail}`}`,
      };
  }
}
