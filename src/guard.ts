import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { type Effort, load } from "./contract.ts";
import { hasChanges, headOf, worktrees } from "./git.ts";
import { findPr, type PrDetails, type PrLookup, viewPr } from "./github.ts";
import { nameSoyer, runningRivals } from "./orchestrator.ts";
import { renderPr } from "./render.ts";
import { readReport } from "./reports.ts";
import { isOn, isSetting } from "./settings.ts";
import { type Command, parseCommands } from "./shell.ts";
import { findWorktree } from "./state.ts";

export interface PreToolUseInput {
  cwd?: unknown;
  permission_mode?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
}

export type Verdict = { decision: "ask" | "deny"; reason: string } | null;

export type Action = { dir: string } & (
  | { kind: "finish"; effort: string }
  | { kind: "worktree" | "takeover" | "config" }
  | {
      kind: "merge";
      /** A number, URL or branch. Undefined for the folder's branch, null if it can't be told. */
      pr: string | null | undefined;
      repo?: string;
    }
);

/** Modes in which Claude Code would not show the user a prompt. */
const UNATTENDED = ["bypassPermissions", "dontAsk"];
/** Well inside the hook's own limit, because a hook that runs out of time blocks nothing. */
const TAKEOVER_LIMIT_MS = 10_000;

/** Enough for the main point of a cook's report. The prompt also has to show the command. */
const REPORT_LENGTH = 300;

/** Actions that reach beyond the project they are done in. */
const ANYWHERE: Action["kind"][] = ["takeover", "config"];

/**
 * Whether a tool call needs the user's approval. Only calls in a Soyer project do, apart from a
 * takeover, which can end the orchestrator of another project, and a change of the user's settings.
 */
export async function judge(
  input: PreToolUseInput,
  project: { root: string } | null,
): Promise<Verdict> {
  const actions = recognise(input).filter(({ kind }) => project || ANYWHERE.includes(kind));
  if (actions.length === 0) return null;
  // All at once, because a hook that runs out of time blocks nothing.
  const root = project?.root ?? "";
  const alone = isOnlyFinish(input);
  const described = await Promise.all(actions.map((action) => describe(action, root, alone)));
  const reasons = new Set(described.filter((text) => text !== null));
  if (reasons.size === 0) return null;
  const reason = [...reasons].join("\n");
  const mode = String(input.permission_mode);
  if (!UNATTENDED.includes(mode)) return { decision: "ask", reason };
  return {
    decision: "deny",
    reason: `This needs the user's approval, and ${mode} mode cannot ask for it. Do not work around this; tell the user. ${reason}`,
  };
}

/** What to ask the user about an action, or null if their settings allow it. */
async function describe(action: Action, root: string, alone: boolean): Promise<string | null> {
  switch (action.kind) {
    case "merge":
      return describeMerge(action, root);
    case "worktree":
      return "Delete this worktree, including any files in it that git ignores?";
    case "takeover":
      return describeTakeover(action.dir);
    case "finish":
      return describeFinish(action.effort, root, alone);
    case "config":
      return "Change Soyer's settings? They decide what Soyer does without asking you, in all your projects. You can also type /soyer:config yourself.";
  }
}

/** Says whose session would end. If that can't be told, or takes too long, it still asks. */
async function describeTakeover(dir: string): Promise<string> {
  const unknown = Bun.sleep(TAKEOVER_LIMIT_MS).then(() => null);
  const running = await Promise.race([runningRivals(dir).catch(() => null), unknown]);
  if (!running)
    return "Make this session Soyer? This ends any other Claude session that is Soyer for this project or tmux session.";
  if (running.length === 0) return "Make this session Soyer? No other Soyer is running.";
  return `Make this session Soyer? This ends ${running.map(nameSoyer).join(", and ")}, even if it is busy. claude --resume brings its conversation back.`;
}

/** What an effort was for and what its cooks said, for a user who has been busy with others. */
async function story(root: string, isIt: (effort: Effort) => boolean): Promise<string[]> {
  const contract = await load(join(root, ".soyer", "contract.json")).catch(() => null);
  const effort = contract?.efforts.find(isIt);
  if (!effort) return [];
  const reports = effort.legs.flatMap((leg, index) => {
    const text = firstParagraph(readReport(root, effort.id, leg.id) ?? "");
    return text ? [`Leg ${index + 1} (${leg.id}) last said: ${text}`] : [];
  });
  return [`Goal: ${effort.goal}`, ...reports];
}

async function describeFinish(id: string, root: string, alone: boolean): Promise<string | null> {
  const contract = await load(join(root, ".soyer", "contract.json")).catch(() => null);
  const effort = contract?.efforts.find((candidate) => candidate.id === id);
  const lookup = effort && (await findPr(root, effort.branch));
  const isAuto = isOn("auto-close-finished");
  const obstacle =
    effort && lookup ? await unmerged(root, effort, lookup) : "it is not in the plan";
  if (isAuto && alone && !obstacle) return null;
  const why = obstacle ?? "finish was not the only command in the call";
  return [
    `Finish ${id}? This deletes its worktree, including any files in it that git ignores, and closes its panes.`,
    ...(await story(root, (candidate) => candidate.id === id)),
    ...(lookup ? [`On GitHub: ${renderPr(lookup.pr)}`] : []),
    ...(isAuto ? [`auto-close-finished is on, but ${why}.`] : []),
    ...(!isAuto && !obstacle
      ? ["To stop being asked about merged efforts, type /soyer:config auto-close-finished on"]
      : []),
  ].join("\n");
}

