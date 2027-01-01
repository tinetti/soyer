import { type BoardCook, REASONS, type SoyerPlace } from "./board.ts";
import { byPlace } from "./cooks.ts";
import { cooksIn, type LegState, oldest, type PlanEffort, type PlanLeg } from "./plan.ts";
import { isLead } from "./tmux.ts";

export interface BoardRow {
  /** The pane that Enter goes to. The cursor passes over a row without one. */
  pane?: string;
  text: string;
  /** Shown at the right edge, and not cut off with a long text. */
  age?: string;
  heading?: boolean;
  /** Whether the cursor starts here, rather than at the first row that it can reach. */
  start?: boolean;
}

export interface BoardView {
  title: string;
  /** Shown at the right of the title, if there is room. */
  counts?: string;
  rows: BoardRow[];
  /** Shown in place of the keys. */
  message?: string;
}

const HELP = "Enter go to pane   s Soyer   r refresh   Esc close";
/** The same for a popup that is too narrow for that. */
const SHORT_HELP = "Enter  s Soyer  r refresh  Esc";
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

/** What the board shows of the plan. */
export interface PlanSection {
  /** Undefined if the plan cannot be read. Then the cooks are listed by themselves. */
  plan?: PlanEffort[];
  checking?: boolean;
  /** Why something is missing or out of date. */
  problems?: Iterable<string>;
}

/** A row before it is known how wide the column of names has to be. */
interface Entry extends Pick<BoardRow, "pane" | "age" | "start"> {
  name: string;
  text: string;
}

/**
 * Lists Soyer, the cooks that need the user, then the plan with its cooks, then all others. Each
 * pane has one row that the cursor can reach.
 */
export function boardRows(
  cooks: BoardCook[],
  now: number,
  section?: PlanSection,
  soyer?: SoyerPlace,
): BoardRow[] {
  const { plan, checking = false, problems = [] } = section ?? {};
  const needy = cooks
    .filter(({ status }) => status.need)
    .sort(
      ({ status: { need: a } }, { status: { need: b } }) =>
        Number(a!.seen) - Number(b!.seen) || (a!.since || 0) - (b!.since || 0),
    );
  const planned = new Set(cooksIn(plan ?? []));
  const others = cooks.filter((cook) => !cook.status.need && !planned.has(cook));
  const launched = others
    .filter(({ kind }) => kind !== "hand")
    .sort((a, b) => byPlace(placeOf(a), placeOf(b)));
  const byHand = others.filter(({ kind }) => kind === "hand");

  const cookEntry = (cook: BoardCook): Entry => {
    const { need } = cook.status;
    return {
      pane: cook.pane.id,
      name: `${need ? (need.seen ? "·" : "!") : " "} ${nameOf(cook)}`,
      text: wordsOf(cook),
      age: need && age(need.since, now),
    };
  };
  const at = plan && oldest(plan);
  const checked = at === undefined ? "" : age(at / 1000, now);
  const notes = [...problems].map((problem) => ({ text: `  ${clean(problem)}` }));
  if (plan?.length === 0) notes.push({ text: "  The plan has no efforts yet" });
  const noCooks = [{ text: "There are no cooks." }, { text: "Plan: /soyer:status" }];

  const sections: { heading?: string; age?: string; notes?: BoardRow[]; entries: Entry[] }[] = [
    { entries: soyer ? [soyerEntry(soyer, cooks)] : [] },
    { notes: !plan && cooks.length === 0 ? noCooks : [], entries: [] },
    {
      heading: "NEEDS YOU",
      entries: needy.map((cook, index) => ({
        ...cookEntry(cook),
        ...(index === 0 && calls(cook) && { start: true }),
      })),
    },
    {
      heading: "PLAN",
      age: checking ? "checking…" : checked && `checked ${checked} ago`,
      notes,
      entries: (plan ?? []).flatMap(effortEntries),
    },
    { heading: plan ? "OTHER COOKS" : "COOKS", entries: launched.map(cookEntry) },
    { heading: "OPENED BY HAND", entries: byHand.map(cookEntry) },
  ];
  const column = Math.max(
    0,
    ...sections.flatMap(({ entries }) => entries.map(({ name }) => Bun.stringWidth(name))),
  );
  const row = ({ name, text, ...rest }: Entry): BoardRow => {
    const line = text ? `${pad(name, column)}   ${text}` : name;
    // The cursor's place, which renderBoard() leaves only for rows that it can reach.
    return { ...rest, text: rest.pane === undefined ? `  ${line}` : line };
  };
  const shown = sections
    .filter(({ entries, notes = [] }) => entries.length + notes.length > 0)
    .map(({ heading, age, notes = [], entries }): BoardRow[] => [
      ...(heading ? [{ text: heading, heading: true, ...(age && { age }) }] : []),
      ...notes,
      ...entries.map(row),
    ]);
  return shown.flatMap((rows, index) => (index > 0 ? [{ text: "" }, ...rows] : rows));
}

function soyerEntry({ pane, running }: SoyerPlace, cooks: BoardCook[]): Entry {
  // Once Soyer has exited, a session opened by hand may run in its pane, and has its own row.
  const taken = cooks.some((cook) => cook.pane.id === pane);
  return { ...(!taken && { pane }), name: "Soyer", text: running ? "" : "exited" };
}

const wordsOf = ({ status: { text, need } }: BoardCook) => `${text}${need?.seen ? " · seen" : ""}`;

/** One that needs the user has its own row above, and the cursor must find each pane once. */
const paneOf = (cook: BoardCook | undefined) =>
  cook && !cook.status.need ? { pane: cook.pane.id } : {};
