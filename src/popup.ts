import { basename } from "node:path";
import {
  type BoardCook,
  boardCooks,
  cookStatus,
  counts,
  seenKey,
  type SoyerPlace,
  soyerOf,
} from "./board.ts";
import { boards } from "./board-setup.ts";
import { planView } from "./plan.ts";
import { type Progress, readProgress, readResults, refreshProgress } from "./progress.ts";
import {
  type BoardRow,
  boardRows,
  keepCursor,
  move,
  type PlanSection,
  renderBoard,
  seesCursor,
} from "./render-board.ts";
import { listClients, listPanes, tagCommands, tmuxAll } from "./tmux.ts";

const INTERVAL_MS = 1000;
/** How long the rest of an arrow key's code may take. */
const ESCAPE_MS = 50;
/** From this age on, a list is no longer as new as it looks. */
const STALE_MS = 3000;

const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const CLEAR = "\x1b[2J\x1b[H";

export type Key = "up" | "down" | "enter" | "soyer" | "refresh" | "close";

const KEYS: Record<string, Key> = {
  ...{ k: "up", "\x1b[A": "up", "\x1bOA": "up" },
  ...{ j: "down", "\x1b[B": "down", "\x1bOB": "down" },
  // A newline is what Enter gives before the terminal is set up.
  ...{ "\r": "enter", "\n": "enter" },
  s: "soyer",
  r: "refresh",
  ...{ q: "close", "\x03": "close", "\x1b": "close" },
};

