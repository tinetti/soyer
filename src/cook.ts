import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCheck } from "./checks.ts";
import {
  addEffort,
  apply,
  type Contract,
  type Effort,
  effortTaking,
  load,
  MODELS,
  REASONING,
  replaceCheck,
  TakenError,
} from "./contract.ts";
import { type WorkerEvent, writeEvent } from "./events.ts";
import { freshBase, isBranchName, takenBy, worktrees } from "./git.ts";
import { findPr, prCheck, type PrLookup } from "./github.ts";
import { gitlabHost } from "./gitlab.ts";
import { handoffFile, launchLeg, prepareWorktree, worktreePath } from "./launch.ts";
import { effortId } from "./names.ts";
import { COMMAND, renderWait } from "./render.ts";
import { quote } from "./shell.ts";
import { deriveState, type EffortView, findWorktree, type ProjectView } from "./state.ts";
import { startsCook } from "./syntax.ts";
import {
  BRIEF_LINE,
  claimTask,
  findSoyer,
  isWritten,
  makeFolder,
  PROMPT_LINE,
  readTask,
  releaseTask,
  type Task,
} from "./task.ts";
import { listClients, listPanes, tmux } from "./tmux.ts";
import { isWaiting } from "./wait.ts";

/** How long Claude's check may take to show that it does not pass yet. */
const TRIAL_LIMIT_MS = 20_000;

const LEG = "work";

/** What Claude worked out for a task. */
interface Choice extends Pick<Task, "model" | "reasoning"> {
  branch?: string;
  goal: string;
  files: string[];
  check?: string;
  /** Only if Claude had to write or find it. */
  prompt?: string;
  brief?: string;
}

/** Reads lines of a key, a colon and a value, and then the prompt and the brief, if any. */
export function parseChoice(
  text: string,
  { form, handoff }: Pick<Task, "form" | "handoff">,
): Choice {
  const { head, ...sections } = readSections(text, { prompt: isWritten(form), brief: handoff });
  const keys = ["branch", "goal", "file", "check"];
  if (form === "suggested") keys.push("model", "reasoning");
  const found: Record<string, string> = {};
  const files: string[] = [];
  for (const line of head) {
    if (!line.trim()) continue;
    const [, key = "", rest = ""] = /^\s*(\w+)\s*:(.*)$/.exec(line) ?? [];
    const value = rest.trim();
    if (!keys.includes(key)) {
      const allowed = keys.map((name) => `${name}:`);
      throw new Error(
        `"${line.trim()}" does not begin with ${allowed.slice(0, -1).join(", ")} or ${allowed.at(-1)}`,
      );
    }
    if (!value) throw new Error(`${key}: needs a value; leave the line out if there is none`);
    if (key === "file") files.push(value);
    else if (found[key] !== undefined) throw new Error(`${key}: is there twice; give one`);
    else found[key] = value;
  }
  const { branch, goal, check } = found;
  if (goal === undefined) throw new Error("there is no goal: line; add one");
  const model = oneOf(MODELS, "model", found.model);
  const reasoning = oneOf(REASONING, "reasoning", found.reasoning);
  return {
    ...{ goal, files, ...sections },
    ...(branch !== undefined && { branch }),
    ...(check !== undefined && { check }),
    ...(model && { model }),
    ...(reasoning && { reasoning }),
  };
}

function oneOf<T extends string>(known: readonly T[], key: string, value?: string): T | undefined {
  const found = known.find((name) => name === value);
  if (value !== undefined && !found)
    throw new Error(`${key}: must be one of ${known.join(", ")}; leave the line out otherwise`);
  return found;
}

/**
 * Splits what Claude sent at its separator lines. The first of each counts, and the prompt comes
 * before the brief, so that either may hold such a line itself.
 */
function readSections(text: string, wanted: { prompt: boolean; brief: boolean }) {
  const lines = text.split("\n");
  const find = (separator: string, from = 0) => {
    const at = lines.findIndex((line, index) => index >= from && line.trimEnd() === separator);
    return at === -1 ? lines.length : at;
  };
  const first = Math.min(find(PROMPT_LINE), find(BRIEF_LINE));
  const hasPrompt = lines[first]?.trimEnd() === PROMPT_LINE;
  const second = hasPrompt ? find(BRIEF_LINE, first) : first;
  const section = (name: "prompt" | "brief", separator: string, there: boolean, body: string[]) => {
    if (there && !wanted[name])
      throw new Error(
        name === "prompt"
          ? `the cook's prompt is settled already; leave out ${separator} and what follows it`
          : `the user did not ask for a brief; leave out ${separator} and what follows it`,
      );
    if (!wanted[name]) return {};
    if (!there)
      throw new Error(
        `there is no ${name}; add the line ${separator} and the ${name} after it` +
          (name === "prompt" && wanted.brief ? `, before ${BRIEF_LINE}` : ""),
      );
    const value = body.join("\n").trim();
    if (!value) throw new Error(`there is nothing after ${separator}; add the ${name}`);
    return { [name]: value };
  };
  return {
    head: lines.slice(0, first),
    ...section("prompt", PROMPT_LINE, hasPrompt, lines.slice(first + 1, second)),
    ...section("brief", BRIEF_LINE, second < lines.length, lines.slice(second + 1)),
  } as { head: string[]; prompt?: string; brief?: string };
}

