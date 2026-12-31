import { run, type RunResult } from "./run.ts";

export interface Pane {
  id: string;
  session: string;
  window: string;
  dead: boolean;
  role: string;
  root: string;
  effort: string;
  leg: string;
  state: string;
}

const FIELDS = [
  "#{pane_id}",
  "#{session_name}",
  "#{window_name}",
  "#{pane_dead}",
  "#{@soyer_role}",
  "#{@soyer_root}",
  "#{@soyer_effort}",
  "#{@soyer_leg}",
  "#{@soyer_state}",
];

/** The pane this process runs in, or null outside tmux. */
export function ownPane(): string | null {
  return (process.env.TMUX && process.env.TMUX_PANE) || null;
}

function call(args: string[]): Promise<RunResult> {
  // -u: in a C locale tmux would otherwise replace tabs and non-ASCII characters.
  // A trailing semicolon would end the tmux command.
  return run(["tmux", "-u", ...args.map((arg) => arg.replace(/;$/, "\\;"))], { timeoutMs: 5000 });
}

export async function tmux(...args: string[]): Promise<string> {
  const result = await call(args);
  if (result.code === 0) return result.stdout;
  throw new Error(
    `tmux ${args[0]} failed: ${result.timedOut ? "timed out" : result.stderr.trim()}`,
  );
}

/** Every pane on the server, or none when no server is running. */
export async function listPanes(): Promise<Pane[]> {
  const result = await call(["list-panes", "-a", "-F", FIELDS.join("\t")]);
  if (result.code !== 0) {
    if (/no server running|error connecting/.test(result.stderr) || result.code === 127) return [];
    throw new Error(`tmux list-panes failed: ${result.stderr.trim() || "timed out"}`);
  }
  return result.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, session, window, dead, role, root, effort, leg, state] = line.split("\t");
      return {
        id: id ?? "",
        session: session ?? "",
        window: window ?? "",
        dead: dead === "1",
        role: role ?? "",
        root: root ?? "",
        effort: effort ?? "",
        leg: leg ?? "",
        state: state ?? "",
      };
    });
}

/** Sets `@soyer_<name>` on a pane for each tag. */
export async function tagPane(pane: string, tags: Record<string, string>): Promise<void> {
  for (const [name, value] of Object.entries(tags))
    await tmux("set-option", "-p", "-t", pane, `@soyer_${name}`, value);
}
