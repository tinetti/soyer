import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { orderPanes } from "../src/layout.ts";
import { plan } from "../src/organize.ts";
import type { Pane } from "../src/tmux.ts";
import {
  alive,
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  openOrchestrator,
  TEST_TIMEOUT,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const IN_PLACE = "Everything is already in place\n";

const show = (fx: Fixture, pane: string, format: string) =>
  fx.tmux("display-message", "-p", "-t", pane, format);
const windowOf = (fx: Fixture, pane: string) => show(fx, pane, "#{window_id}");
const nameOf = (fx: Fixture, pane: string) => show(fx, pane, "#{window_name}");
const windowOption = (fx: Fixture, pane: string, name: string) =>
  fx.tmux("show-options", "-w", "-q", "-v", "-t", pane, name);
const ids = (fx: Fixture, pane: string) => fx.geometry(pane).map(({ id }) => id);
const split = (fx: Fixture, pane: string) =>
  fx.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", pane, "sh");
const focus = (fx: Fixture, session = "0") =>
  fx.tmux("display-message", "-p", "-t", `${session}:`, "#{pane_id}");
const newWindow = (fx: Fixture) =>
  fx.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "-t", "0:", "sh");

async function cookIn(fx: Fixture, options: Parameters<Fixture["openCook"]>[0] = {}) {
  const cook = await fx.openCook(options);
  await fx.fire(cook.pane, "SessionStart", { source: "startup" });
  return cook;
}

/** Runs organize, and checks that no process was touched and that a second run has nothing to do. */
function organize(fx: Fixture, pane?: string): string {
  const pids = fx.panePids();
  const first = fx.cli(["organize"], { pane });
  expect(first).toMatchObject({ code: 0, stderr: "" });
  expect(fx.panePids()).toEqual(pids);
  const layouts = fx.layouts();
  const second = fx.cli(["organize"], { pane });
  expect(second).toMatchObject({ code: 0, stderr: "" });
  expect(second.stdout).toStartWith(IN_PLACE);
  expect(fx.layouts()).toEqual(layouts);
  return first.stdout;
}

/** A launched cook's pane, without a claude in it. */
function legPane(fx: Fixture, id: string, number: number, root = fx.repo, pane = newWindow(fx)) {
  const tags = { root, effort: id, leg: `leg-${number}`, number: String(number), attempt: "1" };
  fx.tag(pane, { ...tags, state: "working" });
  return pane;
}

/** The same for an effort's lead. */
function leadPane(fx: Fixture, id: string, pane = newWindow(fx)) {
  const tags = { role: "lead", root: fx.repo, effort: id, leg: "", attempt: "1", state: "idle" };
  fx.tag(pane, tags);
  return pane;
}

function tagWindow(fx: Fixture, pane: string, tags: Record<string, string>) {
  for (const [name, value] of Object.entries(tags))
    fx.tmux("set-option", "-w", "-t", pane, `@soyer_window_${name}`, value);
}

async function die(fx: Fixture, pane: string) {
  fx.tmux("set-option", "-p", "-t", pane, "remain-on-exit", "on");
  fx.tmux("respawn-pane", "-k", "-t", pane, "true");
  while (show(fx, pane, "#{pane_dead}") !== "1") await Bun.sleep(20);
}

function expectStack(fx: Fixture, panes: string[]) {
  const [main, ...stack] = fx.geometry(panes[0]!);
  expect([main!, ...stack].map(({ id }) => id)).toEqual(panes);
  const width = Number(show(fx, panes[0]!, "#{window_width}"));
  expect(main!.width / width).toBeGreaterThanOrEqual(0.6);
  expect(main!.width / width).toBeLessThanOrEqual(0.7);
  expect(new Set(stack.map(({ left }) => left))).toEqual(new Set([main!.width + 1]));
}

