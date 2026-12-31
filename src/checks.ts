import type { Leg } from "./contract.ts";
import { run } from "./run.ts";

export type CheckResult =
  { kind: "pass" } | { kind: "fail"; exitCode: number; tail: string } | { kind: "timeout" };

export async function runCheck(
  leg: Leg,
  worktree: string,
  timeoutMs: number,
): Promise<CheckResult> {
  if (timeoutMs <= 0) return { kind: "timeout" };
  const result = await run(["sh", "-c", `exec 2>&1\n${leg.check}`], {
    cwd: worktree,
    timeoutMs,
    tailBytes: 64 * 1024,
    killLeftovers: true,
  });
  if (result.timedOut) return { kind: "timeout" };
  if (result.code === 0) return { kind: "pass" };
  const tail = (result.stdout + result.stderr).trimEnd().split("\n").slice(-10).join("\n");
  return { kind: "fail", exitCode: result.code, tail };
}
