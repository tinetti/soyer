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
  attempt: string;
  windowId: string;
  /** The project and effort that Soyer opened this pane's window for. */
  windowRoot: string;
  windowEffort: string;
  /** Goes up whenever the worker starts or stops, and never starts again from 0. */
  turn: string;
  /** When it was launched, in seconds since 1970. */
  startedAt: string;
  /** When its leg's check started, in the same form, or empty when none is running. */
  settling: string;
  /** The last kind of event that a wait has raised about it. */
  reported: string;
  /** The process that tmux started in it. */
  pid: number;
  /** The number of its leg. */
  number: string;
  /** The pid of the claude that registered here, which may have exited since. */
  cook: string;
  /** What `news` was when its cook last heard about the orchestrator, and who that was. */
  told: string;
  toldWho: string;
  /** Goes up on the server whenever somebody becomes the orchestrator. */
  news: string;
  /** Set when this pane's window is the one for cooks opened by hand. */
  windowCooks: string;
  /** With the orchestrator's role: the pid of the claude that has it. The role outlives it. */
  orchestrator: string;
  /** The project whose orchestrator a resumed cook may once have been, or have had. */
  follows: string;
  sessionId: string;
  /** Why it needs the user, as a code, and since when, in seconds since 1970. */
  need: string;
  since: string;
  /** The need that the user has seen, as `<code>:<since>`. */
  seen: string;
  /** When its process exited, in the same form, if it is dead. */
  deadAt: string;
}

/** The name of the orchestrator's window. */
export const WINDOW = "Soyer";
/** Its name once that one has been replaced, and only its dead pane is left. */
export const PREVIOUS_WINDOW = `Previous ${WINDOW}`;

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
  "#{@soyer_attempt}",
  "#{window_id}",
  "#{@soyer_window_root}",
  "#{@soyer_window_effort}",
  "#{@soyer_turn}",
  "#{@soyer_started_at}",
  "#{@soyer_settling}",
  "#{@soyer_reported}",
  "#{pane_pid}",
  "#{@soyer_number}",
  "#{@soyer_cook}",
  "#{@soyer_told}",
  "#{@soyer_told_who}",
  "#{@soyer_news}",
  "#{@soyer_window_cooks}",
  "#{@soyer_orchestrator}",
  "#{@soyer_follows}",
  "#{session_id}",
  "#{@soyer_need}",
  "#{@soyer_since}",
  "#{@soyer_seen}",
  "#{pane_dead_time}",
];

/** The pane this process runs in, or null outside tmux. */
export function ownPane(): string | null {
  return (process.env.TMUX && process.env.TMUX_PANE) || null;
}

function call(...commands: string[][]): Promise<RunResult> {
  // A trailing semicolon would end the tmux command.
  const args = commands.flatMap((command, index) => [
    ...(index > 0 ? [";"] : []),
    ...command.map((arg) => arg.replace(/;$/, "\\;")),
  ]);
  // -u: in a C locale tmux would otherwise replace tabs and non-ASCII characters.
  return run(["tmux", "-u", ...args], { timeoutMs: 5000 });
}

export const tmux = (...args: string[]): Promise<string> => tmuxAll(args);

/** Runs several commands as one, so that nobody sees the state in between. */
export async function tmuxAll(...commands: string[][]): Promise<string> {
  const result = await call(...commands);
  if (result.code === 0) return result.stdout;
  throw new Error(
    `tmux ${commands.at(-1)![0]} failed: ${result.timedOut ? "timed out" : result.stderr.trim()}`,
  );
}

/** The lines that a tmux command prints, or none when no server is running. */
export async function list(...command: string[]): Promise<string[]> {
  const result = await call(command);
  if (result.code !== 0) {
    if (/no server running|error connecting/.test(result.stderr) || result.code === 127) return [];
    throw new Error(`tmux ${command[0]} failed: ${result.stderr.trim() || "timed out"}`);
  }
  return result.stdout.split("\n").filter(Boolean);
}

/** Every pane on the server. */
export async function listPanes(): Promise<Pane[]> {
  return (await list("list-panes", "-a", "-F", FIELDS.join("\t"))).map((line) => {
    const fields = line.split("\t");
    const next = () => fields.shift() ?? "";
    return {
      id: next(),
      session: next(),
      window: next(),
      dead: next() === "1",
      role: next(),
      root: next(),
      effort: next(),
      leg: next(),
      state: next(),
      attempt: next(),
      windowId: next(),
      windowRoot: next(),
      windowEffort: next(),
      turn: next(),
      startedAt: next(),
      settling: next(),
      reported: next(),
      pid: Number(next()),
      number: next(),
      cook: next(),
      told: next(),
      toldWho: next(),
      news: next(),
      windowCooks: next(),
      orchestrator: next(),
      follows: next(),
      sessionId: next(),
      need: next(),
      since: next(),
      seen: next(),
      deadAt: next(),
    };
  });
}

/** A terminal that shows a tmux session. */
export interface TmuxClient {
  name: string;
  /** The active pane of the window that it shows. */
  pane: string;
  /** Whether its terminal has the focus. It stays true while `focus-events` is off. */
  focused: boolean;
  /** Whether it is a program that uses tmux's control mode, rather than a screen. */
  control: boolean;
}

export async function listClients(): Promise<TmuxClient[]> {
  const fields = ["#{client_name}", "#{pane_id}", "#{client_flags}", "#{client_control_mode}"];
  return (await list("list-clients", "-F", fields.join("\t"))).map((line) => {
    const [name = "", pane = "", flags = "", control] = line.split("\t");
    return { name, pane, focused: flags.split(",").includes("focused"), control: control === "1" };
  });
}

