import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type BoardCook, type CookStatus, soyerOf } from "../src/board.ts";
import { processes } from "../src/processes.ts";
import { parseKeys } from "../src/popup.ts";
import {
  age,
  boardRows,
  type BoardRow,
  keepCursor,
  move,
  renderBoard,
} from "../src/render-board.ts";
import {
  type Client,
  closeAll,
  createFixture,
  effort,
  type Fixture,
  openOrchestrator,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";
import { pane } from "./helpers/pane.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const NOW = 1_000_000;
const HELP = "Enter go to pane   s Soyer   r refresh   Esc close";
const SHORT_HELP = "Enter  s Soyer  r refresh  Esc";

const waiting = (text: string, since: number, seen = false): CookStatus => ({
  kind: "needs",
  text,
  need: { code: "question", text, since, seen },
});
const working: CookStatus = { kind: "running", text: "working" };

const leg = (id: string, name: string, number: string, status = working): BoardCook => ({
  pane: pane(id, { root: "/r", effort: name, leg: "build", number }),
  kind: "leg",
  status,
});
const lead = (id: string, name: string, status = working): BoardCook => ({
  pane: pane(id, { root: "/r", effort: name, role: "lead" }),
  kind: "lead",
  status,
});
const hand = (id: string, window: string, status: CookStatus): BoardCook => ({
  pane: pane(id, { window }),
  kind: "hand",
  status,
});

const draw = (
  rows: BoardRow[],
  width: number,
  height: number,
  cursor?: string,
  view: { counts?: string; message?: string } = {},
) => renderBoard({ title: "Soyer: my-app", rows, ...view }, { width, height }, cursor);
const plain = (lines: string[]) => lines.map((line) => Bun.stripANSI(line).trimEnd());

describe("the list", () => {
  const cooks = [
    leg("%1", "feat-export", "1"),
    hand("%2", "notes", { kind: "quiet", text: "open" }),
    leg("%3", "fix-cache", "2", waiting("check failed", NOW - 720, true)),
    hand("%4", "editor", waiting("stopped", NOW - 60)),
    lead("%5", "feat-export", { kind: "quiet", text: "waiting for its legs" }),
    leg("%6", "feat-login", "3", waiting("asked a question", NOW - 240)),
    leg("%7", "feat-export", "10"),
  ];

  test("puts what needs the user first, and everything in its section once", () => {
    const view = { counts: "2 need you · 2 running" };
    expect(plain(draw(boardRows(cooks, NOW), 56, 19, "%6", view))).toEqual([
      "Soyer: my-app                     2 need you · 2 running",
      "",
      "NEEDS YOU",
      "> ! feat-login / 3 build     asked a question         4m",
      "  ! window editor            stopped                  1m",
      "  · fix-cache / 2 build      check failed · seen     12m",
      "",
      "COOKS",
      "    feat-export / lead       waiting for its legs",
      "    feat-export / 10 build   working",
      "    feat-export / 1 build    working",
      "",
      "OPENED BY HAND",
      "    window notes             open",
      "",
      "",
      "",
      "",
      HELP,
    ]);
  });

  test("leaves out sections that are empty", () => {
    const text = plain(draw(boardRows([cooks[0]!], NOW), 60, 12, "%1"));
    expect(text).toContain("COOKS");
    expect(text).not.toContain("NEEDS YOU");
    expect(text).not.toContain("OPENED BY HAND");
  });

  test("says so when there are no cooks", () => {
    const text = plain(draw(boardRows([], NOW), 24, 10)).join("\n");
    expect(text).toContain("no cooks");
    expect(text).toContain("/soyer:status");
  });

  test("keeps long efforts apart by their legs", () => {
    const name = "feat-" + "long-".repeat(12);
    const rows = boardRows([leg("%1", name, "1"), leg("%2", name, "2")], NOW);
    const text = plain(draw(rows, 60, 12, "%1")).join("\n");
    expect(text).toMatch(/… \/ 1 build +working/);
    expect(text).toMatch(/… \/ 2 build +working/);
  });
});

describe("Soyer's row", () => {
  const soyer = { pane: "%9", running: true };
  const quiet: CookStatus = { kind: "quiet", text: "done" };
  const start = (cooks: BoardCook[]) =>
    keepCursor([], boardRows(cooks, NOW, undefined, soyer), undefined);

  test("is above the cooks, and can be chosen", () => {
    const rows = boardRows([leg("%1", "feat-a", "1")], NOW, undefined, soyer);
    expect(plain(draw(rows, 56, 10, "%9")).slice(2, 6)).toEqual([
      "> Soyer",
      "",
      "COOKS",
      "    feat-a / 1 build   working",
    ]);
    expect(move(rows, 24, { cursor: "%1", scroll: 0 }, -1).cursor).toBe("%9");
    expect(move(rows, 24, { cursor: "%9", scroll: 0 }, 1).cursor).toBe("%1");
  });

  test("is there without any cooks too", () => {
    const text = plain(draw(boardRows([], NOW, undefined, soyer), 56, 12, "%9"));
    expect(text.slice(2, 5)).toEqual(["> Soyer", "", "There are no cooks."]);
  });

  test("says that Soyer has exited, whether or not its pane is still there", () => {
    const first = (pane?: string) =>
      plain(draw(boardRows([], NOW, undefined, { pane, running: false }), 56, 12, "%9"))[2];
    expect(first("%9")).toBe("> Soyer   exited");
    expect(first()).toBe("  Soyer   exited");
  });

  test("leaves its pane to a cook that runs there now", () => {
    const rows = boardRows([hand("%9", "w", quiet)], NOW, undefined, { ...soyer, running: false });
    expect(rows.filter((row) => row.pane === "%9")).toHaveLength(1);
    expect(plain(draw(rows, 56, 10, "%9"))[2]).toMatch(/^ {2}Soyer +exited$/);
  });

  test("has the cursor first only if nothing needs the user", () => {
    const old = leg("%1", "a", "1", waiting("asked", NOW - 240));
    const newer = leg("%2", "b", "1", waiting("asked", NOW - 60));
    const seen = leg("%3", "c", "1", waiting("asked", NOW - 900, true));
    expect(start([newer, seen, old])).toBe("%1");
    expect(start([leg("%4", "d", "1"), hand("%5", "w", quiet)])).toBe("%9");
    expect(start([seen])).toBe("%9");
    expect(start([])).toBe("%9");
  });

  test("scrolls with a long list, and can be reached from its end", () => {
    const cooks = Array.from({ length: 30 }, (_, i) => leg(`%${i + 10}`, `effort-${i}`, "1"));
    const rows = boardRows(cooks, NOW, undefined, soyer);
    const panes = rows.flatMap((row) => row.pane ?? []);
    let position = { cursor: panes.at(-1), scroll: 0 };
    const shown = () => plain(draw(rows, 30, 8, position.cursor)).join("\n");
    expect(shown()).not.toContain("  Soyer\n");
    // A press that finds no row in view scrolls instead, so this takes one more.
    for (let i = 0; i < panes.length; i++)
      position = { ...position, ...move(rows, 8, position, -1) };
    expect(position.cursor).toBe("%9");
    expect(shown()).toContain("\n> Soyer\n");
  });

  test("finds Soyer by its project, and sees when its claude has gone", () => {
    const own = { role: "orchestrator", root: "/r", orchestrator: String(process.pid) };
    const find = (values: Parameters<typeof pane>[1]) =>
      soyerOf("/r", [pane("%1"), pane("%2", { ...own, root: "/other" }), pane("%9", values)]);
    expect(find({ ...own, sessionId: "$7" })).toEqual(soyer);
    expect(find({ ...own, dead: true })).toEqual({ pane: "%9", running: false });
    // Its shell is still open.
    expect(find({ ...own, orchestrator: "99999999" })).toEqual({ pane: "%9", running: false });
    // ps could not tell which claude it was.
    expect(find({ ...own, orchestrator: "" })).toEqual(soyer);
    expect(find({})).toEqual({ running: false });
  });
});

test.each([
  [56, HELP],
  [50, HELP],
  [49, SHORT_HELP],
  [30, SHORT_HELP],
])("the keys are shown whole in %d columns", (width, help) => {
  expect(plain(draw([], width, 8)).at(-1)).toBe(help);
});

test("an age is short, and never negative or absurd", () => {
  const ages = [-5, 0, 59, 60, 3599, 3600, 86_399, 86_400, 300_000].map((s) => age(NOW - s, NOW));
  expect(ages).toEqual(["<1m", "<1m", "<1m", "1m", "59m", "1h", "23h", "1d", "3d"]);
  expect([age(0, NOW), age(NaN, NOW)]).toEqual(["", ""]);
});

describe("the frame", () => {
  const many = Array.from({ length: 60 }, (_, i) =>
    leg(`%${i}`, `effort-${String(i).padStart(2, "0")}`, "1", i < 20 ? waiting("x", i) : working),
  );
  const wide = [hand("%1", "日本語の窓".repeat(9) + "\x1b[31mred\x07", waiting("止", NOW - 60))];

  test.each([
    [80, 24],
    [100, 30],
    [30, 8],
    [24, 6],
    [23, 7],
    [9, 3],
    [5, 2],
    [1, 1],
  ])("is exactly as large as the terminal, %d by %d", (width, height) => {
    for (const cooks of [[], many.slice(0, 1), many, wide]) {
      const rows = boardRows(cooks, NOW);
      for (const cursor of [undefined, rows.find((row) => row.pane)?.pane, rows.at(-1)?.pane]) {
        const lines = draw(rows, width, height, cursor, { counts: "60 need you · 0 running" });
        expect(lines).toHaveLength(height);
        for (const line of lines) {
          expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
          expect(Bun.stripANSI(line)).not.toMatch(/\p{Cc}/u);
        }
      }
    }
  });

  test("keeps the cursor, the title and the keys in view while the list scrolls", () => {
    const rows = boardRows(many, NOW);
    for (const { pane: id } of rows.filter((row) => row.pane)) {
      const lines = plain(draw(rows, 80, 24, id));
      expect(lines[0]).toBe("Soyer: my-app");
      expect(lines.at(-1)).toBe(HELP);
      const name = rows.find((row) => row.pane === id)!.text.slice(2, 11);
      expect(lines.filter((line) => line.startsWith(">"))).toEqual([expect.stringContaining(name)]);
    }
    expect(plain(draw(rows, 80, 24, rows.find((row) => row.pane)!.pane))[2]).toBe("NEEDS YOU");
  });

  test("shows a message in place of the keys", () => {
    const lines = plain(draw([], 80, 24, undefined, { message: "That pane is gone" }));
    expect(lines.at(-1)).toBe("That pane is gone");
  });
});

describe("the cursor", () => {
  const rows = (...ids: string[]): BoardRow[] => [
    { text: "COOKS", heading: true },
    ...ids.flatMap((id) => [{ text: id, pane: id }, { text: "" }]),
  ];

  test("moves over cooks only, and stops at the ends", () => {
    const list = rows("%1", "%2", "%3");
    const from = (cursor: string | undefined, by: 1 | -1, of = list) =>
      move(of, 24, { cursor, scroll: 0 }, by);
    expect(from("%1", 1)).toEqual({ cursor: "%2", scroll: 0 });
    expect(from("%3", 1)).toEqual({ cursor: "%3", scroll: 0 });
    expect(from("%1", -1)).toEqual({ cursor: "%1", scroll: 0 });
    expect(from(undefined, 1, rows())).toEqual({ cursor: undefined, scroll: 0 });
  });

  test("starts at the first cook, follows its pane and else stays near", () => {
    const before = rows("%1", "%2", "%3");
    expect(keepCursor([], before, undefined)).toBe("%1");
    expect(keepCursor(before, rows("%2", "%3", "%1"), "%1")).toBe("%1");
    expect(keepCursor(before, rows("%1", "%3"), "%2")).toBe("%3");
    expect(keepCursor(before, rows("%1", "%2"), "%3")).toBe("%2");
    expect(keepCursor(before, rows(), "%3")).toBeUndefined();
  });
});

test("keys are read from whole, joined and split input", () => {
  expect(parseKeys("\x1b[A\x1bOBkj\rrsq\x03")).toEqual({
    keys: ["up", "down", "up", "down", "enter", "refresh", "soyer", "close", "close"],
    rest: "",
  });
  // Typed before the terminal was set up.
  expect(parseKeys("\n").keys).toEqual(["enter"]);
  for (const rest of ["\x1b", "\x1b[", "\x1bO", "\x1b[1;"])
    expect(parseKeys(`j${rest}`)).toEqual({ keys: ["down"], rest });
  // Other keys do nothing, and none of their parts counts as one.
  expect(parseKeys("x\x1b[3~\x1bOq\x1b[1;5Cé")).toEqual({ keys: [], rest: "" });
  expect(parseKeys("\x1b\x1b")).toEqual({ keys: ["close"], rest: "\x1b" });
});

/** How soon the contract wants the first list to show. */
const FIRST_LIST_MS = 1000;

const showsOnScreen = (client: Client, text: string, timeoutMs = 5000) =>
  until(`the screen shows ${text}`, () => client.screen().includes(text), timeoutMs);
const closes = (client: Client) =>
  until("the popup has closed", () => !client.screen().includes(HELP), 5000);
const cursorAt = (client: Client, text: string) =>
  until(
    `the cursor is at ${text}`,
    () =>
      client
        .screen()
        .split("\n")
        .some((line) => line.includes("> ") && line.includes(text)),
    5000,
  );

async function openPopup(client: Client) {
  client.keys("C-b", "S");
  await showsOnScreen(client, HELP);
}

/** The pane that a client shows. */
const at = (fx: Fixture, client: Client) =>
  fx
    .tmux("list-clients", "-F", "#{client_name} #{pane_id}")
    .split("\n")
    .find((line) => line.startsWith(`${client.name} `))!
    .split(" ")[1]!;
const arrives = (fx: Fixture, client: Client, id: string) =>
  until(`the client shows ${id}`, () => at(fx, client) === id, 5000);

const nowS = () => Math.floor(Date.now() / 1000);

/** A cook that needs the user, without the time it takes to launch one. */
function addCook(fx: Fixture, id: string, tags: Record<string, string> = {}, cwd = fx.pane) {
  const made = fx.tmux(
    ...["new-window", "-d", "-P", "-F", "#{pane_id}", "-t"],
    ...[`${fx.tmux("display-message", "-p", "-t", cwd, "#{session_id}")}:`, "-n", id, "sh"],
  );
  const base = { root: fx.repo, effort: id, leg: "plan", number: "1", state: "attention" };
  fx.tag(made, { ...base, need: "question", since: String(nowS() - 240), ...tags });
  return made;
}

/** The popups that this fixture's tmux server runs. */
async function popups(client: Client): Promise<number[]> {
  const table = await processes();
  return [...table.values()]
    .filter(({ command }) => command.includes(` board ${client.name} $`))
    .map(({ pid }) => pid);
}

test("prefix S and Enter reach the first cook that needs the user", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const newer = addCook(fx, "feat-newer", { since: String(nowS() - 65) });
  const older = addCook(fx, "feat-older");
  // The user's own window is in a folder that has nothing to do with the project.
  fx.tmux("respawn-pane", "-k", "-t", fx.pane, "-c", "/", "sh");
  const client = fx.attachClient();
  await until("both are counted", () => client.statusLine().includes("2 need you"), 5000);

  const started = Date.now();
  client.keys("C-b", "S");
  await showsOnScreen(client, "asked a question");
  expect(Date.now() - started).toBeLessThan(FIRST_LIST_MS);
  await showsOnScreen(client, HELP);
  expect(client.screen()).toContain("2 need you · 0 running");
  await cursorAt(client, "feat-older / 1 plan");
  client.keys("Enter");
  await arrives(fx, client, older);
  await closes(client);
  expect(fx.option(older, "@soyer_seen")).toMatch(/^question:\d+$/);
  expect(fx.option(newer, "@soyer_seen")).toBe("");

  // The one that was visited comes last now.
  await openPopup(client);
  await cursorAt(client, "feat-newer / 1 plan");
  await showsOnScreen(client, "· seen");
  client.keys("Escape");
  await closes(client);
  expect(at(fx, client)).toBe(older);
  await until("the popups have exited", () => !client.screen().includes("NEEDS YOU"));
  expect(await popups(client)).toEqual([]);
});

