import { existsSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { run } from "./run.ts";

export interface Worktree {
  path: string;
  /** null while detached, as during a rebase. */
  branch: string | null;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await run(["git", ...args], { cwd });
  if (result.code === 0) return result.stdout;
  const reason = result.timedOut ? "timed out" : result.stderr.trim();
  throw new Error(`git ${args[0]} failed in ${cwd}: ${reason}`);
}

/** The main checkout that cwd belongs to, or null outside a git repo. */
export async function mainCheckout(cwd: string): Promise<string | null> {
  let common: string;
  try {
    common = await git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  } catch (error) {
    if (String(error).includes("not a git repository")) return null;
    throw error;
  }
  // In a bare repo or a submodule, the folder above the git directory is not a checkout.
  const root = dirname(common.replace(/\n$/, ""));
  const top = await run(["git", "rev-parse", "--show-toplevel"], { cwd: root });
  if (top.code !== 0 || realpathSync(top.stdout.replace(/\n$/, "")) !== realpathSync(root))
    throw new Error(
      `cannot find a main checkout for ${cwd}; bare repos and submodules are not supported`,
    );
  return root;
}

/** Tracked paths whose first part starts with a dot. */
export async function trackedDotPaths(root: string): Promise<string[]> {
  return (await git(root, "ls-files", "-z", "--", ".*")).split("\0").filter(Boolean);
}

export async function branches(root: string): Promise<Set<string>> {
  const refs = await git(root, "for-each-ref", "--format=%(refname)", "refs/heads");
  return new Set(refs.split("\n").map((ref) => ref.replace("refs/heads/", "")));
}

/** Worktrees whose folder still exists. */
export async function worktrees(root: string): Promise<Worktree[]> {
  const entries = (await git(root, "worktree", "list", "--porcelain", "-z")).split("\0\0");
  return entries.flatMap((entry) => {
    const lines = entry.split("\0");
    const value = (key: string) =>
      lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1);
    const path = value("worktree");
    if (!path || !existsSync(path)) return [];
    return [{ path, branch: value("branch")?.replace("refs/heads/", "") ?? null }];
  });
}
