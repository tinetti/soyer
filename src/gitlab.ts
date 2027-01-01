import { remoteHost } from "./git.ts";
import type { PrLookup, PullRequest } from "./github.ts";
import { run } from "./run.ts";
import { quote } from "./shell.ts";

/** A merge that is running locks its MR. It can still fail, so that is not merged yet. */
const STATES: Record<string, PullRequest["state"]> = {
  opened: "OPEN",
  locked: "OPEN",
  merged: "MERGED",
  closed: "CLOSED",
};

/** The host of a project that is on GitLab, or null if it is not, or if that can't be told. */
export async function gitlabHost(root: string): Promise<string | null> {
  const host = await remoteHost(root);
  if (!host || host === "github.com") return null;
  if (/(^|[.-])gitlab([.:-]|$)/.test(host)) return host;
  // A self-hosted one can have any name. glab has this for the hosts that it was logged in to.
  const known = await run(["glab", "config", "get", "api_host", "--host", host], { cwd: root });
  return known.code === 0 && known.stdout.trim() ? host : null;
}

/** What to do if glab has no access to a host. */
export const glabLogin = (host: string): string => `Try glab auth login --hostname ${host}`;

/** What glab says in the box that it draws on stderr, for an error that is not in its JSON. */
const boxed = (stderr: string) =>
  stderr
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && line !== "ERROR");

export async function findMr(
  root: string,
  host: string,
  branch: string,
  signal?: AbortSignal,
): Promise<PrLookup> {
  const unknown = (reason: string): PrLookup => ({ pr: "unknown", service: "GitLab", reason });
  const args = ["--source-branch", branch, "--all", "--per-page", "1", "--output", "json"];
  // Else glab refuses a project that is not on the host that it uses by default.
  const env = { GITLAB_HOST: host };
  const result = await run(["glab", "mr", "list", ...args], { cwd: root, signal, env });
  if (result.timedOut) return unknown("glab timed out");
  if (result.code === 127) return unknown("glab is not installed");
  let answer: unknown;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    // Reported below.
  }
  if (result.code !== 0) {
    const { error } = (answer ?? {}) as { error?: { message?: unknown } };
    const message = String(error?.message ?? boxed(result.stderr) ?? "glab failed").split("\n")[0]!;
    // GitLab says 404 about a private project to someone who is not logged in.
    const mayNeedLogin = /\b40[134]\b/.test(message);
    return unknown(
      mayNeedLogin
        ? `glab is not logged in to ${host}, or may not see this project: ${message}. ${glabLogin(host)}`
        : message,
    );
  }
  if (Array.isArray(answer) && answer.length === 0) return { pr: "none" };
  const mr = Array.isArray(answer) ? (answer[0] as Record<string, unknown> | null) : null;
  const state = STATES[String(mr?.state)];
  if (state && typeof mr?.iid === "number" && typeof mr.web_url === "string")
    return { pr: { number: mr.iid, state, url: mr.web_url } };
  return unknown("glab gave an unexpected answer");
}

/** A leg's check that passes once the branch has an MR that is open or merged. */
export const mrCheck = (host: string, branch: string): string =>
  `GITLAB_HOST=${host} glab mr list --source-branch ${quote(branch)} --all --output json | ` +
  `grep -Eq '"state": *"(opened|locked|merged)"'`;