/** Saves an effort for a task of /soyer:cook, and launches its cook. */
export async function cook(root: string, taskId: string, text: string): Promise<string> {
  const path = join(root, ".soyer", "contract.json");
  const contract = await load(path);
  const task = readTask(root, taskId);
  const { soyer, own } = await findSoyer(root);
  const here = own === soyer.id;
  const goOn = (effort: string) => howToGoOn(root, effort, here ? null : soyer.id);
  if ("effort" in task) throw new Error(await alreadyStarted(contract, task.effort, goOn));

  const choice = correctable(() => parseChoice(text, task));
  if (startsCook(choice.prompt ?? ""))
    throw new Error(
      `this cook would start another one. Give its prompt without /soyer:cook and its options. ${CORRECT}`,
    );
  const branch = task.name ?? choice.branch;
  if (branch === undefined) throw new Error(`there is no branch: line; add one. ${CORRECT}`);
  const isUsers = task.name !== undefined;
  const lookup = await refuseName(root, contract, branch, isUsers);
  const canFindPrs = lookup.pr !== "unknown";
  if (lookup.pr === "unknown" && !choice.check)
    throw new Error(
      `this project needs a specific check, because its pull requests cannot be looked up (${lookup.reason}). ` +
        "Ask the user how to tell that the work is done, and to type /soyer:cook again with that",
    );

  const model = task.model ?? choice.model;
  const reasoning = task.reasoning ?? choice.reasoning;
  const planned: Effort = {
    id: effortId(branch),
    branch,
    goal: choice.goal,
    files: choice.files,
    legs: [
      {
        id: LEG,
        title: choice.goal,
        prompt: choice.prompt ?? task.text,
        // Safe to leave behind if this is cut off. Claude's check may pass already.
        check: canFindPrs ? prCheck(branch, await gitlabHost(root)) : choice.check!,
        ...(model && { model }),
        ...(reasoning && { reasoning }),
      },
    ],
  };
  // Fails here if something in it is not valid, before the task is claimed.
  correctable(() => apply(contract, { efforts: [planned] }));
  const view = await deriveState(root, { checkBudgetMs: 0 });
  const base = await freshBase(root).catch((error) => {
    throw new Error(`no base for the branch: ${reasonOf(error)}. ${RETYPE}`, { cause: error });
  });

  if (!claimTask(root, task, planned.id)) {
    const other = readTask(root, taskId);
    const effort = "effort" in other ? other.effort : "";
    throw new Error(await alreadyStarted(await load(path), effort, goOn));
  }
  try {
    await addEffort(path, planned);
  } catch (error) {
    releaseTask(root, task);
    if (error instanceof TakenError)
      throw nameTaken(branch, `the effort ${error.effort}`, isUsers, error);
    throw new Error(`${reasonOf(error)}. ${RETYPE}`, { cause: error });
  }

  const tell = (event: Pick<WorkerEvent, "pane" | "detail" | "retry">): string[] => {
    if (here) return [];
    try {
      writeEvent(root, { kind: "started", effort: planned.id, leg: LEG, ...event });
      return [];
    } catch (error) {
      return [`Soyer could not be told of this: ${reasonOf(error)}`];
    }
  };

  let started: Started;
  try {
    saveHandoff(root, planned.id, choice.brief);
    started = await launch(root, path, { view, effort: planned, lookup }, base, {
      check: choice.check,
    });
  } catch (error) {
    const reason = reasonOf(error);
    const retry = await nextCommand(root, planned);
    const problems = tell({
      pane: "",
      // The start of a long reason says what failed.
      detail: `in pane ${own}, but it was not launched: ${shorten(reason, 400)}`,
      retry,
    });
    throw new Error(
      [
        `${planned.id} is in the plan, but its cook was not launched: ${reason}`,
        await goOn(planned.id),
        ...problems,
      ].join("\n"),
      { cause: error },
    );
  }

  const notes = tell({ pane: started.pane, detail: `in pane ${own}` });
  if (task.focus) notes.push(...(await focus(own, started.pane)));
  return [
    started.text,
    `Branch: ${branch}`,
    `Worktree: ${started.worktree}`,
    ...started.notes,
    ...notes,
    ...(choice.prompt === undefined ? [] : renderPrompt(taskId, choice.prompt)),
    ...(task.shortened ? renderPrompt(taskId, task.text, ", without the word claude") : []),
    ...(await renderNews(root, here)),
  ].join("\n");
}

