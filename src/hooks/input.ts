import { existsSync } from "node:fs";
import type { NeedCode } from "../board.ts";
import { locate } from "../contract.ts";
import { holderRuns } from "../cooks.ts";
import { claudeAbove, exists, processes, type ProcessTable } from "../processes.ts";
import { inheritRole, isLead, listPanes, ownPane, type Pane } from "../tmux.ts";

/** Answers a hook event. A failure is one line on stderr, never a failed hook. */
export async function answer(
  event: string,
  handle: (input: Record<string, unknown>) => Promise<Record<string, string> | null>,
): Promise<void> {
  try {
    const output = await handle(JSON.parse(await Bun.stdin.text()));
    if (output)
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...output } }));
  } catch (error) {
    console.error(`soyer: ${error instanceof Error ? error.message : error}`);
  }
}

export interface OwnCook {
  pane: Pane;
  /** The claude that ran this hook. */
  pid: number;
  panes: Pane[];
  table: ProcessTable;
}

/** The cook whose hook this is, or null for a subagent, or a claude that runs inside another. */
export async function ownCook(input: Record<string, unknown>): Promise<OwnCook | null> {
  if (input.agent_id) return null;
  const [panes, table] = await Promise.all([listPanes(), processes()]);
  const pane = panes.find((candidate) => candidate.id === ownPane());
  if (!pane) return null;
  const [pid, ...outer] = claudeAbove(process.pid, pane.pid, table);
  return pid !== undefined && outer.length === 0 ? { pane, pid, panes, table } : null;
}

interface Holder {
  pane: Pane;
  /** The claude that ran this hook, and every process, unless they are unknown. */
  pid?: number;
  table: ProcessTable | null;
}

/** This session's pane if it has a role, or null for a subagent, or a claude inside another. */
async function paneWithRole(
  input: Record<string, unknown>,
  hasRole: (pane: Pane) => boolean,
): Promise<Holder | null> {
  const pane = (await listPanes()).find((candidate) => candidate.id === ownPane());
  if (!pane || !hasRole(pane) || input.agent_id) return null;
  // Without the table, a re-brief too many is better than a session that forgets its role.
  const table = await processes().catch(() => null);
  const [pid, ...outer] = table ? claudeAbove(process.pid, pane.pid, table) : [];
  return outer.length > 0 ? null : { pane, pid, table };
}

/** This session's pane if it is a lead. */
export const ownLead = async (input: Record<string, unknown>) =>
  (await paneWithRole(input, isLead))?.pane ?? null;

/**
 * The project's root if this session is its orchestrator and it has a contract. A session that
 * starts in the pane of one that has ended becomes the orchestrator, because it is briefed as such.
 */
export async function orchestratedRoot(input: Record<string, unknown>): Promise<string | null> {
  const own = await paneWithRole(input, ({ role }) => role === "orchestrator");
  if (!own) return null;
  const { pane, pid, table } = own;
  const isOther = pane.orchestrator !== "" && pid !== undefined && pane.orchestrator !== `${pid}`;
  const starts = input.hook_event_name === "SessionStart";
  if (isOther && (!starts || (table && holderRuns(pane, table)))) return null;
  const cwd = String(input.cwd);
  const place = await locate(cwd);
  if (!place || place.root !== pane.root || !existsSync(place.path)) return null;
  // Before the brief, so that no session believes that it is Soyer without having the role.
  const has =
    pid === undefined ? exists(Number(pane.orchestrator)) : pane.orchestrator === `${pid}`;
  if (starts && !has) await inheritRole(pane, pid);
  return place.root;
}

/** What a session asks the user for, in an event that says it shows a prompt. */
export function promptCode(event: string, input: Record<string, unknown>): NeedCode {
  if (event === "Notification")
    return input.notification_type === "elicitation_dialog" ? "dialog" : "permission";
  return input.tool_name === "AskUserQuestion" ? "question" : "permission";
}

/**
 * When such an event is news. One prompt can fire several of them, and only the first is. The state
 * alone can't tell them from a new prompt, because nothing may fire when the user denies one.
 */
export const promptIsNew = (event: string, input: Record<string, unknown>): string =>
  input.notification_type === "permission_prompt" ||
  (event === "PermissionRequest" && input.tool_name === "AskUserQuestion")
    ? "#{!=:#{@soyer_state},attention}"
    : "1";
