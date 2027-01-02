import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { run } from "./run.ts";

export interface Worktree {
  path: string;
  /** null while detached, as during a rebase. */
  branch: string | null;
}

const NETWORK_LIMIT_MS = 60_000;
const FETCH_ATTEMPTS = 5;
/** Stopping git halfway through a large checkout would leave a partial worktree. */
const CHECKOUT_LIMIT_MS = 600_000;
/** Shows untracked files even if the project's settings hide them. */
const SHOW_UNTRACKED = ["-c", "status.showUntrackedFiles=normal"];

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
  const command = args[0] === "-c" ? args[2] : args[0];
  throw new Error(`git ${command} failed in ${cwd}: ${reason}`);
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

/** Whether git cannot have both branches: the same but for case, or one inside the other. */
export function clashes(one: string, other: string): boolean {
  const [a, b] = [one.toLowerCase(), other.toLowerCase()];
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** The branch, here or on origin, that keeps a new one from having this name. */
export async function takenBy(root: string, branch: string): Promise<string | null> {
  const local = [...(await branches(root))].find((known) => clashes(known, branch));
  if (local) return local;
  if (!(await hasOrigin(root))) return null;
  // All of them, because git would match the name with the end of a longer one.
  const heads = await gitWithin(NETWORK_LIMIT_MS, root, "ls-remote", "--heads", "origin");
  const remote = heads.split("\n").map((line) => line.replace(/^.*\trefs\/heads\//, ""));
  const taken = remote.find((known) => known && clashes(known, branch));
  return taken ? `origin/${taken}` : null;
}

export async function isBranchName(root: string, name: string): Promise<boolean> {
  const { code, stdout } = await run(["git", "check-ref-format", "--branch", name], { cwd: root });
  // It expands names such as @{-1}.
  return code === 0 && stdout.trimEnd() === name;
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

/**
 * Checks out a branch in a new worktree. If there is no such branch, it is created from `base`, or
 * from origin's default branch.
 */
export async function addWorktree(
  root: string,
  path: string,
  branch: string,
  base?: string,
): Promise<void> {
  const args = (await branches(root)).has(branch)
    ? [path, branch]
    : ["--no-track", "-b", branch, path, base ?? (await freshBase(root))];
  // Git still lists a worktree whose folder was deleted by hand, and would refuse to replace it.
  for (const tree of await registeredWorktrees(root))
    if ((tree.path === path || tree.branch === branch) && !existsSync(tree.path))
      await removeWorktree(root, tree.path);
  await gitWithin(CHECKOUT_LIMIT_MS, root, "worktree", "add", "-q", ...args);
}

/** The uncommitted changes and untracked files that keep a worktree from being removed. */
export async function uncommitted(worktree: string): Promise<string[]> {
  const args = ["status", "--porcelain", "--ignore-submodules=none"];
  const found = await gitWithin(CHECKOUT_LIMIT_MS, worktree, ...SHOW_UNTRACKED, ...args);
  return found.split("\n").filter(Boolean);
}

/** Fails if the worktree has uncommitted changes or untracked files, whatever its settings hide. */
export async function removeWorktree(root: string, path: string): Promise<void> {
  try {
    await gitWithin(CHECKOUT_LIMIT_MS, root, ...SHOW_UNTRACKED, "worktree", "remove", path);
  } catch (error) {
    // Git's hint to force it would invite Claude to delete what this refuses to.
    const text = error instanceof Error ? error.message : String(error);
    throw new Error(text.replace(/,?[^,\n]*(?: -f\b|--force).*/g, "").trimEnd(), {
      cause: error,
    });
  }
}

/**
 * How many commits a branch has that are neither in its merged PR, which ended with the commit
 * `merged`, nor on origin's default branch. Null if that cannot be told.
 */
export async function countUnmerged(
  root: string,
  branch: string,
  merged: string,
): Promise<number | null> {
  // A pattern, because git fails on a name that does not exist.
  const known = [merged, "--glob=refs/remotes/origin/HEAD*"];
  const args = ["rev-list", "--count", `refs/heads/${branch}`, "--not", ...known];
  const { code, stdout } = await run(["git", ...args], { cwd: root });
  return code === 0 ? Number(stdout) : null;
}

/** The commit that new branches start from: origin's default branch as it is now. */
export async function freshBase(root: string): Promise<string> {
  if (!(await hasOrigin(root))) return localDefault(root);
  const head = await gitWithin(NETWORK_LIMIT_MS, root, "ls-remote", "--symref", "origin", "HEAD");
  const name = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(head)?.[1];
  if (!name) throw new Error("origin has no default branch. Push one first");
  const ref = `refs/remotes/origin/${name}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const refspec = `+refs/heads/${name}:${ref}`;
      await gitWithin(NETWORK_LIMIT_MS, root, "fetch", "-q", "origin", refspec);
      return ref;
    } catch (error) {
      // Another fetch is moving the same ref at this moment.
      if (attempt === FETCH_ATTEMPTS || !String(error).includes("cannot lock ref")) throw error;
      await Bun.sleep(50 + Math.random() * 250);
    }
  }
}

/**
 * Whether a folder has changes or commits that a new branch would not start with. It does not ask
 * origin, and the answer is yes if it is unknown.
 */
export async function hasOwnWork(cwd: string): Promise<boolean> {
  try {
    if (await git(cwd, "status", "--porcelain")) return true;
    const base = (await hasOrigin(cwd)) ? "refs/remotes/origin/HEAD" : await localDefault(cwd);
    const known = await run(["git", "merge-base", "--is-ancestor", "HEAD", base], { cwd });
    return known.code !== 0;
  } catch {
    return true;
  }
}

/** Whether a host is called github, as GitHub's own and many of GitHub Enterprise are. */
export const isGitHub = (host: string): boolean => /(^|[.-])github([.:-]|$)/.test(host);

/**
 * The host that has the project's PRs: GitHub if any remote is there, or else the host of origin,
 * or of the first remote. Null if that has none, as for a folder.
 */
export async function prHost(root: string): Promise<string | null> {
  const remotes = [...(await git(root, "remote", "-v")).matchAll(/^(.+)\t(.+) \(fetch\)/gm)];
  const hosts = remotes.map(([, , url]) => hostOf(url!));
  const origin = remotes.findIndex(([, name]) => name === "origin");
  return hosts.find((host) => host && isGitHub(host)) ?? hosts[Math.max(origin, 0)] ?? null;
}

function hostOf(url: string): string | null {
  // The port of ssh is not that of the web address. The other form is user@host:path.
  const host =
    /^https?:\/\/(?:[^@/]*@)?([^/]+)/.exec(url)?.[1] ??
    /^(?:ssh|git):\/\/(?:[^@/]*@)?([^:/]+)/.exec(url)?.[1] ??
    /^(?:[^@/:]+@)?([^/:]+):(?!\/\/)/.exec(url)?.[1];
  return host && /^[\w.-]+(:\d+)?$/.test(host) ? host.toLowerCase() : null;
}

const hasOrigin = async (root: string) =>
  (await git(root, "remote")).split("\n").includes("origin");

/** Git does not record a default branch for a repo without a remote. */
async function localDefault(root: string): Promise<string> {
  const known = await branches(root);
  const name = ["main", "master"].find((candidate) => known.has(candidate));
  return name ? `refs/heads/${name}` : "HEAD";
}