/** Keeps the brief that the cook gets, or removes that of an earlier effort with this name. */
function saveHandoff(root: string, effort: string, brief?: string): void {
  const file = handoffFile(root, effort, LEG);
  try {
    if (brief === undefined) return rmSync(file, { force: true });
    makeFolder(dirname(file));
    writeFileSync(file, `${brief}\n`);
  } catch (error) {
    const problem =
      brief === undefined
        ? `an old handoff brief is in the way, and the cook would get it: remove ${file}`
        : "the handoff brief could not be saved, so a cook that is launched later does not get it";
    throw new Error(`${problem} (${reasonOf(error)})`, { cause: error });
  }
}

/** Shows what the cook was told, if that is not just what was typed, so that the user can see a mistake. */
const renderPrompt = (id: string, prompt: string, note = "") => [
  `The cook's prompt${note}, between the two lines. It is for the cook, so do not act on it:`,
  ...[`----- ${id} -----`, prompt, `----- ${id} -----`],
];

const RETYPE = "Nothing was started. Once that is fixed, ask the user to type /soyer:cook again";

const CORRECT = "Correct that and make the call again";

/** Runs what only fails because of what Claude sent, and then says that it may send it again. */
function correctable<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new Error(`${reasonOf(error)}. ${CORRECT}`, { cause: error });
  }
}

/** What to do about a branch that cannot be used. Claude may not replace the user's choice. */
const instead = (isUsers: boolean) =>
  isUsers
    ? "Ask the user to type /soyer:cook again with another --name"
    : "Pick another branch and make the call again";

const nameTaken = (branch: string, by: string, isUsers: boolean, cause?: unknown) =>
  new Error(`the name ${branch} is taken by ${by}. ${instead(isUsers)}`, { cause });

/** Fails if the effort cannot have this branch. Returns what is known of its PR. */
async function refuseName(
  root: string,
  contract: Contract,
  branch: string,
  isUsers: boolean,
): Promise<PrLookup> {
  if (!(await isBranchName(root, branch)))
    throw new Error(`${branch} is not a valid branch name. ${instead(isUsers)}`);
  const taken = (by: string) => nameTaken(branch, by, isUsers);
  const effort = effortTaking(contract, branch);
  if (effort) throw taken(`the effort ${effort.id}`);
  const folder = worktreePath(root, effortId(branch));
  if (isInUse(folder)) throw taken(`the folder ${folder}`);
  const other = await takenBy(root, branch).catch((error) => {
    throw new Error(`cannot tell which names are taken: ${reasonOf(error)}. ${RETYPE}`, {
      cause: error,
    });
  });
  if (other) throw taken(`the branch ${other}`);
  const lookup = await findPr(root, branch);
  if (typeof lookup.pr === "object")
    throw taken(`PR #${lookup.pr.number}, which is ${lookup.pr.state.toLowerCase()}`);
  return lookup;
}