export const isOrchestrator = (pane: Pane, root: string) =>
  !pane.dead && pane.role === "orchestrator" && pane.root === root;

/** Whether a pane belongs to a lead cook, which runs one effort. Its session may have exited. */
export const isLead = (pane: Pane) => pane.role === "lead";

/** The lead cook that runs an effort now. */
export const liveLead = (panes: Pane[], root: string, effort: string): Pane | undefined =>
  panes.find((pane) => isLead(pane) && !pane.dead && pane.root === root && pane.effort === effort);

/** Keeps tmux from expanding formats in a window name or a starting folder. */
export const literal = (text: string) => text.replaceAll("#", "#{l:##}");

/** The commands that set `@soyer_<name>` on a pane for each tag. */
export const tagCommands = (pane: string, tags: Record<string, string>): string[][] =>
  Object.entries(tags).map(([name, value]) => [
    ...["set-option", "-p", "-t", pane, `@soyer_${name}`, value],
  ]);

export async function tagPane(pane: string, tags: Record<string, string>): Promise<void> {
  await tmuxAll(...tagCommands(pane, tags));
}

/**
 * Runs tmux commands in one step, if the pane is there and a format is true for it. Returns what
 * they print, so the last one must print something.
 */
async function onlyIf(pane: string, when: string, commands: string[]): Promise<string | null> {
  // Without a target pane, tmux would still evaluate the condition.
  const condition = `#{&&:#{==:#{pane_id},${pane}},${when}}`;
  const printed = await tmux("if-shell", "-F", "-t", pane, condition, commands.join(" ; "));
  return printed.trim() || null;
}

const setTag = (pane: string, name: string, value: string) =>
  `set-option -p -F -t '${pane}' '@soyer_${name}' '${value}'`;

/** What makes a pane the orchestrator's. */
export const ROLE_TAGS = ["role", "root", "orchestrator"];

/** Lets every cook know that it has to look again at who the orchestrator is. */
export const NEWS_COMMAND = ["set-option", "-s", "-F", "@soyer_news", "#{e|+|:0#{@soyer_news},1}"];

/**
 * Tags a pane with its claude. What an earlier claude there was told does not count for it, nor
 * does that one's state. A launched cook has its state before it registers.
 */
export async function registerCook(pane: string, pid: number): Promise<void> {
  const ifLaunched = (name: string) => `#{?#{!=:#{@soyer_effort},},#{@soyer_${name}},}`;
  await onlyIf(pane, `#{!=:#{@soyer_cook},${pid}}`, [
    setTag(pane, "cook", String(pid)),
    ...["told", "told_who", "follows"].map((name) => setTag(pane, name, "")),
    ...["state", "need", "since"].map((name) => setTag(pane, name, ifLaunched(name))),
  ]);
}

/** Only while the role is as it was read, because a takeover may be moving it. */
const roleIs = ({ orchestrator }: Pane) =>
  `#{&&:#{==:#{@soyer_role},orchestrator},#{==:#{@soyer_orchestrator},${orchestrator}}}`;

const NEWS = NEWS_COMMAND.map((word) => (word.includes("#") ? `'${word}'` : word)).join(" ");

/**
 * Gives the role in a pane to the claude that runs there now, which is briefed as Soyer. If its pid
 * is unknown, a takeover refuses, rather than taking the orchestrator for ended.
 */
export async function inheritRole(pane: Pane, pid: number | undefined): Promise<void> {
  await onlyIf(pane.id, roleIs(pane), [setTag(pane.id, "orchestrator", String(pid ?? "")), NEWS]);
}

/** Ends the role in a pane whose claude now belongs to other work. */
export async function endRole(pane: Pane): Promise<void> {
  await onlyIf(pane.id, roleIs(pane), [
    ...ROLE_TAGS.map((name) => `set-option -p -u -t '${pane.id}' @soyer_${name}`),
    ...(pane.window === WINDOW ? [`set-option -w -t '${pane.id}' automatic-rename on`] : []),
    NEWS,
  ]);
}

/**
 * Notes who a cook is told about, and returns whether to tell it. Of several hooks that run at
 * once, only one may, and none whose answer is older than the latest takeover.
 */
export async function claimTelling(pane: string, who: string, news: string): Promise<boolean> {
  const when = `#{&&:#{!=:#{@soyer_told_who},${who}},#{==:#{@soyer_news},${news}}}`;
  const claimed = await onlyIf(pane, when, [
    setTag(pane, "told_who", who),
    setTag(pane, "told", news),
    "display-message -p claimed",
  ]);
  return claimed !== null;
}

interface StateChange {
  /** A tmux format. The state changes only if it is true. */
  when?: string;
  /** Keep the turn's number: the worker itself has done nothing. */
  sameTurn?: boolean;
  settling?: string;
  /** Why it needs the user now. Without one, an earlier reason is cleared. */
  need?: { code: string; since: number };
}

/**
 * Changes the state of a worker's pane and returns the number of its turn, or null if `when` was
 * false or the pane is gone. tmux does it in one step, because hooks and checks run at any time.
 */
export async function changeState(
  pane: string,
  state: string,
  { when = "1", sameTurn = false, settling = "", need }: StateChange = {},
): Promise<string | null> {
  return onlyIf(pane, when, [
    ...(sameTurn ? [] : [setTag(pane, "turn", "#{e|+|:0#{@soyer_turn},1}")]),
    setTag(pane, "state", state),
    setTag(pane, "settling", settling),
    setTag(pane, "need", need?.code ?? ""),
    setTag(pane, "since", String(need?.since ?? "")),
    `display-message -p -t '${pane}' '#{@soyer_turn}'`,
  ]);
}
