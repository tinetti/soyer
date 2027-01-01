import { BOARD_COMMAND } from "./render.ts";
import { quote } from "./shell.ts";
import { list, tmux, tmuxAll } from "./tmux.ts";

/** What Soyer adds to a status line. It is always the same, so that it can be recognized. */
const SEGMENT = " #(#{@soyer_board_command} count '#{session_id}' || echo 'Soyer: count stopped')";
/** How much longer the right side of the status line may be with the count. */
const SEGMENT_ROOM = 40;

const KEY = "S";
/**
 * What the key does. It is the same for every Soyer on the server, because the command comes from
 * the session. `sh -c` is there to print why the command cannot start, and the second -E to keep
 * that on screen. When the popup has failed, run-shell would show its own command too, over the
 * user's pane, so it only does that if tmux itself is missing.
 */
const BINDING =
  "if-shell -F '#{@soyer_board_root}' " +
  `{ run-shell -b "tmux display-popup -c '#{client_name}' -d / -EE -w 80% -h 80% ` +
  `sh -c 'exec \\"\\$@\\"' sh #{@soyer_board_command} board '#{client_name}' '#{session_id}' ` +
  `|| command -v tmux >/dev/null" } ` +
  '{ display-message "Soyer is not running in this tmux session" }';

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
 * Adds the count to the tmux session of Soyer's pane, takes it away from any other that has the same
 * project's, and binds the key of the popup. Returns warnings and never throws, because Soyer works without the count.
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
        "the count of cooks cannot be seen, and its popup does not open, because tmux's status line " +
          "is off in this session. To change that, turn `status` on and run /soyer:soyer again",
      ];
    await tmuxAll(
      set(id, "@soyer_board_root", root),
      set(id, "@soyer_board_command", BOARD_COMMAND),
      set(id, "@soyer_board_right", right),
      set(id, "@soyer_board_length", length),
      set(id, "status-right", (right ?? globalRight) + SEGMENT),
      set(id, "status-right-length", String(Number(length ?? globalLength) + SEGMENT_ROOM)),
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    return [`the count of cooks could not be added to the status line: ${reason}`];
  }
  return bindKey();
}

/** Binds the popup's key, unless the user has it for something else. */
async function bindKey(): Promise<string[]> {
  try {
    const keys = await list("list-keys", "-T", "prefix");
    const ours = (line: string) => line.includes("@soyer_board_root");
    const bound = keys.find((line) => new RegExp(`^bind-key .*?-T prefix +${KEY} `).test(line));
    if (!bound || ours(bound)) await tmux("bind-key", "-T", "prefix", KEY, BINDING);
    // The user may have bound another key as this told them to.
    else if (!keys.some(ours))
      return [
        `prefix ${KEY} does something else in tmux, so it does not open the list of cooks. To open ` +
          `it with another key, such as prefix B, run this, or add it to the tmux config file ` +
          `without the word tmux: tmux bind-key -T prefix B ${quote(BINDING)}`,
      ];
    return [];
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    return [`prefix ${KEY} could not be set to open the list of cooks: ${reason}`];
  }
}

/**
 * Gives a tmux session the status line back that it had without the board. The key stays, because
 * another Soyer may use it.
 */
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