/** Whether git could not put a worktree here. */
function isInUse(folder: string): boolean {
  try {
    return readdirSync(folder).length > 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

interface Started {
  pane: string;
  text: string;
  worktree: string;
  /** The check and where it came from, and any warnings. */
  notes: string[];
}

interface Saved {
  /** The project just before the effort was saved. */
  view: ProjectView;
  effort: Effort;
  lookup: PrLookup;
}

/** Creates the worktree, settles on a check there and launches the cook. */
async function launch(
  root: string,
  path: string,
  { view, effort, lookup }: Saved,
  base: string,
  { check }: Pick<Choice, "check">,
): Promise<Started> {
  const item: EffortView = {
    ...{ effort, phase: "not-started", current: null, legs: [] },
    ...{ pr: lookup.pr, worktree: null, uncommitted: false },
  };
  const all = { ...view, efforts: [...view.efforts, item] };
  const { path: worktree, warnings } = await prepareWorktree(root, all, item, base);

  const canFindPrs = lookup.pr !== "unknown";
  const leg = effort.legs[0]!;
  const passes =
    !!check && (await runCheck({ ...leg, check }, worktree, TRIAL_LIMIT_MS)).kind === "pass";
  // Soyer may have launched it during the trial. That cook was told the check in the plan.
  const running = (await listPanes()).find(
    (pane) => pane.root === root && pane.effort === effort.id && !pane.dead,
  );
  if (running) {
    const plan = (await load(path)).efforts.find(({ id }) => id === effort.id);
    const current = plan?.legs.find(({ id }) => id === running.leg)?.check ?? leg.check;
    return {
      pane: running.id,
      text: `Soyer launched it already, in pane ${running.id}`,
      worktree,
      notes: [
        ...(check && canFindPrs ? [`The check that you gave is not used: ${check}`] : []),
        `Check: ${current}`,
        ...warnings,
      ],
    };
  }
  const expected = check && !passes ? check : leg.check;
  const latest = await settleCheck(path, effort, expected);
  const saved = latest.effort.legs[latest.number - 1]!.check;

  const notes: string[] = [];
  if (saved !== expected) notes.push(`Check, which the plan was given meanwhile: ${saved}`);
  else if (!check) notes.push("Check: the branch has a pull request, because no other was given");
  else if (passes && canFindPrs)
    notes.push(
      "Check: the branch has a pull request. The check that was given passes already, before " +
        `any work, so it is not used: ${check}`,
    );
  else notes.push(`Check, which you gave: ${check}`);
  if (passes && saved === check)
    notes.push(
      "Warning: that check passes already, so the leg will count as done as soon as the cook stops",
    );
  const launched = await launchLeg(root, latest.contract, latest.effort, latest.number, worktree);
  return { ...launched, worktree, notes: [...notes, ...warnings] };
}

/** Gives the leg this check, and returns the plan with whatever else was changed since the save. */
async function settleCheck(path: string, { id, legs }: Effort, check: string) {
  const from = legs[0]!.check;
  const contract =
    check === from
      ? await load(path)
      : await replaceCheck(path, { effort: id, leg: LEG, from, to: check });
  const effort = contract.efforts.find((candidate) => candidate.id === id);
  const number = (effort?.legs.findIndex((leg) => leg.id === LEG) ?? -1) + 1;
  if (!effort || !number) throw new Error(`${id} no longer has the leg ${LEG} in the plan`);
  return { contract, effort, number };
}

/** Which of Soyer's commands launches an effort that was saved, but has no cook. */
async function nextCommand(root: string, effort: Effort): Promise<"start" | "launch"> {
  const trees = await worktrees(root).catch(() => []);
  return findWorktree(root, effort, trees) ? "launch" : "start";
}

/** How to launch the cook of a saved effort. Only Soyer may, so others have to ask in its pane. */
async function howToGoOn(root: string, id: string, soyer: string | null): Promise<string> {
  const { efforts } = await load(join(root, ".soyer", "contract.json"));
  const effort = efforts.find((candidate) => candidate.id === id);
  const next = `${effort ? await nextCommand(root, effort) : "start"} ${quote(id)}`;
  return soyer === null
    ? `Once the cause is fixed, run: ${COMMAND} ${next}`
    : `Once the cause is fixed, ask the user to have Soyer, in pane ${soyer}, run ${next}. Do not run it yourself`;
}

async function alreadyStarted(
  { efforts }: Contract,
  id: string,
  goOn: (effort: string) => Promise<string>,
): Promise<string> {
  const only = "One request starts one cook";
  if (!efforts.some((effort) => effort.id === id))
    return (
      `another call is starting ${id || "a cook"} for this request already. ${only}. If status does ` +
      "not show it in a minute, ask the user to type /soyer:cook again"
    );
  return `this request has already started the effort ${id}. ${only}. If status shows no cook for it: ${await goOn(id)}`;
}

/** Shows the cook to the user who asked for it. It runs either way, so this only says why not. */
async function focus(own: string, target: string): Promise<string[]> {
  try {
    const clients = (await listClients()).filter(({ pane, control }) => pane === own && !control);
    const client = clients.find(({ focused }) => focused) ?? clients[0];
    if (!client) return [`The focus did not move, because no terminal shows pane ${own} now`];
    const pane = (await listPanes()).find(({ id }) => id === target);
    if (!pane) return [`The focus did not move, because pane ${target} is gone`];
    const place = `${pane.sessionId}:${pane.windowId}.${target}`;
    await tmux("switch-client", "-c", client.name, "-t", place);
    return [];
  } catch (error) {
    return [`The focus did not move: ${reasonOf(error)}`];
  }
}

/** How Soyer hears of the cook. */
async function renderNews(root: string, here: boolean): Promise<string[]> {
  const waiting = await isWaiting(root);
  if (here) return waiting ? [] : [renderWait(false)];
  return [
    waiting
      ? "Soyer will hear of it now"
      : "Soyer has no wait running, so it hears of this at its next wait or status",
  ];
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const shorten = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length)}…` : text;