test("every pane goes where the table says, and nothing restarts", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const mixed = fx.newWindow("code");
  const byHand = await cookIn(fx, { shell: true, pane: split(fx, mixed) });
  const other = await cookIn(fx, { window: "notes" });
  const one = legPane(fx, "feat-a", 1);
  const two = legPane(fx, "feat-a", 2, fx.repo, split(fx, mixed));
  const b = legPane(fx, "fix-#b", 1);
  const guest = legPane(fx, "feat-x", 1, "/work/other");
  tagWindow(fx, guest, { root: "/work/other", effort: "feat-x" });
  const visitor = await cookIn(fx, { shell: true, pane: split(fx, guest) });
  const quiet = await fx.openCook({ window: "quiet" });
  const quit = await cookIn(fx, { shell: true, window: "quit" });
  await fx.order(quit.pane, "exit 0");
  while (alive(quit.pid)) await Bun.sleep(20);
  const still = [mixed, guest, visitor.pane, quiet.pane, quit.pane, fx.pane];
  const windows = still.map((pane) => windowOf(fx, pane));

  // Any cook may ask, whichever project its folder belongs to.
  const text = organize(fx, other.pane);

  expect(ids(fx, soyer.pane)).toEqual([soyer.pane]);
  expect(nameOf(fx, soyer.pane)).toBe("soyer");
  expect(ids(fx, byHand.pane).sort()).toEqual([byHand.pane, other.pane].sort());
  expect(nameOf(fx, other.pane)).toBe("cooks");
  expectStack(fx, [two, one]);
  expect(nameOf(fx, one)).toBe("feat-a");
  expect(windowOption(fx, one, "pane-border-status")).toBe("top");
  expect(windowOption(fx, one, "@soyer_window_root")).toBe(fx.repo);
  expect(windowOption(fx, one, "@soyer_window_effort")).toBe("feat-a");
  expect(ids(fx, b)).toEqual([b]);
  expect(nameOf(fx, b)).toBe("fix-#b");
  expect(still.map((pane) => windowOf(fx, pane))).toEqual(windows);
  expect(ids(fx, mixed)).toEqual([mixed]);
  expect(nameOf(fx, mixed)).toBe("code");
  expect(ids(fx, guest)).toEqual([guest, visitor.pane]);
  expect(nameOf(fx, quiet.pane)).toBe("quiet");

  expect(text).toContain("Window feat-a: ");
  expect(text).toContain("1 Claude session in this tmux session");
});

for (const count of [0, 1, 5])
  for (const width of [200, 80])
    test(`${count} cooks opened by hand, at ${width} columns`, async () => {
      const fx = createFixture();
      const soyer = await openOrchestrator(fx);
      const cooks: string[] = [];
      for (let i = 0; i < count; i++) cooks.push((await cookIn(fx)).pane);
      for (const pane of cooks)
        fx.tmux("resize-window", "-t", pane, "-x", String(width), "-y", "24");
      const text = organize(fx, soyer.pane);
      if (count === 0) return expect(text).toBe(IN_PLACE);
      expect(ids(fx, cooks[0]!).sort()).toEqual(cooks.toSorted());
      expect(nameOf(fx, cooks[0]!)).toBe("cooks");
      expect(Number(show(fx, cooks[0]!, "#{window_width}"))).toBe(width);
      if (count < 5) return;
      // Side by side and above each other.
      const places = fx.geometry(cooks[0]!);
      expect(new Set(places.map(({ left }) => left)).size).toBeGreaterThan(1);
      expect(new Set(places.map(({ top }) => top)).size).toBeGreaterThan(1);
    });

test("an effort's window at 80 columns", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const legs = [1, 2, 3].map((number) => legPane(fx, "feat-a", number));
  for (const pane of legs) fx.tmux("resize-window", "-t", pane, "-x", "80", "-y", "24");
  organize(fx, soyer.pane);
  expect(Number(show(fx, legs[0]!, "#{window_width}"))).toBe(80);
  expectStack(fx, legs.toReversed());
});

