import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { clashes, mainCheckout, trackedDotPaths } from "./git.ts";
import { effortId } from "./names.ts";

export const MODELS = ["opus", "sonnet", "haiku", "fable"] as const;
/** What claude's --effort accepts. That word already means something else here. */
export const REASONING = ["low", "medium", "high", "xhigh", "max"] as const;

export interface Leg {
  id: string;
  title: string;
  prompt: string;
  /** Shell command run in the worktree; exit 0 means done. */
  check: string;
  /** What its cook starts with. Without them, it gets the user's own settings. */
  model?: (typeof MODELS)[number];
  reasoning?: (typeof REASONING)[number];
}

export interface Effort {
  /** The branch with slashes turned into dashes; also the window name. */
  id: string;
  branch: string;
  goal: string;
  /** Planned paths; a trailing slash means a whole directory. */
  files: string[];
  /** The tmux session that its window opens in. Without it, that is Soyer's. */
  session?: string;
  legs: Leg[];
}

export interface Decision {
  at: string;
  decision: string;
  why: string;
  effort?: string;
}

/** What Soyer would otherwise only know from its conversation. */
export interface Note {
  /** When it was saved, as an ISO date and time. */
  at: string;
  text: string;
}

export interface Contract {
  version: 1;
  project: string;
  goal: string;
  efforts: Effort[];
  decisions: Decision[];
  note?: Note;
}

/** Where the project's contract belongs, whether or not it exists. Null outside a git repo. */
export async function locate(cwd: string): Promise<{ root: string; path: string } | null> {
  const root = await mainCheckout(cwd);
  return root === null ? null : { root, path: join(root, ".soyer", "contract.json") };
}

/**
 * Checks are shell commands that a hook runs, so a contract that arrived with a clone could run
 * code. File systems may treat other spellings as the same folder, hence the folding.
 */
export async function refuseTracked(root: string): Promise<void> {
  const tracked = (await trackedDotPaths(root)).find(
    (path) => path.split("/")[0]!.normalize("NFKC").toLowerCase() === ".soyer",
  );
  if (tracked)
    throw new Error(
      `git tracks ${tracked}, so this contract may have come from someone else and its checks ` +
        `could run their code. Untrack .soyer/ first`,
    );
}

export async function load(path: string): Promise<Contract> {
  await refuseTracked(dirname(dirname(path)));
  if (!existsSync(path))
    throw new Error(`there is no contract at ${path}; run /soyer:soyer to create one`);
  try {
    return validate(parseJson(readFileSync(path, "utf8")));
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : error}`, { cause: error });
  }
}

export function save(path: string, contract: Contract): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(contract, null, 2)}\n`);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Applies a change to the saved contract. */
export const update = (path: string, change: unknown, waitMs?: number): Promise<Contract> =>
  locked(path, (contract) => apply(contract, change), waitMs);

/** An effort that was saved meanwhile keeps a new one from using its branch. */
export class TakenError extends Error {
  constructor(
    branch: string,
    readonly effort: string,
  ) {
    super(`${branch} is taken by the effort ${effort}`);
  }
}

/** Adds an effort to the saved contract, and never replaces one. */
export const addEffort = (path: string, effort: Effort): Promise<Contract> =>
  locked(path, (contract) => {
    const taken = effortTaking(contract, effort.branch);
    if (taken) throw new TakenError(effort.branch, taken.id);
    return apply(contract, { efforts: [effort] });
  });

/** Replaces a leg's check in the saved contract, unless it is no longer the one that is expected. */
export const replaceCheck = (
  path: string,
  { effort, leg, from, to }: { effort: string; leg: string; from: string; to: string },
): Promise<Contract> =>
  locked(path, (contract) => {
    const saved = contract.efforts.find(({ id }) => id === effort);
    if (!saved) return contract;
    const legs = saved.legs.map((item) =>
      item.id === leg && item.check === from ? { ...item, check: to } : item,
    );
    return apply(contract, { efforts: [{ ...saved, legs }] });
  });

