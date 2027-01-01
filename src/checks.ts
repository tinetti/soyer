import type { Leg } from "./contract.ts";
import { run } from "./run.ts";
import type { Pane } from "./tmux.ts";

/** How long a leg's check may take after its worker stops. */
export const CHECK_LIMIT_MS = 10 * 60_000;
/** The same, with time to store the result. After this, the process that ran it must have died. */
export const SETTLE_LIMIT_S = CHECK_LIMIT_MS / 1000 + 60;

/** A worker that has fired no hook by now is stuck before its first prompt. */
export const START_LIMIT_S = 20;

/** Whether the check of a worker that stopped may still report its result. */
export const isSettling = (pane: Pane, now = Date.now() / 1000) =>
  pane.settling !== "" && now - Number(pane.settling) < SETTLE_LIMIT_S;

/** Whether a worker stopped, but the result of its check never came. */
export const isOverdue = (pane: Pane) =>
  !pane.dead && pane.state === "working" && pane.settling !== "" && !isSettling(pane);

export type CheckResult =
  { kind: "pass" } | { kind: "fail"; exitCode: number; tail: string } | { kind: "timeout" };

/** With a signal that aborts, the result means nothing. */
export async function runCheck(
  leg: Leg,
  worktree: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CheckResult> {
  if (timeoutMs <= 0) return { kind: "timeout" };
  const result = await run(["sh", "-c", `exec 2>&1\n${leg.check}`], {
    cwd: worktree,
    timeoutMs,
    tailBytes: 64 * 1024,
    killLeftovers: true,
    signal,
  });
  if (result.timedOut) return { kind: "timeout" };
  if (result.code === 0) return { kind: "pass" };
  const tail = (result.stdout + result.stderr).trimEnd().split("\n").slice(-10).join("\n");
  return { kind: "fail", exitCode: result.code, tail };
}
