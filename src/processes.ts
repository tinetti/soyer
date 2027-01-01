import { basename } from "node:path";
import { run } from "./run.ts";

export interface Process {
  pid: number;
  parent: number;
  command: string;
}

export type ProcessTable = Map<number, Process>;

/** Every process on this machine. Throws if ps fails, which must not look like "nothing runs". */
export async function processes(): Promise<ProcessTable> {
  const result = await run(["ps", "-axww", "-o", "pid=,ppid=,command="], { timeoutMs: 5000 });
  const table = new Map(
    result.stdout.split("\n").flatMap((line): [number, Process][] => {
      const [, pid, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
      if (!pid || command === undefined) return [];
      return [[Number(pid), { pid: Number(pid), parent: Number(parent), command }]];
    }),
  );
  if (result.code === 0 && table.size > 0) return table;
  const reason = result.timedOut ? "timed out" : result.stderr.trim();
  throw new Error(`could not list the running processes with ps: ${reason}`);
}

const INTERPRETER = /^-?(sh|bash|dash|zsh|ksh|node|bun|deno)$/;

/** Whether this is Claude Code, started by itself or through the interpreter of its script. */
export function isClaude(process: Process | undefined): boolean {
  const [first = "", second = ""] = process?.command.split(/\s+/) ?? [];
  const name = basename(first);
  return name === "claude" || (INTERPRETER.test(name) && basename(second) === "claude");
}

/** The outermost claudes at or below a pane's process. Several means that they run side by side. */
export function claudesIn(panePid: number, table: ProcessTable): number[] {
  const children = Map.groupBy(table.values(), (process) => process.parent);
  const found: number[] = [];
  const seen = new Set<number>();
  const look = (pid: number) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    if (isClaude(table.get(pid))) found.push(pid);
    else for (const child of children.get(pid) ?? []) look(child.pid);
  };
  look(panePid);
  return found;
}

/** The claude that a pane runs, or null if there is none, or no telling which. */
export function claudeIn(panePid: number, table: ProcessTable): number | null {
  const found = claudesIn(panePid, table);
  return found.length === 1 ? found[0]! : null;
}

/** The claudes from a process up to its pane's, or none if the process is not in that pane. */
export function claudeAbove(pid: number, panePid: number, table: ProcessTable): number[] {
  const found: number[] = [];
  const seen = new Set<number>();
  for (let at = table.get(pid); at && !seen.has(at.pid); at = table.get(at.parent)) {
    seen.add(at.pid);
    if (isClaude(at)) found.push(at.pid);
    if (at.pid === panePid) return found;
  }
  return [];
}