test("the popup shows the project's own name once it has read the plan", async () => {
  const fx = createFixture();
  fx.writeContract({ project: "My App", efforts: [effort("feat/a")] });
  await openOrchestrator(fx);
  const client = fx.attachClient();
  client.keys("C-b", "S");
  await showsOnScreen(client, "Soyer: My App");
  expect(client.screen()).toMatch(/feat-a +PR unknown|feat-a +not started/);
  expect(client.screen()).not.toContain("There are no cooks");
  client.keys("C-c");
  await closes(client);
});

test("with nothing that needs the user, prefix S and Enter go to Soyer", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const cook = addCook(fx, "feat-a", { state: "working", need: "", since: "" });
  fx.tmux("select-window", "-t", cook);
  const client = fx.attachClient();
  await openPopup(client);
  // Reading the plan puts the rows in another order.
  await showsOnScreen(client, "OTHER COOKS");
  await cursorAt(client, "Soyer");
  expect(client.screen()).toContain("0 need you · 1 running");
  const counted = () => client.statusLine().includes("0 need you · 1 running");
  await until("the status line counts the same", counted, 5000);
  client.keys("Enter");
  await arrives(fx, client, soyer.pane);
  await closes(client);
});

test("s goes to Soyer from a cook far down, and into another tmux session", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  for (let i = 0; i < 30; i++) addCook(fx, `effort-${i}`, { since: String(nowS() - 5000 + i) });
  const client = fx.attachClient({ width: 40, height: 12 });
  client.keys("C-b", "S");
  await showsOnScreen(client, SHORT_HELP);
  client.keys(...Array<string>(29).fill("j"));
  await cursorAt(client, "effort-29 / 1 plan");
  client.keys("s");
  await arrives(fx, client, soyer.pane);

  fx.newSession("two");
  fx.tmux("select-window", "-t", fx.pane);
  fx.tmux("move-window", "-d", "-s", soyer.pane, "-t", "two:");
  client.keys("C-b", "S");
  await showsOnScreen(client, SHORT_HELP);
  client.keys("s");
  await arrives(fx, client, soyer.pane);
  await until("it is in the other session", () => client.statusLine().startsWith("[two]"), 5000);
});

