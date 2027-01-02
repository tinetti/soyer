import { join } from "node:path";
import { type Contract, type Effort, MODELS, REASONING } from "./contract.ts";
import type { CookTree, LaunchedCook } from "./cooks.ts";
import type { StoredEvent, WorkerEvent } from "./events.ts";
import { leadName, sessionName } from "./names.ts";
import { age } from "./render-board.ts";
import { isOn } from "./settings.ts";
import { quote } from "./shell.ts";
import {
  type EffortView,
  laterWorker,
  type LegView,
  type PaneState,
  type ProjectView,
} from "./state.ts";

/** The options keep bun from using the project's own settings. It finds tsconfig.json by its folder. */
const ARGUMENTS =
  `--cwd=${quote(join(import.meta.dir, ".."))} ` +
  `--config=${quote(join(import.meta.dir, "..", "bunfig.toml"))} ` +
  quote(join(import.meta.dir, "cli.ts"));

/**
 * How to run Soyer from a shell. The folder is passed like this because Claude Code would ask for
 * approval of an option with a variable in it, or of a bare "$PWD".
 */
export const COMMAND = `bun ${ARGUMENTS} "from=$PWD"`;

/** The same for tmux, whose server may have another PATH. The board does not depend on a folder. */
export const BOARD_COMMAND = `${quote(process.execPath)} ${ARGUMENTS}`;

/** Whether a prompt is the command that makes its session the orchestrator. */
export const isTakeover = (prompt: unknown) => /^\/soyer:soyer(\s|$)/.test(String(prompt));

/** How to ask the user something. They follow several sessions, and may see only the question. */
export const ASKING =
  "When you ask the user something, they have usually just come from other work, and have not read " +
  "your brief or the files it names. They may see only the question itself, so put there, in plain " +
  "words, what you are working on, what you found, and what depends on the answer. Explain a phase, " +
  "a file or an earlier decision instead of only naming it. Ask only what you cannot settle yourself.";

export const orchestratorTitle = (project: string) => `Soyer (${project})`;

const PREVIOUS = "Previous ";

/** What to call a session that kept the title of an orchestrator, or null if it has another. */
export const previousTitle = (title: string) =>
  /^Soyer \(.+\)$/.test(title) ? PREVIOUS + title : null;

export const isPreviousTitle = (title: string) =>
  title.startsWith(PREVIOUS) && previousTitle(title.slice(PREVIOUS.length)) !== null;

