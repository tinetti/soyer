import { BOARD_COMMAND } from "./render.ts";
import { list, tmuxAll } from "./tmux.ts";

/** What Soyer adds to a status line. It is always the same, so that it can be recognized. */
const SEGMENT = " #(#{@soyer_board_command} count '#{session_id}' || echo 'Soyer: count stopped')";
/** How much longer the right side of the status line may be with the count. */
const SEGMENT_ROOM = 40;

/** The tmux command that lists the sessions, each with the project of its board. */
const LIST_SESSIONS = ["list-sessions", "-F", "#{session_id}\t#{@soyer_board_root}"];

/** The project of each tmux session that has a board, by session id. */
export const boards = async () => parseBoards(await list(...LIST_SESSIONS));

const parseBoards = (lines: string[]) =>
  new Map(
    lines.flatMap((line): [string, string][] => {
      const [id = "", root = ""] = line.split("\t");
      return root ? [[id, root]] : [];
    }),
  );

/**
 * Adds the count to the tmux session of Soyer's pane, and takes it away from any other that has the
 * same project's. Returns warnings and never throws, because Soyer works without the count.
 */
export async function setUpBoard(orchestratorPane: string, root: string): Promise<string[]> {
  try {
    const [id = "", ...sessions] = (
      await tmuxAll(
        ["display-message", "-p", "-t", orchestratorPane, "#{session_id}"],
        LIST_SESSIONS,
      )
    ).split("\n");
    if (!id) throw new Error(`tmux has no pane ${orchestratorPane}`);
    for (const [other, project] of parseBoards(sessions))
      if (project === root && other !== id) await removeBoard(other);

    const { right, length, status, globalRight, globalLength } = await read(id);
    if (status === "off")
      return [
        "the count of cooks cannot be seen, because tmux's status line is off in this session. " +
          "To see it, turn `status` on and run /soyer:soyer again",
      ];
    await tmuxAll(
      set(id, "@soyer_board_root", root),
      set(id, "@soyer_board_command", BOARD_COMMAND),
      set(id, "@soyer_board_right", right),
      set(id, "@soyer_board_length", length),
      set(id, "status-right", (right ?? globalRight) + SEGMENT),
      set(id, "status-right-length", String(Number(length ?? globalLength) + SEGMENT_ROOM)),
    );
    return [];
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    return [`the count of cooks could not be added to the status line: ${reason}`];
  }
}

/** Gives a tmux session the status line back that it had without the board. */
export async function removeBoard(sessionId: string): Promise<void> {
  try {
    const { right, length } = await read(sessionId);
    await tmuxAll(
      set(sessionId, "status-right", right),
      set(sessionId, "status-right-length", length),
      ...["root", "command", "right", "length"].map((name) =>
        set(sessionId, `@soyer_board_${name}`, undefined),
      ),
    );
  } catch (error) {
    // A session that has just been closed needs nothing.
    if ((await boards()).has(sessionId)) throw error;
  }
}

interface StatusLine {
  /** The values that the session had itself, apart from the board's. Undefined if it had none. */
  right?: string;
  length?: string;
  /** The value in force. */
  status: string;
  globalRight: string;
  globalLength: string;
}

/** Reads the options of a session's status line, all in one call to tmux. */
async function read(id: string): Promise<StatusLine> {
  const own = [
    ...["@soyer_board_root", "status-right", "@soyer_board_right"],
    ...["status-right-length", "@soyer_board_length"],
  ];
  const commands = [
    // Only the form with the name tells an empty value from none.
    ...own.map((name) => ["show-options", "-q", "-t", id, name]),
    ...own.map((name) => ["show-options", "-q", "-v", "-t", id, name]),
    ["show-options", "-A", "-v", "-t", id, "status"],
    ["show-options", "-g", "-v", "status-right"],
    ["show-options", "-g", "-v", "status-right-length"],
  ];
  const mark = "== soyer ==";
  const printed = (
    await tmuxAll(
      ...commands.flatMap((command) => [command, ["display-message", "-p", "-t", `${id}:`, mark]]),
    )
  )
    .split(`${mark}\n`)
    .map((text) => text.replace(/\n$/, ""));
  const value = (index: number) => printed[own.length + index] ?? "";
  const ownValue = (name: string) => {
    const index = own.indexOf(name);
    return printed[index] === "" ? undefined : value(index);
  };

  const right = ownValue("status-right");
  return {
    // The user may have given the session another one since.
    right: right?.endsWith(SEGMENT) ? ownValue("@soyer_board_right") : right,
    length: ownValue(
      ownValue("@soyer_board_root") === undefined ? "status-right-length" : "@soyer_board_length",
    ),
    status: value(own.length),
    globalRight: value(own.length + 1),
    globalLength: value(own.length + 2),
  };
}

const set = (id: string, name: string, to: string | undefined): string[] =>
  to === undefined ? ["set-option", "-u", "-t", id, name] : ["set-option", "-t", id, name, to];