test("an effort that launch arranged is in place, and launch finds a window that organize made", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a", [leg("one"), leg("two"), leg("three")])] });
  const soyer = await openOrchestrator(fx);
  const launched = async (action: string, count: number) => {
    expect(fx.cli([action, "feat-a"], { pane: soyer.pane })).toMatchObject({ code: 0 });
    await fx.workers(count);
  };
  const pass = (id: string) =>
    writeFileSync(join(fx.repo, ".worktrees", "feat-a", `${id}.done`), "");
  await launched("start", 1);
  pass("one");
  await launched("launch", 2);
  const legs = (await fx.workers(2)).sort((a, b) => b.leg.localeCompare(a.leg));
  const [two, one] = legs.map(({ pane }) => pane) as [string, string];
  expect(organize(fx, soyer.pane)).toStartWith(IN_PLACE);

  // The user takes the window apart.
  const mine = split(fx, one);
  fx.tmux("break-pane", "-d", "-s", two);
  fx.tmux("break-pane", "-d", "-s", one);
  expect(ids(fx, mine)).toEqual([mine]);
  organize(fx, soyer.pane);
  expect(ids(fx, one)).toEqual([two, one, mine]);
  fx.tmux("kill-pane", "-t", mine);
  for (const pane of [one, two]) fx.tmux("break-pane", "-d", "-s", pane);
  organize(fx, soyer.pane);
  expectStack(fx, [two, one]);
  pass("two");
  await launched("launch", 3);
  expect(ids(fx, one)).toHaveLength(3);
  expect(organize(fx, soyer.pane)).toStartWith(IN_PLACE);
});

test("a dead cook moves too, and the large pane is the live one with the highest leg", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const legs = [1, 2, 3].map((number) => legPane(fx, "feat-a", number));
  const [one, two, three] = legs as [string, string, string];
  await die(fx, three);
  organize(fx, soyer.pane);
  expectStack(fx, [two, three, one]);
  expect(show(fx, three, "#{pane_dead}")).toBe("1");
  for (const pane of [one, two]) await die(fx, pane);
  organize(fx, soyer.pane);
  expectStack(fx, [three, two, one]);
});

test("a lead goes above the finished legs, and fills the window while it is alone", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const alone = leadPane(fx, "feat-b");
  const mixed = fx.newWindow("code");
  const lead = leadPane(fx, "feat-a", split(fx, mixed));
  const legs = [1, 2, 3].map((number) => legPane(fx, "feat-a", number));
  const [one, two, three] = legs as [string, string, string];
  organize(fx, soyer.pane);
  expectStack(fx, [three, lead, two, one]);
  expect(nameOf(fx, lead)).toBe("feat-a");
  expect(ids(fx, mixed)).toEqual([mixed]);
  expect(fx.geometry(alone)).toMatchObject([{ id: alone, left: 0, width: 200 }]);
  expect(nameOf(fx, alone)).toBe("feat-b");
  // It keeps its place when it has exited, and while the focus is on it.
  await die(fx, lead);
  fx.tmux("swap-pane", "-d", "-s", lead, "-t", one);
  fx.tmux("select-window", "-t", lead);
  fx.tmux("select-pane", "-t", lead);
  organize(fx, soyer.pane);
  expectStack(fx, [three, lead, two, one]);
  expect(focus(fx)).toBe(lead);
});

test("a cook whose effort has its window in another tmux session stays", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const far = fx.newSession("two");
  tagWindow(fx, far, { root: fx.repo, effort: "feat-a" });
  const near = legPane(fx, "feat-a", 1);
  const elsewhere = await cookIn(fx, { session: "two" });
  const before = fx.layouts();
  expect(organize(fx, soyer.pane)).toBe(IN_PLACE);
  expect(fx.layouts()).toEqual(before);
  expect(ids(fx, near)).toEqual([near]);
  expect(nameOf(fx, elsewhere.pane)).toBe("notes");
});