/** Why an effort's worktree may hold something that was not merged, or null if it does not. */
async function unmerged(root: string, effort: Effort, { pr }: PrLookup): Promise<string | null> {
  if (pr === "unknown") return "GitHub could not say whether its PR is merged";
  if (pr === "none" || pr.state !== "MERGED") return "its PR is not merged";
  try {
    const worktree = findWorktree(root, effort, await worktrees(root));
    if (!worktree) return "it has no worktree to compare with its PR";
    if (worktree.branch !== effort.branch) return "its worktree is not on its branch";
    if (await hasChanges(worktree.path)) return "its worktree has uncommitted changes";
    // Not the merge commit, which is another one after a squash or a rebase.
    return (await headOf(worktree.path)) === pr.headRefOid
      ? null
      : "its worktree is not at the commit that was merged";
  } catch {
    return "git could not compare its worktree with its PR";
  }
}

/**
 * Whether a tool call only finishes one effort, in the session's own folder. Anything else in the
 * call, even a cd, could make that another project than the one that is checked here.
 */
function isOnlyFinish({ tool_input, cwd }: PreToolUseInput): boolean {
  const { command } = (tool_input ?? {}) as Record<string, unknown>;
  const [only, ...others] = parseCommands(String(command ?? ""));
  if (!only || others.length > 0) return false;
  const [bun, ...words] = only.words;
  const [cli = "", action, effort = "", ...rest] = words.filter(
    (word) => !/^--(config|tsconfig-override)=/.test(word),
  );
  return (
    bun === "bun" &&
    !cli.includes("$") &&
    isSoyer(cli, String(cwd ?? "/")) &&
    action === "finish" &&
    /^[\w.-]+$/.test(effort) &&
    rest.length === 0
  );
}

async function describeMerge(
  { pr: ref, repo, dir }: Action & { kind: "merge" },
  root: string,
): Promise<string> {
  const pr = ref === null ? null : await viewPr(dir, ref, repo);
  if (!pr) return "Merge a pull request? Soyer cannot tell which one, so check the command.";
  const size = `${pr.changedFiles} files, +${pr.additions} -${pr.deletions}`;
  return [
    `Merge PR #${pr.number} into ${pr.baseRefName}: ${pr.title.replaceAll(/\s+/g, " ")}?`,
    [
      ...(pr.state === "OPEN" ? [] : [`It is already ${pr.state.toLowerCase()}.`]),
      ...(pr.isDraft ? ["It is a draft."] : []),
      `Checks: ${countChecks(pr.statusCheckRollup)}. Size: ${size}.`,
    ].join(" "),
    // A fork can have a branch of the same name.
    ...(pr.isCrossRepository
      ? []
      : await story(root, (effort) => effort.branch === pr.headRefName)),
    pr.url,
  ].join("\n");
}

function countChecks(checks: PrDetails["statusCheckRollup"]): string {
  const counts = { failed: 0, running: 0, passed: 0 };
  for (const { status, conclusion, state } of checks) {
    const pending = state ? ["PENDING", "EXPECTED"].includes(state) : status !== "COMPLETED";
    const passes = ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(state || conclusion || "");
    counts[pending ? "running" : passes ? "passed" : "failed"]++;
  }
  const parts = Object.entries(counts).filter(([, count]) => count > 0);
  return parts.map(([name, count]) => `${count} ${name}`).join(", ") || "none";
}