/** The effort that keeps a new one from using this branch. */
export const effortTaking = ({ efforts }: Contract, branch: string): Effort | undefined =>
  efforts.find(
    (effort) =>
      effort.id.toLowerCase() === effortId(branch).toLowerCase() || clashes(effort.branch, branch),
  );

/** Changes the saved contract, one process at a time. */
async function locked(
  path: string,
  change: (contract: Contract) => Contract,
  waitMs = 5000,
): Promise<Contract> {
  // Refuses a missing or tracked contract before a lock is written beside it.
  await load(path);
  const lock = `${path}.lock`;
  await takeLock(lock, waitMs);
  try {
    const changed = change(await load(path));
    save(path, changed);
    return changed;
  } finally {
    rmSync(lock, { force: true });
  }
}

async function takeLock(lock: string, waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (Date.now() >= deadline)
      throw new Error(
        `another command is changing the contract. If none is running, delete ${lock} and try again`,
      );
    await Bun.sleep(25);
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`not valid JSON (${error instanceof Error ? error.message : error})`, {
      cause: error,
    });
  }
}

/**
 * Adds or replaces efforts by id, appends decisions dated today, and may set the goal. A note
 * replaces the earlier one, and an empty one removes it.
 */
export function apply(contract: Contract, change: unknown): Contract {
  const fields = object(change, "the change", ["goal", "efforts", "decisions", "note"]);
  const efforts = [...contract.efforts];
  if (fields.efforts !== undefined) {
    for (const [index, effort] of effortList(fields.efforts).entries()) {
      const at = efforts.findIndex((existing) => existing.id === effort.id);
      const taken = efforts[at];
      if (taken && taken.branch !== effort.branch)
        throw new Error(
          `efforts[${index}].id "${effort.id}" is already used by branch ${taken.branch}`,
        );
      if (taken) efforts[at] = effort;
      else efforts.push(effort);
    }
  }
  const added =
    fields.decisions === undefined
      ? []
      : list(fields.decisions, "decisions").map((value, index) => {
          const path = `decisions[${index}]`;
          const decision = object(value, path, ["decision", "why", "effort"]);
          return { at: today(), ...decision };
        });
  if (fields.note !== undefined && typeof fields.note !== "string")
    throw new Error("note must be a string");
  const note =
    fields.note === undefined
      ? contract.note
      : fields.note.trim()
        ? { at: new Date().toISOString(), text: fields.note }
        : undefined;
  return validate({
    ...contract,
    goal: fields.goal ?? contract.goal,
    efforts,
    decisions: [...contract.decisions, ...added],
    note,
  });
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function validate(value: unknown): Contract {
  const fields = object(value, "contract", [
    "version",
    "project",
    "goal",
    "efforts",
    "decisions",
    "note",
  ]);
  if (fields.version !== 1) throw new Error("version must be 1");
  if (typeof fields.goal !== "string") throw new Error("goal must be a string");
  return {
    version: 1,
    project: text(fields.project, "project"),
    goal: fields.goal,
    efforts: effortList(fields.efforts),
    decisions: list(fields.decisions, "decisions").map(decisionAt),
    ...(fields.note === undefined ? {} : { note: savedNote(fields.note) }),
  };
}

function effortList(value: unknown): Effort[] {
  const efforts = list(value, "efforts").map(effortAt);
  // Ids become folder names, which many file systems compare without case.
  refuseRepeats(
    efforts.map((effort) => effort.id.toLowerCase()),
    "efforts",
  );
  return efforts;
}

function effortAt(value: unknown, index: number): Effort {
  const path = `efforts[${index}]`;
  const fields = object(value, path, ["id", "branch", "goal", "files", "session", "legs"]);
  const branch = text(fields.branch, `${path}.branch`);
  if (!isBranchName(branch)) throw new Error(`${path}.branch is not a valid branch name`);
  const id = effortId(branch);
  if (fields.id !== id) throw new Error(`${path}.id must be "${id}" to match its branch`);
  const legs = list(fields.legs, `${path}.legs`).map((leg, at) =>
    legAt(leg, `${path}.legs[${at}]`),
  );
  if (legs.length === 0) throw new Error(`${path}.legs must have at least one leg`);
  refuseRepeats(
    legs.map((leg) => leg.id),
    `${path}.legs`,
  );
  return {
    id,
    branch,
    goal: text(fields.goal, `${path}.goal`),
    files: list(fields.files, `${path}.files`).map((file, at) => {
      const planned = text(file, `${path}.files[${at}]`);
      if (planned.startsWith("/") || planned.split("/").includes(".."))
        throw new Error(`${path}.files[${at}] must be a path inside the project`);
      return planned;
    }),
    ...(fields.session !== undefined && {
      session: sessionAt(fields.session, `${path}.session`),
    }),
    legs,
  };
}

/** Other characters that tmux could misread are dealt with where the name is used. */
function sessionAt(value: unknown, path: string): string {
  const session = text(value, path);
  if (/\p{Cc}/u.test(session)) throw new Error(`${path} must not have control characters`);
  return session;
}

function legAt(value: unknown, path: string): Leg {
  const fields = object(value, path, ["id", "title", "prompt", "check", "model", "reasoning"]);
  const id = text(fields.id, `${path}.id`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id))
    throw new Error(`${path}.id must be kebab-case, such as "write-tests"`);
  return {
    id,
    title: text(fields.title, `${path}.title`),
    prompt: text(fields.prompt, `${path}.prompt`),
    check: text(fields.check, `${path}.check`),
    ...(fields.model !== undefined && { model: oneOf(MODELS, fields.model, `${path}.model`) }),
    ...(fields.reasoning !== undefined && {
      reasoning: oneOf(REASONING, fields.reasoning, `${path}.reasoning`),
    }),
  };
}