describe("Soyer's window", () => {
  test("Soyer leaves a window that it shares, and that gets its own name back", async () => {
    const fx = createFixture();
    const editor = fx.newWindow("code");
    const soyer = await openOrchestrator(fx, { shell: true, pane: split(fx, editor) });
    fx.tmux("select-window", "-t", soyer.pane);
    fx.tmux("select-pane", "-t", soyer.pane);
    expect(nameOf(fx, editor)).toBe("soyer");
    organize(fx, soyer.pane);
    expect(ids(fx, soyer.pane)).toEqual([soyer.pane]);
    expect(nameOf(fx, soyer.pane)).toBe("soyer");
    expect(ids(fx, editor)).toEqual([editor]);
    expect(nameOf(fx, editor)).not.toBe("soyer");
    expect(windowOption(fx, editor, "automatic-rename")).toBe("on");
    expect(focus(fx)).toBe(soyer.pane);
  });

  test("Soyer stays when only cooks that leave share its window", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    const cook = await cookIn(fx, { shell: true, pane: split(fx, soyer.pane) });
    const window = windowOf(fx, soyer.pane);
    organize(fx, soyer.pane);
    expect(windowOf(fx, soyer.pane)).toBe(window);
    expect(ids(fx, soyer.pane)).toEqual([soyer.pane]);
    expect(nameOf(fx, cook.pane)).toBe("cooks");
  });

  test("a cook that took over in the cooks window moves out, and the window is renamed back", async () => {
    const fx = createFixture();
    const first = await openOrchestrator(fx);
    const cooks = [await cookIn(fx), await cookIn(fx), await cookIn(fx)].map(({ pane }) => pane);
    organize(fx, first.pane);
    const window = windowOf(fx, cooks[0]!);
    const next = cooks[1]!;
    await fx.fire(next, "UserPromptSubmit", { prompt: "/soyer:orchestrator" });
    expect(fx.cli(["orchestrator"], { pane: next }).code).toBe(0);
    expect(nameOf(fx, next)).toBe("soyer");
    organize(fx, next);
    expect(ids(fx, next)).toEqual([next]);
    expect(nameOf(fx, next)).toBe("soyer");
    expect(windowOf(fx, cooks[0]!)).toBe(window);
    expect(nameOf(fx, cooks[0]!)).toBe("cooks");
    expect(ids(fx, cooks[0]!)).toEqual([cooks[0]!, cooks[2]!]);
  });

  test("alone in a window with other tags, Soyer keeps it and the tags go", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    tagWindow(fx, soyer.pane, { root: fx.repo, effort: "feat-a", cooks: "1" });
    fx.tmux("set-option", "-w", "-t", soyer.pane, "pane-border-status", "top");
    const one = legPane(fx, "feat-a", 1);
    const cook = await cookIn(fx);
    organize(fx, soyer.pane);
    for (const name of ["@soyer_window_effort", "@soyer_window_cooks", "pane-border-status"])
      expect(windowOption(fx, soyer.pane, name)).toBe("");
    expect(ids(fx, soyer.pane)).toEqual([soyer.pane]);
    expect(nameOf(fx, one)).toBe("feat-a");
    expect(nameOf(fx, cook.pane)).toBe("cooks");
  });
});

test("a window that changes its purpose loses its old tags", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const one = legPane(fx, "feat-a", 1);
  tagWindow(fx, one, { cooks: "1" });
  const cook = await cookIn(fx);
  tagWindow(fx, cook.pane, { root: fx.repo, effort: "feat-b" });
  organize(fx, soyer.pane);
  expect(nameOf(fx, one)).toBe("feat-a");
  expect(windowOption(fx, one, "@soyer_window_cooks")).toBe("");
  expect(nameOf(fx, cook.pane)).toBe("cooks");
  expect(windowOption(fx, cook.pane, "@soyer_window_effort")).toBe("");
});

