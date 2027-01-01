import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isLead, liveLead, type Pane } from "./tmux.ts";

const KINDS = [
  "done",
  "needs-attention",
  "waiting",
  "still-checking",
  "exited",
  "never-started",
  "started",
] as const;

/** News about a worker, removed once it is reported. It is not a record of progress. */
export interface WorkerEvent {
  kind: (typeof KINDS)[number];
  effort: string;
  /** Empty for a lead. */
  leg: string;
  lead?: true;
  pane: string;
  detail?: string;
  /** With "started": nothing was launched, and this command of Soyer's would do it. */
  retry?: "start" | "launch";
}

export interface StoredEvent {
  file: string;
  event: WorkerEvent;
}

const folder = (root: string) => join(root, ".soyer", "events");

/** The part of an event that says which cook it is about. */
export const about = (pane: Pane): Pick<WorkerEvent, "effort" | "leg" | "lead" | "pane"> => ({
  effort: pane.effort,
  leg: pane.leg,
  ...(isLead(pane) && { lead: true }),
  pane: pane.id,
});

/**
 * The lead that hears about a cook, or undefined if Soyer does. It is worked out each time and never
 * stored, so that nothing is lost when a lead exits.
 */
export const listener = (
  { effort, lead }: Pick<WorkerEvent, "effort" | "lead">,
  root: string,
  panes: Pane[],
): Pane | undefined => (lead ? undefined : liveLead(panes, root, effort));

/** Stores an event for the next wait. Each has its own file, so that writers never clash. */
export function writeEvent(root: string, event: WorkerEvent): void {
  try {
    // Not recursive: if .soyer is gone, so is the project's plan, and git would not ignore a new one.
    mkdirSync(folder(root));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const file = join(folder(root), `${Date.now()}-${crypto.randomUUID()}.json`);
  writeFileSync(`${file}.tmp`, JSON.stringify(event));
  renameSync(`${file}.tmp`, file);
}

/** The events that no wait has reported yet, oldest first. */
export function readEvents(root: string): StoredEvent[] {
  let names: string[];
  try {
    names = readdirSync(folder(root));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .sort()
    .flatMap((name) => {
      const file = join(folder(root), name);
      const event = parse(file);
      return event ? [{ file, event }] : [];
    });
}

export function removeEvents(events: StoredEvent[]): void {
  for (const { file } of events) rmSync(file, { force: true });
}

function parse(file: string): WorkerEvent | null {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const kind = KINDS.find((known) => known === value.kind);
    const { effort, leg, lead, pane, detail, retry } = value;
    if (!kind || typeof effort !== "string" || typeof leg !== "string" || typeof pane !== "string")
      return null;
    return {
      ...{ kind, effort, leg, pane },
      ...(lead === true && { lead }),
      ...(typeof detail === "string" && { detail }),
      ...((retry === "start" || retry === "launch") && { retry }),
    };
  } catch {
    // Taken by a wait since the folder was listed, or not written by Soyer.
    return null;
  }
}
