import { run } from "./run.ts";
import { quote } from "./shell.ts";

export interface PullRequest {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  url: string;
  /** The commit that it ends with. Results saved by an older version lack it. */
  headRefOid?: string;
}

export type PrLookup = { pr: PullRequest | "none" } | { pr: "unknown"; reason: string };

export async function findPr(
  root: string,
  branch: string,
  signal?: AbortSignal,
): Promise<PrLookup> {
  const fields = "number,state,url,headRefOid";
  const args = ["--head", branch, "--state", "all", "--limit", "1", "--json", fields];
  const result = await run(["gh", "pr", "list", ...args], { cwd: root, signal });
  if (result.timedOut) return { pr: "unknown", reason: "gh timed out" };
  if (result.code !== 0)
    return { pr: "unknown", reason: result.stderr.trim().split("\n")[0] || "gh failed" };
  try {
    const found: unknown = JSON.parse(result.stdout);
    if (Array.isArray(found) && found.length === 0) return { pr: "none" };
    if (Array.isArray(found) && isPullRequest(found[0])) return { pr: found[0] };
  } catch {
    // Reported below.
  }
  return { pr: "unknown", reason: "gh gave an unexpected answer" };
}

/** A leg's check that passes once the branch has a PR that is open or merged. */
export const prCheck = (branch: string): string =>
  `gh pr list --head ${quote(branch)} --state all --json state | grep -Eq '"state": *"(OPEN|MERGED)"'`;

export function isPullRequest(value: unknown): value is PullRequest {
  const pr = value as Partial<PullRequest> | null;
  return (
    typeof pr?.number === "number" &&
    typeof pr.url === "string" &&
    ["OPEN", "MERGED", "CLOSED"].includes(pr.state ?? "")
  );
}
