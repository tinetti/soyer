import type { NeedCode } from "./board.ts";
import { CHECK_LIMIT_MS } from "./checks.ts";
import type { Contract, Task } from "./contract.ts";
import { type WorkerEvent, writeEvent } from "./events.ts";
import { ASKING, COMMAND, renderDecisions, renderEvent, renderTask, renderWait } from "./render.ts";
import { endTurn, type Outcome, type Turn } from "./settle.ts";
import { quote } from "./shell.ts";
import { deriveState, findTask, type TaskView } from "./state.ts";
import { isLead, isOrchestrator, listPanes, ownPane } from "./tmux.ts";
import { isWaiting } from "./wait.ts";

/** How long a wait may take to start before it counts as missing. */
const WAIT_GRACE_MS = 3000;

/** What the lead of a task is told when it starts, and again when it may have forgotten. */
export function renderLeadBrief(contract: Contract, task: Task): string {
  const legs = task.legs.map(
    ({ id, title, check }, index) => `${index + 1}. ${id}: ${title}. Its check: ${check}`,
  );
  return [
    "You are the lead cook of one task, under Soyer, the orchestrator of this project. You direct the task from its first leg to its last, and leg cooks do the work.",
    `Task: ${task.id}, on the branch ${task.branch}, in this worktree\nGoal: ${task.goal}`,
    `Legs, in order. Each is done when its check, run from the top of the worktree, exits 0:\n${legs.join("\n")}`,
    ...renderDecisions(contract, task),
    renderLeadRules(task.id),
  ].join("\n\n");
}

const renderLeadRules = (
  task: string,
) => `- Launch the legs in order without asking, and say here in this pane what you launched. Ask before you relaunch a cook that exited, because the user may have closed it.
- ${ASKING}
- Progress is worked out live. To see it, run:
  ${COMMAND} status
- To launch the current leg, or relaunch it if its cook exited, run:
  ${COMMAND} launch ${quote(task)}
- After every launch, and every time a wait wakes you, run this with the Bash tool's run_in_background. You need not ask the user first, and one at a time is enough:
  ${COMMAND} wait
  It exits when a cook of this task finishes its leg, stops without finishing it, exits or needs an answer, and that wakes you. Tell the user what happened and go ahead with the next step.
- Never just wait for a cook. Whenever you are woken or the user writes to you, review what the current leg's cook has committed so far. That needs no yes. If nothing else can go ahead, say what you are waiting for and what will wake you.
- Do not do a leg yourself. The leg cooks work in this same worktree, so only read here and change nothing.
- Launch nothing but the legs of this task, unless the user types /soyer:cook, and never merge a PR or delete a worktree. Other tasks, finishing this one and changes to the plan go through Soyer, so ask the user to do that in Soyer's pane.
- When every leg is done, say so and stop. Soyer hears of it by itself.`;

/** The prompt that a new lead starts with. */
export const renderLeadPrompt = (contract: Contract, task: Task): string =>
  `${renderLeadBrief(contract, task)}\n\nBegin with status, then go ahead with the next step.\n`;

/** The brief with the task's live state, for a lead whose conversation was cleared or resumed. */
export async function rebriefLead(
  root: string,
  id: string,
  events: WorkerEvent[],
  checkBudgetMs: number,
): Promise<string> {
  const waiting = renderWait(await isWaiting(root, id));
  try {
    const view = await deriveState(root, { checkBudgetMs, only: id });
    const item = findTask(view, id);
    const lines = events.map((event) => `- ${renderEvent(event, view.contract, true)}`);
    return [
      renderLeadBrief(view.contract, item.task),
      `How it stands now:\n${renderTask(item, true)}`,
      ...(lines.length > 0
        ? [`Not reported by a wait yet, so possibly out of date:\n${lines.join("\n")}`]
        : []),
      ...(view.warnings.length > 0
        ? [`Warnings:\n${view.warnings.map((warning) => `- ${warning}`).join("\n")}`]
        : []),
      waiting,
    ].join("\n\n");
  } catch (error) {
    return [
      `You are the lead cook of the task ${id}, under Soyer, the orchestrator of this project. Leg cooks do the work.`,
      renderLeadRules(id),
      waiting,
      `Soyer could not work out how the task stands: ${message(error)}. Tell the user.`,
    ].join("\n\n");
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The task that the caller leads in this project, or undefined if it is no lead. */
export async function ledByCaller(root: string): Promise<string | undefined> {
  const own = (await listPanes()).find((pane) => pane.id === ownPane());
  return own && isLead(own) && own.root === root ? own.task : undefined;
}

/** Fails if the caller is a lead, unless it launches a leg of its own task. */
export async function refuseLead(root: string, launches?: string): Promise<void> {
  const panes = await listPanes();
  const own = panes.find((pane) => pane.id === ownPane());
  if (!own || !isLead(own) || (own.root === root && own.task === launches)) return;
  const soyer = panes.find((pane) => isOrchestrator(pane, own.root));
  throw new Error(
    `this session is the lead cook of ${own.task}, which may only launch the legs of that task. ` +
      `Ask the user to do this in Soyer's pane${soyer ? `, ${soyer.id}` : "; the project has no Soyer now"}`,
  );
}

/** A lead whose turn has ended. */
export interface LeadTurn extends Turn {
  root: string;
  task: string;
}

export const settleLeadArgs = ({ root, task, pane, attempt, turn }: LeadTurn): string[] => [
  ...["settle-lead", root, task, pane, attempt, turn],
];

/** Works out why a lead stopped, labels its pane, and tells Soyer unless it waits for its legs. */
export async function settleLead(job: LeadTurn): Promise<void> {
  const { root, task, pane } = job;
  const store = (kind: WorkerEvent["kind"], detail?: string) =>
    writeEvent(root, { kind, task, leg: "", lead: true, pane, ...(detail && { detail }) });

  const { state, code, problem } = await judge(root, task);
  let outcome: Outcome;
  try {
    outcome = await endTurn(job, state, code);
  } catch (error) {
    // The lead may have gone on since, so this must not say that the task is done.
    store("needs-attention", `its pane could not be updated (${message(error)})`);
    return;
  }
  if (state === "done" && outcome !== "superseded") store("done");
  if (state === "attention" && outcome === "applied") store("needs-attention", problem);
}

/** The state of a lead whose turn has ended. Nobody sees this process, so nothing is thrown. */
async function judge(
  root: string,
  id: string,
): Promise<{ state: "done" | "idle" | "attention"; code?: NeedCode; problem?: string }> {
  const deadline = Date.now() + WAIT_GRACE_MS;
  try {
    const view = await deriveState(root, { checkBudgetMs: CHECK_LIMIT_MS, only: id });
    if (isDone(findTask(view, id))) return { state: "done" };
    while (!(await isWaiting(root, id))) {
      if (Date.now() >= deadline)
        return {
          state: "attention",
          code: "no-wait",
          problem: "not every leg is done, and it has no wait running that would wake it",
        };
      await Bun.sleep(200);
    }
    return { state: "idle" };
  } catch (error) {
    return {
      state: "attention",
      code: "lost",
      problem: `Soyer could not work out how its task stands: ${message(error)}`,
    };
  }
}

const isDone = ({ phase }: TaskView) => phase === "legs-done" || phase === "finished";