describe("focus", () => {
  test("follows a pane that moves, and stays on one that does not", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    const editor = fx.newWindow("code");
    const a = await cookIn(fx, { shell: true, pane: split(fx, editor) });
    const b = await cookIn(fx);
    for (const pane of [a.pane, editor, b.pane, soyer.pane]) {
      fx.tmux("select-window", "-t", pane);
      fx.tmux("select-pane", "-t", pane);
      organize(fx, soyer.pane);
      expect(focus(fx)).toBe(pane);
      if (windowOf(fx, a.pane) !== windowOf(fx, editor))
        fx.tmux("join-pane", "-d", "-s", a.pane, "-t", editor);
    }
  });

  test("stays while the pane is swapped within its window, whichever it is", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    const legs = [1, 2, 3, 4].map((number) => legPane(fx, "feat-a", number));
    organize(fx, soyer.pane);
    for (const pane of legs) {
      // The reverse of the right order.
      fx.tmux("swap-pane", "-d", "-s", legs[0]!, "-t", legs[3]!);
      fx.tmux("swap-pane", "-d", "-s", legs[1]!, "-t", legs[2]!);
      fx.tmux("select-window", "-t", pane);
      fx.tmux("select-pane", "-t", pane);
      organize(fx, soyer.pane);
      expectStack(fx, legs.toReversed());
      expect(focus(fx)).toBe(pane);
    }
  });

  test("a zoom is kept unless the window lost a pane", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    const legs = [1, 2].map((number) => legPane(fx, "feat-a", number));
    organize(fx, soyer.pane);
    const editor = fx.newWindow("code");
    split(fx, editor);
    const cook = await cookIn(fx, { shell: true, pane: split(fx, editor) });
    for (const pane of [legs[0]!, editor]) fx.tmux("resize-pane", "-Z", "-t", pane);
    fx.tmux("select-window", "-t", editor);
    organize(fx, soyer.pane);
    expect(nameOf(fx, cook.pane)).toBe("cooks");
    expect(show(fx, legs[0]!, "#{window_zoomed_flag} #{pane_active}")).toBe("1 1");
    expect(show(fx, editor, "#{window_zoomed_flag}")).toBe("0");
    expect(focus(fx)).toBe(editor);
  });
});