function decisionAt(value: unknown, index: number): Decision {
  const path = `decisions[${index}]`;
  const fields = object(value, path, ["at", "decision", "why", "effort"]);
  const at = text(fields.at, `${path}.at`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) throw new Error(`${path}.at must be a date (YYYY-MM-DD)`);
  return {
    at,
    decision: text(fields.decision, `${path}.decision`),
    why: text(fields.why, `${path}.why`),
    ...(fields.effort === undefined ? {} : { effort: text(fields.effort, `${path}.effort`) }),
  };
}

function savedNote(value: unknown): Note {
  const fields = object(value, "note", ["at", "text"]);
  const at = text(fields.at, "note.at");
  if (Number.isNaN(Date.parse(at))) throw new Error("note.at must be a date and time");
  return { at, text: text(fields.text, "note.text") };
}

/** The rules of `git check-ref-format --branch`. */
function isBranchName(name: string): boolean {
  return (
    !name.startsWith("-") &&
    !name.endsWith(".") &&
    !/[\p{Cc} ~^:?*[\\]|\.\.|@\{/u.test(name) &&
    name.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"))
  );
}

function refuseRepeats(ids: string[], path: string): void {
  const repeat = ids.findIndex((id, index) => ids.indexOf(id) !== index);
  if (repeat !== -1) throw new Error(`${path}[${repeat}].id repeats "${ids[repeat]}"`);
}

function object(value: unknown, path: string, known: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${path} must be an object`);
  const extra = Object.keys(value).find((key) => !known.includes(key));
  if (extra) throw new Error(`${path}: ${extra} is not a known field`);
  return value as Record<string, unknown>;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be a list`);
  return value;
}

function oneOf<T extends string>(known: readonly T[], value: unknown, path: string): T {
  const found = known.find((candidate) => candidate === value);
  if (found === undefined) throw new Error(`${path} must be one of ${known.join(", ")}`);
  return found;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`${path} must be a non-empty string`);
  return value;
}
