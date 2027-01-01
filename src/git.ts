import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { run } from "./run.ts";

export interface Worktree {
  path: string;
  /** null while detached, as during a rebase. */
  branch: string | null;
}

/** A bare repo or a submodule, where the folder above the git directory is not a checkout. */
export class NoMainCheckout extends Error {}

const NETWORK_LIMIT_MS = 60_000;
/** Stopping git halfway through a large checkout would leave a partial worktree. */
const CHECKOUT_LIMIT_MS = 600_000;

function git(cwd: string, ...args: string[]): Promise<string> {
  return gitWithin(undefined, cwd, ...args);
}

async function gitWithin(
  timeoutMs: number | undefined,
  cwd: string,
  ...args: string[]
): Promise<string> {
  const result = await run(["git", ...args], { cwd, timeoutMs });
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
  const root = dirname(common.replace(/\n$/, ""));
  const top = await run(["git", "rev-parse", "--show-toplevel"], { cwd: root });
  if (top.code !== 0 || realpathSync(top.stdout.replace(/\n$/, "")) !== realpathSync(root))
    throw new NoMainCheckout(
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
  return (await registeredWorktrees(root)).filter((tree) => existsSync(tree.path));
}

async function registeredWorktrees(root: string): Promise<Worktree[]> {
  const entries = (await git(root, "worktree", "list", "--porcelain", "-z")).split("\0\0");
  return entries.flatMap((entry) => {
    const lines = entry.split("\0");
    const value = (key: string) =>
      lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1);
    const path = value("worktree");
    if (!path) return [];
    return [{ path, branch: value("branch")?.replace("refs/heads/", "") ?? null }];
  });
}

/** The commit that a worktree has checked out. */
export async function headOf(worktree: string): Promise<string> {
  return (await git(worktree, "rev-parse", "--verify", "HEAD")).trimEnd();
}

/** Whether a worktree has uncommitted changes or untracked files, whatever its settings hide. */
export async function hasChanges(worktree: string): Promise<boolean> {
  const args = ["--porcelain", "--untracked-files=normal", "--ignore-submodules=none"];
  return (await git(worktree, "status", ...args)) !== "";
}

/** Makes git ignore .worktrees/ without touching any file of the project. */
export async function ignoreWorktrees(root: string): Promise<void> {
  const ignored = await run(["git", "check-ignore", "-q", ".worktrees/"], { cwd: root });
  if (ignored.code === 0) return;
  if (ignored.code !== 1) throw new Error(`git check-ignore failed: ${ignored.stderr.trim()}`);
  const args = ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"];
  const file = (await git(root, ...args)).replace(/\n$/, "");
  mkdirSync(dirname(file), { recursive: true });
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}/.worktrees/\n`);
}

/** Checks out a branch in a new worktree, creating the branch if there is none. */
export async function addWorktree(root: string, path: string, branch: string): Promise<void> {
  const args = (await branches(root)).has(branch)
    ? [path, branch]
    : ["--no-track", "-b", branch, path, await freshBase(root)];
  // Git still lists a worktree whose folder was deleted by hand, and would refuse to replace it.
  for (const tree of await registeredWorktrees(root))
    if ((tree.path === path || tree.branch === branch) && !existsSync(tree.path))
      await removeWorktree(root, tree.path);
  await gitWithin(CHECKOUT_LIMIT_MS, root, "worktree", "add", "-q", ...args);
}

/** Fails if the worktree has uncommitted changes. */
export async function removeWorktree(root: string, path: string): Promise<void> {
  await gitWithin(CHECKOUT_LIMIT_MS, root, "worktree", "remove", path);
}

/** The commit that new branches start from: origin's default branch as it is now. */
async function freshBase(root: string): Promise<string> {
  const remotes = (await git(root, "remote")).split("\n");
  if (!remotes.includes("origin")) return localDefault(root);
  const head = await gitWithin(NETWORK_LIMIT_MS, root, "ls-remote", "--symref", "origin", "HEAD");
  const name = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(head)?.[1];
  if (!name) throw new Error("origin has no default branch. Push one first");
  const ref = `refs/remotes/origin/${name}`;
  await gitWithin(NETWORK_LIMIT_MS, root, "fetch", "-q", "origin", `+refs/heads/${name}:${ref}`);
  return ref;
}

/** Git does not record a default branch for a repo without a remote. */
async function localDefault(root: string): Promise<string> {
  const known = await branches(root);
  const name = ["main", "master"].find((candidate) => known.has(candidate));
  return name ? `refs/heads/${name}` : "HEAD";
}