/** Reads the keys in what the terminal sent. `rest` may be the start of a longer code. */
export function parseKeys(input: string): { keys: Key[]; rest: string } {
  const keys: Key[] = [];
  let at = 0;
  while (at < input.length) {
    let length = 1;
    if (input[at] === "\x1b") {
      const after = input.slice(at + 1);
      // Only a code that has all its parts: `[`, any parameters and a final letter, or `O` and one.
      const code = /^(?:\[[0-?]*[ -/]*[@-~]|O.)/.exec(after);
      if (code) length += code[0].length;
      else if (/^(?:\[[0-?]*[ -/]*|O)?$/.test(after)) break;
    }
    const key = KEYS[input.slice(at, at + length)];
    if (key) keys.push(key);
    at += length;
  }
  return { keys, rest: input.slice(at) };
}

/** What one look at tmux found. */
interface Look {
  root: string;
  cooks: BoardCook[];
  soyer: SoyerPlace;
  at: number;
}

/**
 * Shows the cooks of the board in a tmux session, and takes the client that opened it to the one
 * that the user chooses. tmux runs this in a popup. Returns when that has to close.
 */
export async function popup(client: string, sessionId: string): Promise<void> {
  const { stdin, stdout } = process;
  if (!client || !sessionId || !stdin.isTTY)
    throw new Error("the list of cooks opens in a tmux popup, with prefix S in Soyer's session");

  let look: Look | undefined;
  let rows: BoardRow[] = [];
  let cursor: string | undefined;
  let scroll = 0;
  /** Undefined until the plan has been read, and if it cannot be. */
  let progress: Progress | undefined;
  /** Why it cannot be. */
  let unreadable: string | undefined;
  let updating = false;
  /** Whether the user has pressed a key, and may have moved the cursor. */
  let touched = false;
  const updates = new AbortController();
  let message: string | undefined;
  let drawn = "";
  const closed = Promise.withResolvers<void>();
  const close = () => closed.resolve();

  const planSection = ({ root, cooks }: Look): PlanSection | undefined => {
    if (!progress) return unreadable === undefined ? undefined : { problems: [unreadable] };
    // From the files each time, because a cook may have stopped and had its check since.
    const results = readResults(root, progress.efforts, progress.results);
    const plan = planView({ ...progress, root, results, cooks });
    return { plan, checking: updating, problems: progress.problems };
  };

  const draw = () => {
    if (!look) return;
    const next = boardRows(look.cooks, Date.now() / 1000, planSection(look), look.soyer);
    cursor = keepCursor(rows, next, cursor);
    rows = next;
    const { needs, running } = counts(look.cooks);
    const old = Date.now() - look.at;
    const stale = `tmux does not answer. This list is ${Math.round(old / 1000)}s old`;
    const size = { width: stdout.columns, height: stdout.rows };
    const view = {
      title: `Soyer: ${progress?.project ?? basename(look.root)}`,
      counts: `${needs} need you · ${running} running`,
      rows,
      message: message ?? (old > STALE_MS ? stale : undefined),
    };
    const lines = renderBoard(view, size, cursor, scroll).map(
      // Clearing the rest of a full line would take its last character.
      (line, index) =>
        `\x1b[${index + 1};1H${line}${Bun.stringWidth(line) < size.width ? "\x1b[K" : ""}`,
    );
    const frame = lines.join("");
    if (frame === drawn) return;
    stdout.write(frame);
    drawn = frame;
  };

  /** Looks at tmux again. Throws only if there is nothing to show any more. */
  const refresh = async () => {
    const at = Date.now();
    let found: Awaited<ReturnType<typeof see>>;
    try {
      found = await see(sessionId);
    } catch (error) {
      if (!look) throw error;
      // tmux may only be busy, so the last list stays, with its age.
      return;
    }
    if (!found || (look && found.root !== look.root))
      throw new Error("Soyer has left this tmux session");
    if (!found.clients.includes(client)) return close();
    look = { ...found, at };
  };

  /** Reads the plan, shows it, and brings it up to date. Does nothing while that is going on. */
  const update = async (again: boolean) => {
    if (updating || !look) return;
    updating = true;
    const { root } = look;
    const first = !progress;
    const waiting: string[] = [];
    try {
      progress = await readProgress(root, progress?.results);
      unreadable = undefined;
      // The plan has another order than the cooks by themselves.
      if (first && !touched) cursor = undefined;
      draw();
      await refreshProgress(root, progress, {
        again,
        signal: updates.signal,
        changed: draw,
        busy(effort) {
          if (!again) return;
          waiting.push(effort);
          message = `Not checked while a cook may be working there: ${waiting.join(", ")}`;
          draw();
        },
      });
    } catch (error) {
      progress = undefined;
      const reason = error instanceof Error ? error.message : String(error);
      // Short, because the end of a long line is cut off.
      unreadable = `The plan cannot be read: ${reason.replaceAll(`${root}/`, "")}`;
    } finally {
      updating = false;
      draw();
    }
  };

  const go = async () => {
    if (!cursor) return;
    if (!seesCursor(rows, stdout.rows, { cursor, scroll })) {
      scroll = 0;
      return;
    }
    await goTo(cursor);
  };

  const goTo = async (pane: string) => {
    message = (await jump(client, sessionId, pane)) ?? undefined;
    if (message === undefined) close();
  };

  const goToSoyer = async () => {
    if (!look) return;
    const { pane, running } = look.soyer;
    if (pane !== undefined && running) await goTo(pane);
    else message = "Soyer has exited";
  };

  const press = async (key: Key) => {
    message = undefined;
    touched = true;
    if (key === "enter") await go();
    else if (key === "soyer") await goToSoyer();
    // Not awaited, because the other keys have to go on working.
    else if (key === "refresh") void update(true).catch(closed.reject);
    else ({ cursor, scroll } = move(rows, stdout.rows, { cursor, scroll }, key === "up" ? -1 : 1));
    draw();
  };

  const restore = takeTerminal(close, (key) => {
    if (key === "close") close();
    // In turn, and not before there is a list.
    else queue = queue.then(() => press(key)).catch(closed.reject);
  });
  const redraw = () => {
    drawn = "";
    stdout.write(CLEAR);
    draw();
  };
  let queue: Promise<void> = refresh().then(draw);
  queue.catch(closed.reject);
  stdout.on("resize", redraw);

  let looking = false;
  const timer = setInterval(() => {
    draw();
    if (looking || !look) return;
    looking = true;
    refresh()
      .then(draw, closed.reject)
      .finally(() => (looking = false));
  }, INTERVAL_MS);
  // Not before the first list, because this runs git.
  void queue.then(() => update(false)).catch(closed.reject);

  try {
    await closed.promise;
  } finally {
    updates.abort();
    clearInterval(timer);
    stdout.off("resize", redraw);
    look = undefined;
    restore();
  }
}

/** Reads what the popup shows. Null if the session has no board. */
async function see(sessionId: string): Promise<(Omit<Look, "at"> & { clients: string[] }) | null> {
  const [found, panes, clients] = await Promise.all([boards(), listPanes(), listClients()]);
  const root = found.get(sessionId);
  if (root === undefined) return null;
  return {
    root,
    cooks: boardCooks(root, sessionId, panes, Date.now() / 1000),
    soyer: soyerOf(root, panes),
    clients: clients.map(({ name }) => name),
  };
}

/** Takes a client to a pane, and returns what to tell the user if that did not work. */
async function jump(client: string, sessionId: string, id: string): Promise<string | null> {
  try {
    const places = (await listPanes()).filter((pane) => pane.id === id);
    // A window may be linked into several sessions. Stay in this one if possible.
    const pane = places.find((place) => place.sessionId === sessionId) ?? places[0];
    if (!pane) return "That pane is gone";
    const { need } = cookStatus(pane, Date.now() / 1000);
    await tmuxAll(
      ["switch-client", "-c", client, "-t", `${pane.sessionId}:${pane.windowId}.${id}`],
      // tmux stops at the first command that fails, so only a pane that is in view gets this.
      ...(need ? tagCommands(id, { seen: seenKey(need) }) : []),
    );
    return null;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // The next look closes the popup if it is the client that is gone.
    return /can't find (pane|window|session)/.test(reason) ? "That pane is gone" : reason;
  }
}

/** Sets the terminal up for a program that fills it. Returns how to give it back. */
function takeTerminal(close: () => void, press: (key: Key) => void): () => void {
  const { stdin, stdout } = process;
  let rest = "";
  let timer: NodeJS.Timeout | undefined;
  const read = (data: Buffer) => {
    clearTimeout(timer);
    const parsed = parseKeys(rest + data.toString("latin1"));
    rest = parsed.rest;
    parsed.keys.forEach(press);
    if (rest) timer = setTimeout(() => press("close"), ESCAPE_MS);
  };
  const signals = ["SIGHUP", "SIGTERM", "SIGINT"] as const;

  stdin.setRawMode(true);
  stdin.on("data", read);
  for (const stream of [stdin, stdout]) stream.on("error", close);
  stdin.on("end", close);
  for (const signal of signals) process.on(signal, close);
  stdout.write(HIDE_CURSOR + CLEAR);
  return () => {
    clearTimeout(timer);
    stdin.off("data", read);
    stdin.setRawMode(false);
    // Otherwise bun would go on waiting for keys.
    stdin.pause();
    for (const signal of signals) process.off(signal, close);
    stdout.write(CLEAR + SHOW_CURSOR);
  };
}