test("once Soyer has exited, its row and s say so", async () => {
  const fx = createFixture();
  // Its pane stays open, with the shell that it was started from.
  const soyer = await openOrchestrator(fx, { shell: true });
  addCook(fx, "feat-a");
  const client = fx.attachClient();
  await openPopup(client);
  await fx.order(soyer.pane, "exit 0");
  await until("its row says so", () => /Soyer +exited/.test(client.screen()), 5000);
  client.keys("s");
  await showsOnScreen(client, "Soyer has exited");
  expect(at(fx, client)).toBe(fx.pane);
  client.keys("j");
  await showsOnScreen(client, HELP);

  fx.tmux("kill-pane", "-t", soyer.pane);
  await Bun.sleep(1500);
  expect(client.screen()).toMatch(/Soyer +exited/);
  client.keys("s");
  await showsOnScreen(client, "Soyer has exited");
  expect(at(fx, client)).toBe(fx.pane);
});

test("a jump reaches the same window, a zoomed one and another session", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const there = fx.newSession("two");
  const client = fx.attachClient();
  const inWindow = fx.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", fx.pane, "sh");
  const tags = { root: fx.repo, leg: "plan", number: "1", state: "attention", need: "question" };
  fx.tag(inWindow, { ...tags, effort: "a", since: String(nowS() - 400) });
  fx.tmux("resize-pane", "-Z", "-t", fx.pane);
  await openPopup(client);
  await cursorAt(client, "a / 1 plan");
  client.keys("Enter");
  await arrives(fx, client, inWindow);
  await closes(client);

  const remote = addCook(fx, "b", {}, there);
  await openPopup(client);
  await cursorAt(client, "b / 1 plan");
  client.keys("Enter");
  await arrives(fx, client, remote);
  await closes(client);
  expect(client.statusLine()).toStartWith("[two]");
});

