import { run } from "./run.ts";
import { quote } from "./shell.ts";

export interface PullRequest {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  url: string;
  /** Its last commit, if that was looked up. */
  headRefOid?: string;
}

export type PrLookup = { pr: PullRequest | "none" } | { pr: "unknown"; reason: string };

export interface PrDetails extends PullRequest {
  title: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  headRefName: string;
  baseRefName: string;
  changedFiles: number;
  additions: number;
  deletions: number;
  /** Check runs have a status and a conclusion, and older commit statuses have a state. */
  statusCheckRollup: { status?: string; conclusion?: string; state?: string }[];
}

const DETAILS: (keyof PrDetails)[] = [
  ...(["number", "state", "url", "title", "isDraft", "isCrossRepository"] as const),
  ...(["headRefName", "baseRefName", "changedFiles", "additions", "deletions"] as const),
  "statusCheckRollup",
];

/** A PR by number, URL or branch, or that of the folder's branch. Null if it can't be looked up. */
export async function viewPr(
  dir: string,
  ref: string | undefined,
  repo: string | undefined,
): Promise<PrDetails | null> {
  const which = [...(ref === undefined ? [] : [ref]), ...(repo ? ["--repo", repo] : [])];
  const { code, stdout } = await run(["gh", "pr", "view", ...which, "--json", DETAILS.join(",")], {
    cwd: dir,
  });
  if (code !== 0) return null;
  try {
    const pr = JSON.parse(stdout) as Partial<PrDetails> | null;
    const complete = isPullRequest(pr) && DETAILS.every((field) => field in pr);
    return complete ? (pr as PrDetails) : null;
  } catch {
    return null;
  }
}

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