describe("refuses", () => {
  test("outside tmux, without a live orchestrator, and without ps", async () => {
    const fx = createFixture();
    const cook = await cookIn(fx);
    const refusal = (pane: string | null) => {
      const before = fx.layouts();
      const { code, stdout, stderr } = fx.cli(["organize"], { pane });
      expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
      expect(fx.layouts()).toEqual(before);
      return stderr;
    };
    expect(refusal(null)).toContain("not inside tmux");
    expect(refusal(cook.pane)).toContain("/soyer:orchestrator");
    // One in another tmux session does not count, and neither does one whose claude has quit.
    fx.newSession("two");
    await openOrchestrator(fx, { session: "two" });
    expect(refusal(cook.pane)).toContain("/soyer:orchestrator");
    const soyer = await openOrchestrator(fx, { shell: true });
    writeFileSync(join(fx.root, "bin", "ps"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(refusal(cook.pane)).toContain("ps");
    writeFileSync(join(fx.root, "bin", "ps"), '#!/bin/sh\nexec /bin/ps "$@"\n');
    await fx.order(soyer.pane, "exit 0");
    while (alive(soyer.pid)) await Bun.sleep(20);
    expect(refusal(cook.pane)).toContain("/soyer:orchestrator");
  });
});

/** Puts a tmux in front of the real one that fails when a shell condition holds. */
function breakTmux(fx: Fixture, condition: string) {
  const real = Bun.which("tmux")!;
  const wrapper = `#!/bin/sh\nif ${condition}; then echo "no space for new pane" >&2; exit 1; fi\nexec '${real}' "$@"\n`;
  writeFileSync(join(fx.root, "bin", "tmux"), wrapper, { mode: 0o755 });
  return () =>
    writeFileSync(join(fx.root, "bin", "tmux"), `#!/bin/sh\nexec '${real}' "$@"\n`, {
      mode: 0o755,
    });
}

describe("failures", () => {
  test("a pane that cannot move stays, is named, and the others still move", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    const cooks = [await cookIn(fx), await cookIn(fx), await cookIn(fx)].map(({ pane }) => pane);
    const [a, b, c] = cooks as [string, string, string];
    fx.tmux("select-window", "-t", b);
    const mend = breakTmux(fx, `case "$*" in *join-pane*"-s ${b} "*) true;; *) false;; esac`);
    const { code, stdout } = fx.cli(["organize"], { pane: soyer.pane });
    expect(code).toBe(1);
    expect(stdout).toContain(`Pane ${b} stays in window notes: `);
    expect(stdout).toContain("no space for new pane");
    expect(stdout).toContain("Window cooks: ");
    expect(ids(fx, a)).toEqual([a, c]);
    expect(ids(fx, b)).toEqual([b]);
    expect(nameOf(fx, b)).toBe("notes");
    expect(focus(fx)).toBe(b);
    mend();
    organize(fx, soyer.pane);
    expect(ids(fx, a)).toEqual([a, c, b]);
  });

  test("a window without room", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    const cooks: string[] = [];
    for (let i = 0; i < 4; i++) cooks.push((await cookIn(fx)).pane);
    for (const pane of cooks) fx.tmux("resize-window", "-t", pane, "-x", "5", "-y", "3");
    const pids = fx.panePids();
    const { code, stdout } = fx.cli(["organize"], { pane: soyer.pane });
    expect(code).toBe(1);
    expect(stdout).toContain("stays in window notes");
    expect(fx.panePids()).toEqual(pids);
  });

  test("a new window that could not be set up is repaired by the next run", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    const editor = fx.newWindow("code");
    const cook = await cookIn(fx, { shell: true, pane: split(fx, editor) });
    const mend = breakTmux(fx, 'case "$*" in *@soyer_window_cooks\\ 1*) true;; *) false;; esac');
    const { code, stdout } = fx.cli(["organize"], { pane: soyer.pane });
    expect(code).toBe(1);
    expect(stdout).not.toContain("stays in window");
    expect(stdout).toContain(cook.pane);
    mend();
    organize(fx, soyer.pane);
    expect(ids(fx, cook.pane)).toEqual([cook.pane]);
    expect(windowOption(fx, cook.pane, "@soyer_window_cooks")).toBe("1");
  });

  test("a pane that closes meanwhile is no failure", async () => {
    const fx = createFixture();
    const soyer = await openOrchestrator(fx);
    const [a, b] = [await cookIn(fx), await cookIn(fx)].map(({ pane }) => pane) as [string, string];
    const real = Bun.which("tmux")!;
    breakTmux(
      fx,
      `case "$*" in *join-pane*) '${real}' kill-pane -t '${b}'; false;; *) false;; esac`,
    );
    expect(fx.cli(["organize"], { pane: soyer.pane })).toMatchObject({ code: 0, stderr: "" });
    expect(ids(fx, a)).toEqual([a]);
    expect(nameOf(fx, a)).toBe("cooks");
  });
});

test("another live orchestrator in the session is left alone", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  const soyer = await openOrchestrator(fx);
  fx.newSession("two");
  const theirs = await openOrchestrator(fx, { cwd: other, session: "two" });
  fx.tmux("move-window", "-d", "-s", theirs.pane, "-t", "0:9");
  const window = windowOf(fx, theirs.pane);
  expect(organize(fx, soyer.pane)).toBe(IN_PLACE);
  expect(windowOf(fx, theirs.pane)).toBe(window);
});

test("a window linked into two tmux sessions is handled once", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const cook = await cookIn(fx);
  await cookIn(fx);
  const two = fx.newSession("two");
  fx.tmux("link-window", "-d", "-s", windowOf(fx, cook.pane), "-t", "two:9");
  organize(fx, soyer.pane);
  expect(ids(fx, cook.pane)).toHaveLength(2);
  expect(focus(fx, "two")).toBe(two);
});