test("a jump stays in the client's session if the pane is there too", async () => {
  const fx = createFixture();
  fx.newSession("two");
  await openOrchestrator(fx);
  const cook = addCook(fx, "feat-a");
  const window = fx.tmux("display-message", "-p", "-t", cook, "#{window_id}");
  fx.tmux("link-window", "-d", "-s", window, "-t", "two:");
  fx.tmux("select-window", "-t", `=two:${window}`);
  const client = fx.attachClient();
  await openPopup(client);
  client.keys("Enter");
  await arrives(fx, client, cook);
  await closes(client);
  expect(client.statusLine()).toStartWith("[0]");
});

test("only the client that opened the popup moves", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  await openOrchestrator(fx);
  const two = fx.newSession("two");
  await openOrchestrator(fx, { cwd: other, session: "two" });
  const cook = addCook(fx, "feat-a");
  const clients = [fx.attachClient(), fx.attachClient({ session: "two" })] as const;
  await openPopup(clients[0]);
  clients[0].keys("Enter");
  await arrives(fx, clients[0], cook);
  expect(at(fx, clients[1])).toBe(two);
});

test("the last of 60 cooks can be reached in a small terminal", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const ids = Array.from({ length: 60 }, (_, i) =>
    addCook(fx, `effort-${i}`, { since: String(nowS() - 50_000 + i * 60) }),
  );
  const client = fx.attachClient({ width: 80, height: 24 });
  await openPopup(client);
  client.keys(...Array<string>(30).fill("Down"), ...Array<string>(40).fill("j"));
  await cursorAt(client, "effort-59 / 1 plan");
  client.keys("Up");
  await cursorAt(client, "effort-58 / 1 plan");
  client.keys("j", "Enter");
  await arrives(fx, client, ids.at(-1)!);
});