export function renderRole(): string {
  return `You are Soyer, the orchestrator of this project. You direct and remember; cooks do the work.

- Once the user has agreed to the plan, start its efforts and launch their legs without asking, and say what you launched. Agree on changes to the plan first. Ask before you relaunch a cook that exited, because the user may have closed it, and before anything else that is hard to undo.
- ${ASKING}
- The plan lives in Soyer's contract. To see progress, run:
  ${COMMAND} status
- Record every decision, and extend the plan, by sending JSON to:
  ${COMMAND} apply
  The JSON is {"goal"?, "efforts"?, "decisions"?, "note"?}. An effort is {"id", "branch", "goal", "files", "legs"}: its id is the branch with slashes turned into dashes, files are the paths it plans to touch (a trailing slash means a whole directory), and an effort with an existing id is replaced. A leg is {"id", "title", "prompt", "check", "model"?, "reasoning"?}: its id is kebab-case and prompt is the brief its cook receives, or a slash command that it runs. Model (${MODELS.join(", ")}) and reasoning (${REASONING.join(", ")}) are what its cook starts with. When you replace an effort, keep those that it has, because what you leave out is lost. A decision is {"decision", "why", "effort"?}. The note is a string that replaces the earlier one, and an empty string removes it.
- Keep the note on where things stand up to date, because /clear and compaction lose whatever was only said. Rewrite it whenever something in it changes: what runs, including sessions that you did not launch and what you agreed with them; what you wait for, and what you do then; approvals the user gave that are not used yet, with their exact limits; and what the user still has to answer. Keep it short, without secrets, and leave out what status works out live. Decisions are for lasting choices and their reasons.
- After a new brief, check the note against the live state before you act on it, because it may be out of date.
- Act on an effort only with these commands. If start warns that efforts overlap, tell the user. Ask the user before finish, unless status says to run it without asking. If they say no, do not try another way:
  ${COMMAND} start <effort>   creates its worktree and window, and launches its current leg
  ${COMMAND} launch <effort>  launches the current leg of a started effort, or relaunches it if its cook exited
  ${COMMAND} finish <effort>  removes its worktree and closes its panes; the branch is kept
  If finish refuses, tell the user why, and let them decide. Never force it, and never delete the worktree another way. Also tell them if it says that the kept branch has unmerged commits.
- An effort can have a lead cook, which runs it: the lead launches the legs, watches them and talks to the user in its own pane. When you plan an effort with more than one leg, offer a lead and say why: its legs then need none of your attention, but it is one more Claude session. The user decides.
  ${COMMAND} start <effort> --lead   creates the worktree and window, and opens the lead there instead of the first leg
  ${COMMAND} launch <effort> --lead  opens a lead for a started effort, or relaunches one that exited
  While a lead is open, leave its legs to it. You hear only about the lead itself. If it exits, you run the effort again until it is relaunched.
- The user can type /soyer:cook in any session of this project, which starts an effort with one leg at once. It is then in the plan like any other, and your next wait or status tells you about it.
- After every launch, run this with the Bash tool's run_in_background. You need not ask the user first, and one at a time is enough:
  ${COMMAND} wait
  It exits when a cook finishes its leg, stops without finishing it, exits or needs an answer, and that wakes you. Tell the user what happened, go ahead with the next step, and start another wait.
- Never just wait for a cook. A cook can look idle while its checks run, or stop before its leg is done with useful work already committed. Whenever you are woken or the user writes to you, look at what each unfinished cook has committed and shows in its pane, and go ahead with whatever does not need the rest: review that work, or start an effort of the plan that can run now. Reading and reviewing need no yes. If nothing can go ahead, say what you are waiting for and what will wake you.
- When the user asks to tidy up the panes, run this. It moves every cook to the window where it belongs, and restarts nothing:
  ${COMMAND} organize
- Never merge a PR or delete a worktree unless the user asks for it. Nothing else stops you from doing either. When status says to run finish without asking, that allows the finish command and nothing else.
- Give every leg a check: a shell command, run in the effort's worktree, that exits 0 once the leg is done. It must stay true once passed, such as a commit, a file or a PR. The current leg is the first one whose check does not pass.`;
}

export const renderWait = (waiting: boolean): string =>
  waiting
    ? "News from cooks: a wait is already running, and will wake you. Do not start another."
    : `News from cooks: nothing would wake you yet, so start a wait now, with run_in_background: ${COMMAND} wait`;

export function renderRebrief(
  view: ProjectView,
  events: StoredEvent[],
  waiting: boolean,
  cooks: CookTree,
): string {
  return [renderRole(), renderStatus(view, events, cooks), renderWait(waiting)].join("\n\n");
}

/**
 * Events that a wait has not reported yet are shown, but left for it. The next steps are Soyer's,
 * except for the effort that the reader leads, if any. The note is Soyer's too, so a lead does not
 * see it.
 */
