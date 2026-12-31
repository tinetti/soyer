import { existsSync } from "node:fs";
import { locate } from "../contract.ts";
import { listPanes, ownPane } from "../tmux.ts";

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

/** The project's root if this pane is its orchestrator and it has a contract. */
export async function orchestratedRoot(cwd: string): Promise<string | null> {
  const pane = (await listPanes()).find((candidate) => candidate.id === ownPane());
  if (pane?.role !== "orchestrator") return null;
  const place = await locate(cwd);
  return place && place.root === pane.root && existsSync(place.path) ? place.root : null;
}
