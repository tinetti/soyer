import { existsSync } from "node:fs";
import { locate } from "../contract.ts";
import { claudeAbove, processes, type ProcessTable } from "../processes.ts";
import { listPanes, ownPane, type Pane } from "../tmux.ts";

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

/** The project's root if this session is its orchestrator and it has a contract. */
export async function orchestratedRoot(input: Record<string, unknown>): Promise<string | null> {
  const pane = (await listPanes()).find((candidate) => candidate.id === ownPane());
  if (pane?.role !== "orchestrator" || input.agent_id) return null;
  // Without the table, a re-brief too many is better than an orchestrator that forgets its role.
  const table = await processes().catch(() => null);
  if (table && claudeAbove(process.pid, pane.pid, table).length > 1) return null;
  const cwd = String(input.cwd);
  const place = await locate(cwd);
  return place && place.root === pane.root && existsSync(place.path) ? place.root : null;
}