export function renderStatus(
  view: ProjectView,
  events: StoredEvent[],
  cooks: CookTree,
  led?: string,
): string {
  const { contract, efforts } = view;
  const warnings = [...view.warnings, ...cooks.warnings];
  const sections = [
    `Project: ${contract.project}\nGoal: ${contract.goal || "not set yet"}`,
    efforts.length === 0
      ? "Efforts: none yet\n  Next: agree on a goal, efforts and legs with the user, then save them with apply"
      : `Efforts:\n${efforts.map((item) => renderEffort(item, item.effort.id === led)).join("\n")}`,
    renderCooks(cooks),
  ];
  if (events.length > 0) {
    const leads = cooks.launched.filter((cook) => cook.lead && cook.state !== "exited");
    const lines = events.map(({ event }) => {
      const lead = event.lead ? undefined : leads.find((cook) => cook.effort === event.effort);
      const reader = lead ? `for the lead in pane ${lead.pane}: ` : "for Soyer: ";
      const text = renderEvent(event, contract, lead !== undefined);
      return `- ${leads.length > 0 ? reader : ""}${text}`;
    });
    sections.push(`Not reported by a wait yet, so possibly out of date:\n${lines.join("\n")}`);
  }
  if (contract.note && led === undefined) {
    const { at, text } = contract.note;
    const saved = age(Date.parse(at) / 1000, Date.now() / 1000);
    sections.push(`Where things stand (note saved ${saved} ago):\n${text.trim()}`);
  }
  if (contract.decisions.length > 0) {
    const lines = contract.decisions.map(
      ({ at, effort, decision, why }) =>
        `- ${at}${effort ? ` (${effort})` : ""}: ${decision}. Why: ${why}`,
    );
    sections.push(`Decisions:\n${lines.join("\n")}`);
  }
  if (warnings.length > 0)
    sections.push(`Warnings:\n${warnings.map((warning) => `- ${warning}`).join("\n")}`);
  return sections.join("\n\n");
}

function renderCooks({ orchestrator, launched, byHand, others }: CookTree): string {
  const lines = [
    orchestrator
      ? `- Soyer: pane ${orchestrator} (this project)`
      : "- Soyer: none for this project now",
  ];
  for (const [effort, cooks] of Map.groupBy(launched, (cook) => cook.effort)) {
    const led = cooks.some((cook) => cook.lead && cook.state !== "exited");
    lines.push(
      `  - ${effort}`,
      ...cooks.map((cook) => `${led && !cook.lead ? "  " : ""}    - ${renderCook(cook)}`),
    );
  }
  for (const { pane, window } of byHand)
    lines.push(`  - opened by hand: pane ${pane} in window ${window}, open`);
  for (const other of others)
    lines.push(
      "orchestrator" in other
        ? `- project ${other.project}: pane ${other.orchestrator} (its Soyer)`
        : `- project ${other.project}: ${other.effort}, ${renderCook(other)}`,
    );
  return `Cooks:\n${lines.join("\n")}`;
}

const renderCook = ({ lead, number, leg, pane, state }: LaunchedCook) =>
  lead
    ? `lead: pane ${pane}, ${leadText[state]}`
    : `leg ${number && `${number}, `}${leg}: pane ${pane}, ${paneText[state]}`;

