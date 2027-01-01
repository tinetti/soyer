import { boardCooks, counts, markSeen } from "./board.ts";
import { boards } from "./board-setup.ts";
import { listClients, listPanes } from "./tmux.ts";

const INTERVAL_MS = 1000;

/** The counts as tmux draws them. Both always show, so that a quiet line is not a missing one. */
export function renderCounts({ needs, running }: { needs: number; running: number }): string {
  const number = needs > 0 ? `#[fg=yellow,bold]${needs}#[default]` : "0";
  return `${number} need you · ${running} running`;
}

/**
 * Prints the counts of the board in a tmux session whenever they change. tmux runs this for the
 * status line of each client, shows its last line, and ends it when the client detaches.
 */
export async function count(
  sessionId: string,
  print: (line: string) => Promise<unknown>,
): Promise<void> {
  // The tmux server may have another PATH than a shell. Without this, nothing at all would show.
  if (!Bun.which("tmux")) throw new Error("tmux is not on the PATH of the tmux server");
  const parent = process.ppid;
  let root: string | undefined;
  let last = "";
  let printed = 0;
  // Another parent means that tmux is gone.
  while (parent !== 1 && process.ppid === parent) {
    const line = await look(sessionId, root).catch(() => null);
    if (line === "gone") return;
    if (line !== null) {
      root = line.root;
      // tmux does not draw a line that comes in the second in which it started the command, so the
      // first one is printed twice. Later ones are always more than a second apart.
      if (line.text !== last || printed < 2) {
        try {
          await print(line.text);
        } catch {
          return;
        }
        last = line.text;
        printed++;
      }
    }
    await Bun.sleep(INTERVAL_MS);
  }
}

/** Notes what is in view and then counts, so that what the user is looking at is never counted. */
async function look(
  sessionId: string,
  before: string | undefined,
): Promise<{ root: string; text: string } | "gone"> {
  const [found, panes, clients] = await Promise.all([boards(), listPanes(), listClients()]);
  const root = found.get(sessionId);
  if (root === undefined || (before !== undefined && root !== before)) return "gone";
  const cooks = boardCooks(root, sessionId, panes, Date.now() / 1000);
  return { root, text: renderCounts(counts(await markSeen(cooks, clients))) };
}
