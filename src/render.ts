import { join } from "node:path";
import { type EffortView, laterWorker, type LegView, type ProjectView } from "./state.ts";

const quote = (path: string) =>
  /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;

/** How to run Soyer from a shell. The options keep bun from using the project's own settings. */
export const COMMAND =
  `bun --config=${quote(join(import.meta.dir, "..", "bunfig.toml"))} ` +
  `--tsconfig-override=${quote(join(import.meta.dir, "..", "tsconfig.json"))} ` +
  quote(join(import.meta.dir, "cli.ts"));

export const orchestratorTitle = (project: string) => `Soyer (${project})`;

export function renderRole(): string {
  return `You are Soyer, the orchestrator of this project. You direct and remember; workers do the work.

- Propose one next step at a time, and wait for the user's yes before acting on it.
- The plan lives in Soyer's contract. Progress is never recorded; it is worked out live. To see it, run:
  ${COMMAND} status
- Record every decision, and extend the plan, by sending JSON to:
  ${COMMAND} apply
  The JSON is {"goal"?, "efforts"?, "decisions"?}. An effort is {"id", "branch", "goal", "files", "legs"}: its id is the branch with slashes turned into dashes, files are the paths it plans to touch (a trailing slash means a whole directory), and an effort with an existing id is replaced. A leg is {"id", "title", "prompt", "check"}: its id is kebab-case and prompt is the brief its worker receives. A decision is {"decision", "why", "effort"?}.
- Act on an effort only with these commands. Claude Code asks the user to approve each one, so if the user says no, do not try another way:
  ${COMMAND} start <effort>   creates its worktree and window, and launches its current leg
  ${COMMAND} launch <effort>  launches the current leg of a started effort, or relaunches it if its worker exited
  ${COMMAND} finish <effort>  removes its worktree and closes its panes; the branch is kept
- Never merge a PR or delete a worktree unless the user asks for it.
- Give every leg a check: a shell command, run in the effort's worktree, that exits 0 once the leg is done. It must stay true once passed, such as a commit, a file or a PR. The current leg is the first one whose check does not pass.`;
}

export function renderRebrief(view: ProjectView): string {
  return `${renderRole()}\n\n${renderStatus(view)}`;
}

export function renderStatus(view: ProjectView): string {
  const { contract, efforts, warnings } = view;
  const sections = [
    `Project: ${contract.project}\nGoal: ${contract.goal || "not set yet"}`,
    efforts.length === 0
      ? "Efforts: none yet\n  Next: agree on a goal, efforts and legs with the user, then save them with apply"
      : `Efforts:\n${efforts.map(renderEffort).join("\n")}`,
  ];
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

function renderEffort(view: EffortView): string {
  const { effort, phase, current, legs, pr } = view;
  const lines = [
    `- ${effort.id}: ${phase.replaceAll("-", " ")}, ${renderPr(pr)}`,
    `  Goal: ${effort.goal}`,
  ];
  if (current) lines.push(`  Current: ${renderLeg(current, legs.length)}`);
  const others = legs.filter((leg) => leg !== current && leg.pane);
  for (const leg of others) lines.push(`  Also open: ${renderLeg(leg, legs.length)}`);
  lines.push(`  Next: ${nextStep(view)}`);
  return lines.join("\n");
}

function renderPr(pr: EffortView["pr"]): string {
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
  const worker = pane ? `worker ${pane.id} is ${paneText[pane.state]}` : "no worker";
  return `leg ${number} of ${total}, ${leg.id} (${leg.title}): ${check}, ${worker}`;
}

const paneText = {
  starting: "starting",
  working: "working",
  attention: "waiting for attention",
  done: "idle",
  exited: "exited",
};

function nextStep({ effort, phase, current, legs, pr, worktree }: EffortView): string {
  const id = quote(effort.id);
  if (phase === "finished")
    return worktree || legs.some((leg) => leg.pane)
      ? `its PR is merged; propose cleaning up with finish ${id}`
      : "nothing; its PR is merged";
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
  if (phase === "not-started") return `propose starting this effort with ${leg}, with start ${id}`;
  const later = laterWorker(current, legs);
  if (later?.pane && (!current.pane || current.pane.state === "exited"))
    return (
      `look at pane ${later.pane.id}, where leg ${later.number} (${later.leg.id}) has a live worker, and at ` +
      `why the check of ${leg} ${current.result === "timeout" ? "timed out" : "does not pass"}; ` +
      `do not launch another worker in the same worktree`
    );
  switch (current.pane?.state) {
    case "starting":
    case "working":
      return `wait for the worker on ${leg}`;
    case "attention":
    case "done":
      return `look at pane ${current.pane.id}; the worker on ${leg} has stopped, but its check has not passed`;
    case "exited":
      return `propose relaunching ${leg}, with launch ${id}; its worker exited`;
    case undefined:
      return current.result === "timeout"
        ? `run the check of ${leg} by hand; it timed out, so the leg may be done`
        : `propose launching ${leg}, with launch ${id}`;
  }
}