function firstParagraph(text: string): string {
  const line = text
    .trim()
    .split(/\n\s*\n/)[0]!
    .replaceAll(/\s+/g, " ");
  return line.length > REPORT_LENGTH ? `${line.slice(0, REPORT_LENGTH)}…` : line;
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

/** What a script has shown so far. The scripts inside it share this. */
interface Known {
  /** Whether it has named Soyer's CLI. */
  named: boolean;
  /** What its variables hold, or null in a command whose variables are already filled in. */
  values: Map<string, string> | null;
}

/** A script can double a variable over and over. Longer values are not followed. */
const VALUE_LIMIT = 10_000;

function inScript(
  script: string,
  from: string,
  known: Known = { named: false, values: new Map() },
): Action[] {
  const actions: Action[] = [];
  let dir = from;
  for (const command of parseCommands(script)) {
    const { words } = command;
    if (words[0] === "cd" || words[0] === "pushd") {
      const to = words.slice(1).find((word) => !word.startsWith("-"));
      if (to && !to.includes("$")) dir = locate(to, dir);
    }
    known.named ||= words.some((word) => namesSoyer(word, dir));
    // Anywhere in the command, so that env, sudo, xargs and the like need no special care.
    for (const [index, word] of words.entries())
      actions.push(...inWords(basename(word), words.slice(index + 1), command, dir, known));
    const filled = fillIn(words, known, dir);
    actions.push(...(filled.length > 0 ? filled : soyerActions(words, known, dir)));
    for (const word of words) remember(word, known);
  }
  return actions;
}

function soyerActions(words: string[], { named }: Known, dir: string): Action[] {
  return words.flatMap((word, index): Action[] => {
    const next = words[index + 1];
    if (next !== "orchestrator" && next !== "finish" && next !== "config") return [];
    // A variable may hold something unknown. If the script names Soyer's CLI, assume it is that.
    if (!isSoyer(word, dir) && !(named && /^\$[^/]*$/.test(word))) return [];
    if (next === "orchestrator") return [{ kind: "takeover", dir }];
    if (next === "config") {
      const [setting = "", value] = words.slice(index + 2);
      // Looking at the settings, or turning one off, takes nothing out of the user's hands.
      const changes = (isSetting(setting) || setting.includes("$")) && value !== "off";
      return changes ? [{ kind: "config", dir }] : [];
    }
    return [{ kind: next, effort: words[index + 2] ?? "an effort", dir }];
  });
}

/**
 * Soyer's actions in a command once its variables are filled in, as in `CMD="soyer finish"; $CMD x`.
 * Only Soyer's, because the text of a commit or PR in a variable may well mention a merge.
 */
function fillIn(words: string[], { named, values }: Known, dir: string): Action[] {
  if (!named || !values) return [];
  // An assignment by itself runs nothing.
  const before = words.filter((word) => !/^\w+\+?=/.test(word)).join(" ");
  const after = expand(before, values);
  if (after === before) return [];
  return inScript(after, dir, { named, values: null }).filter(
    ({ kind }) => kind !== "merge" && kind !== "worktree",
  );
}

function remember(word: string, { values }: Known): void {
  const [, name, append, text] = /^(\w+)(\+?)=(.*)$/s.exec(word) ?? [];
  if (!values || name === undefined) return;
  const value = (append ? (values.get(name) ?? "") : "") + expand(text!, values);
  if (value.length > VALUE_LIMIT) values.delete(name);
  else values.set(name, value);
}

const expand = (text: string, values: Map<string, string>) =>
  text.replace(
    /\$(?:(\w+)|\{(\w+)\})/g,
    (reference, plain, braced) => values.get(plain ?? braced) ?? reference,
  );

function inWords(
  program: string,
  args: string[],
  { stdin, words }: Command,
  dir: string,
  known: Known,
): Action[] {
  if (program === "eval") return inScript(args.join(" "), dir, known);
  if (SHELLS.includes(program)) {
    const option = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
    const script = args.slice(option + 1).find((arg) => !arg.startsWith("-"));
    if (option !== -1 && script !== undefined) return inScript(script, dir, known);
    return stdin === undefined ? [] : inScript(stdin, dir, known);
  }
  if (program === "gh") {
    return merges(args, words, known).map((found) => ({ ...found, kind: "merge", dir }));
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

/** The flags of gh pr merge, and of gh itself, that take a value. */
const GH_VALUES = [
  ...["-R", "--repo", "--hostname", "-b", "--body", "-F", "--body-file", "-t", "--subject"],
  ...["-A", "--author-email", "--match-head-commit"],
];

/** The merge that gh would do with these arguments, if any. */
function merges(
  args: string[],
  words: string[],
  { values }: Known,
): { pr: string | null | undefined; repo?: string }[] {
  const [group, action, ref] = operands(args, GH_VALUES);
  const fill = (text: string) => (values ? expand(text, values) : text);
  // Better to say that it is not known than to describe another PR.
  const isClear = (text: string) => !/[$`{}]/.test(text);
  if (group === "api") {
    const path = args.find((arg) => /pulls\/[^/\s]+\/merge(?![\w-])/.test(arg));
    if (path === undefined) return [];
    const [, repo, pr] = /repos\/([^/]+\/[^/]+)\/pulls\/([^/]+)\/merge/.exec(fill(path)) ?? [];
    return repo && pr && isClear(repo + pr) ? [{ pr, repo }] : [{ pr: null }];
  }
  if (group !== "pr" || action !== "merge") return [];
  const flag = args.findIndex((arg) => /^(-R|--repo)(=|$)/.test(arg));
  const given = flag === -1 ? "" : (args[flag]!.split("=")[1] ?? args[flag + 1] ?? "$");
  const repo = fill(given);
  const pr = ref === undefined ? undefined : fill(ref);
  const elsewhere = values?.has("GH_REPO") || words.some((word) => word.startsWith("GH_REPO="));
  if ((elsewhere && !repo) || !isClear(repo + (pr ?? ""))) return [{ pr: null }];
  return [{ pr, ...(repo && { repo }) }];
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
  [word, ...word.split(/[\s'"]+/)].some((part) => isSoyer(part.replace(/^\w+=/, ""), dir));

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
