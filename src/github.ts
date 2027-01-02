import { prHost } from "./git.ts";
import { findMr, gitlabHost, mrCheck } from "./gitlab.ts";
import { run } from "./run.ts";
import { quote } from "./shell.ts";

export interface PullRequest {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  url: string;
  /** The commit that it ends with. Results saved by an older version lack it. */
  headRefOid?: string;
}

/** `gitlab` is the host that was asked, if it is a GitLab. `service` is what could not be reached. */
export type PrLookup =
  | { pr: PullRequest | "none"; gitlab?: string }
  | { pr: "unknown"; service: string; reason: string };

/** Looks up a branch's PR on GitHub, or its merge request on GitLab. */
export async function findPr(
  root: string,
  branch: string,
  signal?: AbortSignal,
): Promise<PrLookup> {
  let gitlab: string | null;
  try {
    gitlab = await gitlabHost(root, signal);
  } catch (error) {
    // To ask gh instead could give "none" for a project that is on GitLab.
    const reason = (error as Error).message;
    return { pr: "unknown", service: "The project's host", reason };
  }
  if (gitlab) return findMr(root, gitlab, branch, signal);
  const unknown = (reason: string): PrLookup => ({ pr: "unknown", service: "GitHub", reason });
  const fields = "number,state,url,headRefOid";
  const args = ["--head", branch, "--state", "all", "--limit", "1", "--json", fields];
  const result = await run(["gh", "pr", "list", ...args], { cwd: root, signal });
  if (result.timedOut) return unknown("gh timed out");
  if (result.code !== 0) {
    const reason = result.stderr.trim().split("\n")[0] || "gh failed";
    const host = reason.includes("known GitHub host") ? await prHost(root).catch(() => null) : null;
    if (!host || host === "github.com") return unknown(reason);
    const login = `auth login --hostname ${host}`;
    return {
      ...{ pr: "unknown", service: host },
      reason: `neither gh nor glab knows it. Try gh ${login}, or glab ${login} if it is a GitLab`,
    };
  }
  try {
    const found: unknown = JSON.parse(result.stdout);
    if (Array.isArray(found) && found.length === 0) return { pr: "none" };
    if (Array.isArray(found) && isPullRequest(found[0])) return { pr: found[0] };
  } catch {
    // Reported below.
  }
  return unknown("gh gave an unexpected answer");
}

/** A leg's check that passes once the branch has a PR that is open or merged. */
export const prCheck = (branch: string, gitlab?: string): string =>
  gitlab
    ? mrCheck(gitlab, branch)
    : `gh pr list --head ${quote(branch)} --state all --json state | grep -Eq '"state": *"(OPEN|MERGED)"'`;

/** Whether a leg's check is prCheck(), for either service. */
export const isPrCheck = (check: string, branch: string): boolean =>
  check === prCheck(branch, /^GITLAB_HOST=(\S+) /.exec(check)?.[1]);

export function isPullRequest(value: unknown): value is PullRequest {
  const pr = value as Partial<PullRequest> | null;
  return (
    typeof pr?.number === "number" &&
    typeof pr.url === "string" &&
    ["OPEN", "MERGED", "CLOSED"].includes(pr.state ?? "")
  );
}