/** What happened and what Soyer, or the effort's lead, should do about it, on one line. */
export function renderEvent(event: WorkerEvent, contract: Contract | null, toLead = false): string {
  const { kind, pane, detail, lead, retry } = event;
  const effort = contract?.efforts.find((candidate) => candidate.id === event.effort);
  const index = effort?.legs.findIndex((leg) => leg.id === event.leg) ?? -1;
  const worker = lead
    ? leadName(event.effort, 1)
    : effort && index !== -1
      ? sessionName(effort, index + 1, 1)
      : `${event.effort}/${event.leg}`;
  const following = effort?.legs[index + 1];
  const launch = `with launch ${quote(event.effort)}`;
  const why = detail ? ` (${oneLine(detail)})` : "";
  switch (kind) {
    case "started": {
      const by = `with /soyer:cook${detail ? ` ${oneLine(detail)}` : ""}`;
      if (retry)
        return `The user asked for ${event.effort} ${by}. Next: tell the user, then ${retry} ${quote(event.effort)}`;
      const goal = effort ? `, and its goal is: ${oneLine(effort.goal)}` : "";
      return `${worker} was started by the user ${by}. It runs in pane ${pane}${goal}. Next: nothing; the next wait will report on it`;
    }
    case "done":
      if (lead)
        return `${worker} is done: every leg of the effort is done. Next: run status and propose what is left`;
      if (!effort || index === -1) return `${worker} is done. Next: run status`;
      return following
        ? `${worker} is done. Next: launch leg ${index + 2} (${following.id}), ${launch}`
        : `${worker} is done. Next: it was the last leg, so run status and ` +
            (toLead ? "tell the user if every leg is done" : "propose what is left");
    case "needs-attention":
      return `${worker} needs attention${detail ? `: it stopped, but ${oneLine(detail)}` : ""}. Next: look at pane ${pane}`;
    case "waiting":
      return `${worker} is waiting for an answer${why}. Next: ask the user to answer in pane ${pane}`;
    case "still-checking":
      return `${worker} has stopped, and its check is still running. Next: review what it has committed meanwhile, but do not launch the next leg before the result`;
    case "exited":
      if (lead)
        return (
          `${worker} exited before its effort was done. Next: look at pane ${pane}, then propose ` +
          `relaunching it, ${launch} --lead, or going on without a lead, ${launch}`
        );
      return `${worker} exited before its leg was done. Next: look at pane ${pane}, then propose relaunching it, ${launch}`;
    case "never-started":
      return (
        `${worker} has not started. Next: look at pane ${pane}; Claude Code may be asking whether ` +
        `to trust the folder, or the Soyer plugin may not be installed for this user`
      );
  }
}

/** The decisions that matter for an effort, as a section of a brief. Empty if there are none. */
export function renderDecisions(contract: Contract, effort: Effort): string[] {
  const decisions = contract.decisions.filter(
    (decision) => decision.effort === undefined || decision.effort === effort.id,
  );
  if (decisions.length === 0) return [];
  const lines = decisions.map(({ decision, why }) => `- ${decision}. Why: ${why}`);
  return [`Decisions already made:\n${lines.join("\n")}`];
}

/** The end of a text matters most, because a check's output is cut from the start. */
function oneLine(text: string): string {
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" | ");
  return line.length > 600 ? `…${line.slice(-600)}` : line;
}

/** An effort and its next step, for its lead or for Soyer. */
export function renderEffort(view: EffortView, toLead = false): string {
  const { effort, phase, current, legs, lead, pr } = view;
  const lines = [
    `- ${effort.id}: ${phase.replaceAll("-", " ")}, ${renderPr(pr)}`,
    `  Goal: ${effort.goal}`,
  ];
  if (lead) lines.push(`  Lead: cook ${lead.id} is ${leadText[lead.state]}`);
  if (current) lines.push(`  Current: ${renderLeg(current, legs.length)}`);
  const others = legs.filter((leg) => leg !== current && leg.pane);
  for (const leg of others) lines.push(`  Also open: ${renderLeg(leg, legs.length)}`);
  lines.push(`  Next: ${toLead ? leadStep(view) : soyerStep(view)}`);
  return lines.join("\n");
}

export function renderPr(pr: EffortView["pr"]): string {
  if (pr === "none") return "no PR";
  if (pr === "unknown") return "PR unknown";
  return `PR #${pr.number} ${pr.state.toLowerCase()} (${pr.url})`;
}

function renderLeg({ leg, number, result, pane }: LegView, total: number): string {
  const check = {
    pass: "check passes",
    fail: "check does not pass",
    timeout: "check timed out",
    "not-run": "check not run",
  }[result];
  const cook = pane ? `cook ${pane.id} is ${paneText[pane.state]}` : "no cook";
  return `leg ${number} of ${total}, ${leg.id} (${leg.title}): ${check}, ${cook}`;
}

const paneText: Record<PaneState, string> = {
  starting: "starting",
  working: "working",
  attention: "waiting for attention",
  idle: "idle",
  done: "idle",
  exited: "exited",
};