test("the popup follows its cooks, and a refresh keeps how long one has waited", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const first = addCook(fx, "feat-a", { since: String(nowS() - 300) });
  const second = addCook(fx, "feat-b");
  const client = fx.attachClient();
  await openPopup(client);
  await cursorAt(client, "feat-a / 1 plan");
  await Bun.sleep(2500);
  expect(client.screen()).toMatch(/feat-a \/ 1 plan +asked a question +5m/);

  // It changes its section, and the cursor goes with it.
  fx.tag(first, { state: "working", need: "", since: "" });
  await showsOnScreen(client, "OTHER COOKS");
  await cursorAt(client, "feat-a / 1 plan");
  fx.tmux("kill-pane", "-t", first);
  await cursorAt(client, "feat-b / 1 plan");
  fx.tmux("kill-pane", "-t", second);
  await until("no cook is left", () => !client.screen().includes("feat-b"), 5000);
  expect(client.screen()).toContain("The plan has no efforts yet");
});

test("a pane that closes just before Enter is reported", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const cook = addCook(fx, "feat-a");
  addCook(fx, "feat-b", { since: String(nowS() - 65) });
  const client = fx.attachClient();
  await openPopup(client);
  await cursorAt(client, "feat-a / 1 plan");
  // In one step, so that the popup cannot notice in between.
  const keys = ["send-keys", "-K", "-c", client.name, "Enter"];
  fx.tmux("kill-pane", "-t", cook, ";", ...keys);
  await showsOnScreen(client, "That pane is gone");
  await cursorAt(client, "feat-b / 1 plan");
  expect(at(fx, client)).toBe(fx.pane);
});