const calls = (cook: BoardCook | undefined) => cook?.status.need?.seen === false;

const MARKS: Record<LegState, string> = { done: "✓", current: "▸", "to-come": "○", unknown: "?" };

function effortEntries(effort: PlanEffort): Entry[] {
  const { id, phase, lead, legs } = effort;
  const mark = phase === "merged" ? "✓ " : calls(lead) ? "! " : "";
  return [
    {
      ...paneOf(lead),
      name: `${mark}${cut(clean(id), NAME_WIDTH)}`,
      text: [progressOf(effort), ...(lead ? [`lead ${wordsOf(lead)}`] : [])].join(" · "),
    },
    ...legs.map((leg) => ({
      ...paneOf(leg.cook),
      name: `  ${markOf(leg)} ${cut(clean(`${leg.number} ${leg.title}`), NAME_WIDTH)}`,
      text: legWords(leg),
    })),
  ];
}

function progressOf({ phase, pr }: PlanEffort): string {
  if (phase === "not-started") return "not started";
  const about =
    typeof pr === "object"
      ? `PR #${pr.number} ${pr.state.toLowerCase()}`
      : pr === "none"
        ? "no PR"
        : "PR unknown";
  return phase === "worktree-missing" ? `no worktree · ${about}` : about;
}

function markOf({ state, cook }: PlanLeg): string {
  if (calls(cook)) return "!";
  // Nothing is checked while a cook works, so its leg is the current one as far as anybody knows.
  return MARKS[state === "unknown" && cook?.status.kind === "running" ? "current" : state];
}

/** What a leg's cook is doing. If that is nothing, its saved result says why it is not done. */
function legWords({ state, result, cook }: PlanLeg): string {
  const words = cook ? [wordsOf(cook)] : [];
  if (!cook || cook.status.kind === "quiet") {
    if (result) words.push(REASONS[result === "fail" ? "check-failed" : "check-slow"]);
    else if (state === "unknown") words.push("not checked yet");
  }
  return words.join(" · ");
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

/** Where the user is in the list. */
export interface Position {
  /** The pane that Enter goes to. */
  cursor?: string;
  /** How many rows the list is away from where it shows the cursor best. */
  scroll: number;
}

const isRoomy = (height: number) => height >= ROOMY_HEIGHT;
/** How many rows fit between the title and the keys. */
const roomIn = (height: number) => Math.max(0, height - (isRoomy(height) ? 4 : 2));

/** The rows that are in view: from `first` up to `end`. `scroll` is kept within the list. */
function viewOf(rows: BoardRow[], height: number, { cursor, scroll }: Position) {
  const room = roomIn(height);
  const at = rows.findIndex(({ pane }) => pane !== undefined && pane === cursor);
  const last = Math.max(0, rows.length - room);
  const within = (first: number) => Math.max(0, Math.min(first, last));
  const best = within(at - Math.floor(room / 2));
  const first = within(best + scroll);
  return { at, first, end: first + room, scroll: first - best };
}

/** Whether the cursor is in view, so that Enter does not go to a pane that nobody sees chosen. */
export function seesCursor(rows: BoardRow[], height: number, position: Position): boolean {
  const { at, first, end } = viewOf(rows, height, position);
  return at >= first && at < end;
}

/**
 * Moves the cursor up (-1) or down (1) to the next cook in view. If there is none, the list scrolls
 * by half of what fits, so that every row can be read, however far apart the cooks are.
 */
export function move(rows: BoardRow[], height: number, position: Position, by: 1 | -1): Position {
  const { at, first, end, scroll } = viewOf(rows, height, position);
  const next = rows
    .map(({ pane }, index) => ({ pane, index }))
    .filter(
      ({ pane, index }) =>
        pane !== undefined && index >= first && index < end && (index - at) * by > 0,
    )
    .at(by > 0 ? 0 : -1);
  if (next) return { cursor: next.pane, scroll: 0 };
  const moved = { ...position, scroll: scroll + by * Math.max(1, Math.floor((end - first) / 2)) };
  return { ...moved, scroll: viewOf(rows, height, moved).scroll };
}

/** Draws exactly `height` lines, none wider than `width`. */
export function renderBoard(
  { title, counts = "", rows, message }: BoardView,
  { width, height }: { width: number; height: number },
  cursor: string | undefined,
  scroll = 0,
): string[] {
  const top = [spread(clean(title), counts, width)];
  const help = Bun.stringWidth(HELP) <= width ? HELP : SHORT_HELP;
  const bottom = [cut(clean(message ?? help), width)];
  if (isRoomy(height)) {
    top.push("");
    bottom.unshift("");
  }
  const { at, first, end } = viewOf(rows, height, { cursor, scroll });
  const list = rows.slice(first, end).map((row, index) => {
    if (row.heading) return bold(spread(row.text, row.age ?? "", width));
    if (row.pane === undefined) return cut(row.text, width);
    const chosen = first + index === at;
    const line = spread(`${chosen ? ">" : " "} ${row.text}`, row.age ?? "", width);
    return chosen ? reverse(line) : line;
  });
  while (list.length < end - first) list.push("");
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

/** Where the cursor belongs in a new list: at the same pane, or else near where that was. */
export function keepCursor(
  before: BoardRow[],
  after: BoardRow[],
  cursor: string | undefined,
): string | undefined {
  const panes = panesOf(after);
  if (cursor === undefined) return after.find(({ start }) => start)?.pane ?? panes[0];
  if (panes.includes(cursor)) return cursor;
  const was = panesOf(before).findIndex((pane) => pane === cursor);
  return panes[Math.max(0, Math.min(was, panes.length - 1))];
}