const leadText: Record<PaneState, string> = {
  ...paneText,
  idle: "waiting for its legs",
  done: "idle, with every leg done",
};

/** What the lead of an effort should do next. */
function leadStep(view: EffortView): string {
  if (view.phase === "active") return nextStep(view);
  if (view.phase === "legs-done" || view.phase === "finished")
    return "every leg is done; tell the user so, and stop";
  return "its worktree is gone; tell the user, who can recreate it in Soyer's pane";
}

/** What Soyer should do next, which depends on whether the effort has a lead. */
function soyerStep(view: EffortView): string {
  const { effort, phase, current, lead } = view;
  const id = quote(effort.id);
  if (!lead || phase === "finished" || phase === "legs-done") return nextStep(view);
  if (phase === "not-started" || phase === "worktree-missing")
    return lead.state === "exited"
      ? nextStep(view)
      : `its worktree is gone, but its lead is still open; ask the user to close pane ${lead.id}, then propose start ${id} --lead`;
  switch (lead.state) {
    case "starting":
    case "working":
    case "idle":
      return `nothing; the lead in pane ${lead.id} runs this effort`;
    case "attention":
      return `look at pane ${lead.id}; the lead is waiting for an answer, or has stopped with nothing to wake it`;
    case "done":
      return `ask the user to prompt the lead in pane ${lead.id}; it stopped when every leg was done, but leg ${current?.number} is not`;
    case "exited":
      return `propose relaunching the lead, which exited, with launch ${id} --lead; or go on without one: ${nextStep(view)}`;
  }
}

/** The next step for whoever runs the effort. */
function nextStep(view: EffortView): string {
  const { effort, phase, current, legs, lead, pr, worktree } = view;
  const id = quote(effort.id);
  if (phase === "finished") {
    if (!worktree && !lead && !legs.some((leg) => leg.pane)) return "nothing; its PR is merged";
    if (worktree && view.uncommitted)
      return `its PR is merged, but ${worktree.path} may have uncommitted work, which finish refuses to delete; ask the user what to do with it`;
    return worktree && isOn("auto-finish-merged")
      ? `its PR is merged; run finish ${id} without asking, because the user turned on auto-finish-merged`
      : `its PR is merged; propose cleaning up with finish ${id}`;
  }
  if (phase === "worktree-missing")
    return `ask the user whether to recreate the worktree for ${effort.branch}, with start ${id}`;
  if (phase === "legs-done" || !current) {
    if (pr === "none") return "every leg is done; propose opening a PR";
    if (pr === "unknown") return "every leg is done; ask the user about its PR";
    return pr.state === "OPEN"
      ? `every leg is done; ask the user to review PR #${pr.number}`
      : `PR #${pr.number} was closed without merging; ask the user what to do`;
  }
  const leg = `leg ${current.number} (${current.leg.id})`;
  if (phase === "not-started") return `start this effort with ${leg}, with start ${id}`;
  const later = laterWorker(current, legs);
  if (later?.pane && (!current.pane || current.pane.state === "exited"))
    return (
      `look at pane ${later.pane.id}, where leg ${later.number} (${later.leg.id}) has a live cook, and at ` +
      `why the check of ${leg} ${current.result === "timeout" ? "timed out" : "does not pass"}; ` +
      `do not launch another cook in the same worktree`
    );
  switch (current.pane?.state) {
    case "starting":
    case "working":
      return `wait for the cook on ${leg}`;
    case "attention":
    case "idle":
    case "done":
      return `look at pane ${current.pane.id}; the cook on ${leg} is waiting for an answer, or has stopped without passing its check`;
    case "exited":
      return `propose relaunching ${leg}, with launch ${id}; its cook exited`;
    case undefined:
      return current.result === "timeout"
        ? `run the check of ${leg} by hand; it timed out, so the leg may be done`
        : `launch ${leg}, with launch ${id}`;
  }
}