test("the popup fits itself to a terminal that shrinks", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  addCook(fx, "feat-a");
  const client = fx.attachClient();
  await openPopup(client);
  client.resize(40, 10);
  await until(
    "the popup is small",
    () => {
      const lines = client.screen().split("\n");
      return lines.length <= 10 && lines.some((line) => line.includes("> ! feat-a / 1 plan"));
    },
    5000,
  );
  await showsOnScreen(client, SHORT_HELP);
});

test("the popup ends with its client, and when Soyer leaves the session", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const gone = fx.attachClient();
  await openPopup(gone);
  const [pid] = await popups(gone);
  expect(pid).toBeGreaterThan(0);
  gone.close();
  await until("the popup has exited", () => {
    try {
      process.kill(pid!, 0);
      return false;
    } catch {
      return true;
    }
  });

  const client = fx.attachClient();
  await openPopup(client);
  fx.newSession("two");
  await openOrchestrator(fx, { session: "two" });
  await showsOnScreen(client, "Soyer has left this tmux session");
  client.keys("Escape");
  await until("the popup has closed", () => !client.screen().includes("has left"), 5000);
});

test("the popup outlives a tmux that does not answer for a while", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  addCook(fx, "feat-a");
  const client = fx.attachClient();
  await openPopup(client);
  const server = Number(process.env.TMUX!.split(",")[1]);
  process.kill(server, "SIGSTOP");
  try {
    // Longer than a call to tmux may take.
    await Bun.sleep(6500);
  } finally {
    process.kill(server, "SIGCONT");
  }
  addCook(fx, "feat-b");
  await showsOnScreen(client, "feat-b / 1 plan");
  await showsOnScreen(client, HELP);
});
