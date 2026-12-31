import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { overlapWarnings } from "./overlap.ts";
import { type Command, parseCommands } from "./shell.ts";
import { deriveState } from "./state.ts";

export interface PreToolUseInput {
  cwd?: unknown;
  permission_mode?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
}

export type Verdict = { decision: "ask" | "deny"; reason: string } | null;

export type Action = { dir: string } & (
  { kind: "start" | "launch" | "finish"; effort: string } | { kind: "merge" | "worktree" }
);

/** Modes in which Claude Code would not show the user a prompt. */
const UNATTENDED = ["bypassPermissions", "dontAsk"];
/** Well inside the hook's own limit, because a hook that runs out of time blocks nothing. */
const OVERLAP_LIMIT_MS = 15_000;

/** Whether a tool call needs the user's approval. Only calls in a Soyer project do. */
export async function judge(
  input: PreToolUseInput,
  project: { root: string } | null,
): Promise<Verdict> {
  const actions = recognise(input);
  if (!project || actions.length === 0) return null;
  const reasons = new Set<string>();
  for (const action of actions) reasons.add(await describe(action, project.root));
  const reason = [...reasons].join(" ");
  const mode = String(input.permission_mode);
  if (!UNATTENDED.includes(mode)) return { decision: "ask", reason };
  return {
    decision: "deny",
    reason: `This needs the user's approval, and ${mode} mode cannot ask for it. Do not work around this; tell the user. ${reason}`,
  };
}

async function describe(action: Action, root: string): Promise<string> {
  switch (action.kind) {
    case "merge":
      return "Merge this pull request?";
    case "worktree":
      return "Delete this worktree, including any files in it that git ignores?";
    case "launch":
      return `Launch a worker on the current leg of ${action.effort}?`;
    case "finish":
      return `Finish ${action.effort}? This deletes its worktree, including any files in it that git ignores, and closes its panes.`;
    case "start":
      return [`Start ${action.effort}?`, ...(await overlaps(root, action.effort))].join(" ");
  }
}

async function overlaps(root: string, effort: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const view = await Promise.race([
      // Without a check budget, no leg's check is run.
      deriveState(root, { checkBudgetMs: 0 }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), OVERLAP_LIMIT_MS);
      }),
    ]);
    return overlapWarnings(view, effort);
  } catch (error) {
    return [`Overlaps are unknown (${error instanceof Error ? error.message : error})`];
  } finally {
    clearTimeout(timer);
  }
}

/** What a tool call would do that needs approval, and the folder it would do it from. */
export function recognise(input: PreToolUseInput): Action[] {
  const dir = String(input.cwd ?? "/");
  const tool = (input.tool_input ?? {}) as Record<string, unknown>;
  if (input.tool_name === "ExitWorktree")
    return tool.action === "remove" ? [{ kind: "worktree", dir }] : [];
  return input.tool_name === "Bash" ? inScript(String(tool.command ?? ""), dir) : [];
}

const SHELLS = ["sh", "bash", "zsh", "dash", "ksh"];

/** `named` says whether a script around this one has already named Soyer's CLI. */
function inScript(script: string, from: string, named = false): Action[] {
  const actions: Action[] = [];
  let dir = from;
  for (const command of parseCommands(script)) {
    const { words } = command;
    if (words[0] === "cd" || words[0] === "pushd") {
      const to = words.slice(1).find((word) => !word.startsWith("-"));
      if (to && !to.includes("$")) dir = locate(to, dir);
    }
    named ||= words.some((word) => namesSoyer(word, dir));
    // Anywhere in the command, so that env, sudo, xargs and the like need no special care.
    for (const [index, word] of words.entries())
      actions.push(...inWords(basename(word), words.slice(index + 1), command, dir, named));
    for (const [index, word] of words.entries()) {
      const next = words[index + 1];
      if (next !== "start" && next !== "launch" && next !== "finish") continue;
      // What a variable holds is not worked out: if the script names Soyer's CLI, assume it is that.
      if (isSoyer(word, dir) || (named && /^\$[^/]*$/.test(word)))
        actions.push({ kind: next, effort: words[index + 2] ?? "an effort", dir });
    }
  }
  return actions;
}

function inWords(
  program: string,
  args: string[],
  { stdin }: Command,
  dir: string,
  named: boolean,
): Action[] {
  if (program === "eval") return inScript(args.join(" "), dir, named);
  if (SHELLS.includes(program)) {
    const option = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
    const script = args.slice(option + 1).find((arg) => !arg.startsWith("-"));
    if (option !== -1 && script !== undefined) return inScript(script, dir, named);
    return stdin === undefined ? [] : inScript(stdin, dir, named);
  }
  if (program === "gh") {
    const [group, action] = operands(args, ["-R", "--repo", "--hostname"]);
    const merges =
      (group === "pr" && action === "merge") ||
      (group === "api" && args.some((arg) => /pulls\/[^/\s]+\/merge(?![\w-])/.test(arg)));
    return merges ? [{ kind: "merge", dir }] : [];
  }
  if (program === "git") {
    const [command, action] = operands(args, ["-C", "-c", "--git-dir", "--work-tree"]);
    if (command !== "worktree" || action !== "remove") return [];
    const folder = args[args.indexOf("-C") + 1]!;
    return [{ kind: "worktree", dir: args.includes("-C") ? locate(folder, dir) : dir }];
  }
  if (program === "rm") {
    const recursive = args.some((arg) => /^-[a-z]*r/i.test(arg) || arg === "--recursive");
    return recursive && args.some((arg) => isInWorktrees(arg, dir))
      ? [{ kind: "worktree", dir }]
      : [];
  }
  return [];
}

/** The arguments that are neither options nor the values of these options. */
function operands(args: string[], withValue: string[]): string[] {
  return args.filter((arg, index) => !arg.startsWith("-") && !withValue.includes(args[index - 1]!));
}

const locate = (path: string, dir: string) =>
  resolve(dir, path.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir()));

/** Whether a path names .worktrees, or leads to it or to a worktree from the current folder. */
function isInWorktrees(path: string, dir: string): boolean {
  if (path.split("/").includes(".worktrees")) return true;
  if (path.startsWith("-") || path.includes("$")) return false;
  const target = locate(path, dir);
  return basename(target) === ".worktrees" || basename(dirname(target)) === ".worktrees";
}

/** Whether a word is or contains the path of Soyer's CLI, as in `CLI="bun /path/src/cli.ts"`. */
const namesSoyer = (word: string, dir: string) =>
  [word, ...word.split(/\s+/)].some((part) => isSoyer(part.replace(/^\w+=/, ""), dir));

/** Whether a path is a copy of Soyer's CLI. If the shell would have to work it out, assume so. */
function isSoyer(path: string, dir: string): boolean {
  if (!/(^|\/)src\/cli\.ts$/.test(path)) return false;
  const file = locate(path, dir);
  if (file.includes("$")) return true;
  try {
    const manifest = join(dirname(file), "..", ".claude-plugin", "plugin.json");
    return JSON.parse(readFileSync(manifest, "utf8")).name === "soyer";
  } catch {
    return false;
  }
}
