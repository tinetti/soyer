import type { BoardCook } from "./board.ts";
import { byPlace } from "./cooks.ts";
import { isLead } from "./tmux.ts";

export interface BoardRow {
  /** The pane that Enter goes to. The cursor passes over a row without one. */
  pane?: string;
  text: string;
  /** Shown at the right edge, and not cut off with a long text. */
  age?: string;
  heading?: boolean;
}

export interface BoardView {
  title: string;
  /** Shown at the right of the title, if there is room. */
  counts?: string;
  rows: BoardRow[];
  /** Shown in place of the keys. */
  message?: string;
}

const HELP = "Enter go to pane   Esc close";
/** How wide the name of a cook may be, and the leg in it. */
const NAME_WIDTH = 36;
const LEG_WIDTH = 18;
/** From this height on, there is an empty line below the title and above the keys. */
const ROOMY_HEIGHT = 8;

/** How long ago a time was, both in seconds since 1970. Empty if the time is not known. */
export function age(since: number, now: number): string {
  if (!(since > 0)) return "";
  const minutes = Math.floor((now - since) / 60);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

/** Lists every cook once: first those that need the user, then the others by where they belong. */
export function boardRows(cooks: BoardCook[], now: number): BoardRow[] {
  if (cooks.length === 0) return [{ text: "There are no cooks." }, { text: "Plan: /soyer:status" }];

  const named = cooks.map((cook) => ({ ...cook, name: nameOf(cook) }));
  const column = Math.max(...named.map(({ name }) => Bun.stringWidth(name)));
  const row = ({ pane, name, status: { text, need } }: (typeof named)[number]): BoardRow => ({
    pane: pane.id,
    text:
      `${need ? (need.seen ? "·" : "!") : " "} ${pad(name, column)}   ` +
      `${text}${need?.seen ? " · seen" : ""}`,
    age: need && age(need.since, now),
  });

  const needy = named
    .filter(({ status }) => status.need)
    .sort(
      ({ status: { need: a } }, { status: { need: b } }) =>
        Number(a!.seen) - Number(b!.seen) || (a!.since || 0) - (b!.since || 0),
    );
  const others = named.filter(({ status }) => !status.need);
  const launched = others
    .filter(({ kind }) => kind !== "hand")
    .sort((a, b) => byPlace(placeOf(a), placeOf(b)));
  const byHand = others.filter(({ kind }) => kind === "hand");
  return (
    [
      ["NEEDS YOU", needy],
      ["COOKS", launched],
      ["OPENED BY HAND", byHand],
    ] as const
  )
    .filter(([, section]) => section.length > 0)
    .flatMap(([heading, section], index) => [
      ...(index > 0 ? [{ text: "" }] : []),
      { text: heading, heading: true },
      ...section.map(row),
    ]);
}

const placeOf = ({ pane }: BoardCook) => ({
  effort: pane.effort,
  lead: isLead(pane),
  number: pane.number,
});

function nameOf({ pane, kind }: BoardCook): string {
  if (kind === "hand") return cut(`window ${clean(pane.window)}`, NAME_WIDTH);
  const leg = kind === "lead" ? "lead" : cut(clean(`${pane.number} ${pane.leg}`), LEG_WIDTH);
  // The leg stays whole, because it tells the cooks of one effort apart.
  return `${cut(clean(pane.effort), NAME_WIDTH - 3 - Bun.stringWidth(leg))} / ${leg}`;
}

/** Draws exactly `height` lines, none wider than `width`. */
export function renderBoard(
  { title, counts = "", rows, message }: BoardView,
  { width, height }: { width: number; height: number },
  cursor: string | undefined,
): string[] {
  const top = [spread(clean(title), counts, width)];
  const bottom = [cut(clean(message ?? HELP), width)];
  if (height >= ROOMY_HEIGHT) {
    top.push("");
    bottom.unshift("");
  }
  const room = Math.max(0, height - top.length - bottom.length);
  const at = rows.findIndex(({ pane }) => pane !== undefined && pane === cursor);
  const first = Math.max(0, Math.min(at - Math.floor(room / 2), rows.length - room));
  const list = rows.slice(first, first + room).map((row, index) => {
    if (row.heading) return bold(cut(row.text, width));
    if (row.pane === undefined) return cut(row.text, width);
    const chosen = first + index === at;
    const line = spread(`${chosen ? ">" : " "} ${row.text}`, row.age ?? "", width);
    return chosen ? reverse(line) : line;
  });
  while (list.length < room) list.push("");
  return [...top, ...list, ...bottom].slice(0, height);
}

/** Puts one text at the left and one at the right, which goes first if there is no room. */
function spread(left: string, right: string, width: number): string {
  const room = width - Bun.stringWidth(right) - 2;
  if (right === "" || room < 8) return cut(left, width);
  return `${pad(cut(left, room), room)}  ${right}`;
}

const bold = (text: string) => `\x1b[1m${text}\x1b[22m`;
const reverse = (text: string) => `\x1b[7m${text}\x1b[27m`;

/** Names come from outside, and a terminal would obey what is in them. */
const clean = (text: string) => text.replace(/\p{Cc}/gu, "");

const pad = (text: string, width: number) =>
  text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));

const characters = new Intl.Segmenter();

/** Cuts a text to what fits in a number of columns. */
function cut(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) return text;
  let kept = "";
  for (const { segment } of characters.segment(text)) {
    if (Bun.stringWidth(kept + segment) > width - 1) break;
    kept += segment;
  }
  return width > 0 ? `${kept}…` : "";
}

const panesOf = (rows: BoardRow[]) =>
  rows.flatMap(({ pane }) => (pane === undefined ? [] : [pane]));

/** The pane that is a number of cooks further, or the last one in that direction. */
export function moveCursor(
  rows: BoardRow[],
  cursor: string | undefined,
  by: number,
): string | undefined {
  const panes = panesOf(rows);
  const to = panes.findIndex((pane) => pane === cursor) + by;
  return panes[Math.max(0, Math.min(to, panes.length - 1))];
}

/** Where the cursor belongs in a new list: at the same pane, or else near where that was. */
export function keepCursor(
  before: BoardRow[],
  after: BoardRow[],
  cursor: string | undefined,
): string | undefined {
  const panes = panesOf(after);
  if (cursor !== undefined && panes.includes(cursor)) return cursor;
  const was = panesOf(before).findIndex((pane) => pane === cursor);
  return panes[Math.max(0, Math.min(was, panes.length - 1))];
}