describe("the decision", () => {
  const pane = (id: string, windowId: string, values: Partial<Pane> = {}): Pane => ({
    ...{ id, windowId, session: "0", window: windowId, dead: false, role: "", root: "" },
    ...{ effort: "", leg: "", state: "", attempt: "", windowRoot: "", windowEffort: "" },
    ...{ windowCooks: "", turn: "", startedAt: "", settling: "", reported: "", pid: 1 },
    ...{ number: "", cook: "", told: "", toldWho: "", news: "" },
    ...{ orchestrator: "", follows: "" },
    ...values,
  });
  const soyer = pane("%0", "@0", { role: "orchestrator", root: "/p" });
  const ours = { windowRoot: "/p", windowEffort: "a" };
  const theirs = { windowRoot: "/q", windowEffort: "x" };
  const leave = (mate: Partial<Pane>, window: Partial<Pane> = {}, byHand = false) =>
    plan(
      [{ ...soyer, ...window }, pane("%1", "@0", { ...mate, ...window })],
      "0",
      soyer,
      new Set(byHand ? ["%1"] : []),
    ).leaves;
  const cook = { root: "/p", effort: "a", number: "1" };

  test("whether Soyer leaves depends on who would remain in its window", () => {
    expect(leave({})).toBe(true);
    expect(leave(cook)).toBe(false);
    expect(leave(cook, ours)).toBe(true);
    expect(leave(cook, { ...ours, windowEffort: "b" })).toBe(false);
    expect(leave({ ...cook, root: "/q" })).toBe(true);
    expect(leave({}, {}, true)).toBe(false);
    expect(leave({}, { windowCooks: "1" }, true)).toBe(true);
    expect(leave({}, ours, true)).toBe(false);
    expect(leave({}, theirs, true)).toBe(true);
  });

  test("the order of an effort's panes", () => {
    const at = (id: string, number: string, attempt = "1", dead = false) =>
      pane(id, "@1", { ...cook, number, attempt, dead });
    const order = (...panes: Pane[]) =>
      orderPanes({ root: "/p", id: "a" }, panes).map(({ id }) => id);
    const mine = pane("%9", "@1");
    expect(order(mine, at("%1", "1"), at("%2", "2"), at("%10", "10"))).toEqual([
      ...["%10", "%2", "%1", "%9"],
    ]);
    expect(order(at("%1", "1"), at("%2", "2", "1", true))).toEqual(["%1", "%2"]);
    // Two panes of one leg have one order, whichever comes first now.
    expect(order(at("%1", "1", "1"), at("%2", "1", "2"))).toEqual(["%2", "%1"]);
    expect(order(at("%3", "1"), at("%20", "1"))).toEqual(["%20", "%3"]);
    expect(order(mine)).toEqual(["%9"]);

    const lead = (id: string, attempt = "1", dead = false, root = "/p") =>
      pane(id, "@1", { ...cook, role: "lead", root, number: "", attempt, dead });
    expect(order(mine, lead("%5"))).toEqual(["%5", "%9"]);
    expect(order(lead("%5"), mine, at("%1", "1"), at("%2", "2"))).toEqual([
      ...["%2", "%5", "%1", "%9"],
    ]);
    // A lead is never the large one beside a leg, even beside a dead one.
    expect(order(lead("%5"), at("%1", "1", "1", true))).toEqual(["%1", "%5"]);
    // The live lead comes before one that has exited, and before the newer of two.
    expect(order(lead("%5", "2", true), lead("%6"), lead("%7"))).toEqual(["%7", "%6", "%5"]);
    // One of another project with the same effort is just another pane.
    expect(order(lead("%5", "1", false, "/q"), at("%1", "1"))).toEqual(["%1", "%5"]);
    // What was just launched is large, even below a cook whose leg has left the plan.
    const panes = [at("%3", "3"), at("%4", "2")];
    expect(orderPanes({ root: "/p", id: "a" }, panes, "%4").map(({ id }) => id)).toEqual([
      ...["%4", "%3"],
    ]);
  });
});
