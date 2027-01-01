import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardCook, CookStatus } from "../src/board.ts";
import type { Effort } from "../src/contract.ts";
import type { PullRequest } from "../src/github.ts";
import { cooksIn, oldest, type PlanFacts, planView } from "../src/plan.ts";
import { type Results, saveCheck, type SavedCheck, savePr } from "../src/progress.ts";
import {
  boardRows,
  type BoardRow,
  move,
  type Position,
  renderBoard,
  seesCursor,
} from "../src/render-board.ts";
import {
  alive,
  type Client,
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  openOrchestrator,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";
import { pane } from "./helpers/pane.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const NOW = 1_000_000;
const HELP = "Enter go to pane   s Soyer   r refresh   Esc close";

const working: CookStatus = { kind: "running", text: "working" };
const done: CookStatus = { kind: "quiet", text: "done" };
const asked = (seen = false): CookStatus => ({
  kind: "needs",
  text: "asked a question",
  need: { code: "question", text: "asked a question", since: NOW - 240, seen },
});

const cook = (
  id: string,
  name: string,
  legId: string,
  status = working,
  values: Parameters<typeof pane>[1] = {},
): BoardCook => ({
  pane: pane(id, { root: "/r", effort: name, leg: legId, number: "1", ...values }),
  kind: "leg",
  status,
});
const lead = (id: string, name: string, status = working): BoardCook => ({
  pane: pane(id, { root: "/r", effort: name, role: "lead" }),
  kind: "lead",
  status,
});

const plan = (name: string, ...ids: string[]): Effort =>
  effort(
    name,
    ids.map((id) => ({ ...leg(id), title: id })),
  );
const pull = (number: number, state: PullRequest["state"]): PullRequest => ({
  ...{ number, state, url: "https://example.test" },
});

type Kind = SavedCheck["result"] | "";
/** Results of an effort's legs in order, each found a minute before the last. */
const results = (item: Effort, kinds: Kind[], pr?: PullRequest | "none"): [string, Results] => [
  item.id,
  {
    ...(pr && { pr: { pr, at: (NOW - 30) * 1000 } }),
    checks: new Map(
      kinds.flatMap((result, index) =>
        result
          ? [
              [
                item.legs[index]!.id,
                { check: "old", commit: "old", result, at: (NOW - 60 * (index + 1)) * 1000 },
              ] as const,
            ]
          : [],
      ),
    ),
  },
];

/** Every effort has a branch and a worktree, except those in `without`. */
function facts(
  efforts: Effort[],
  known: [string, Results][] = [],
  cooks: BoardCook[] = [],
  without: { worktree?: string[]; branch?: string[] } = {},
): PlanFacts {
  const has = (kind: "worktree" | "branch") =>
    efforts.filter(({ id }) => !without[kind]?.includes(id));
  return {
    ...{ root: "/r", efforts, cooks, results: new Map(known) },
    git: {
      branches: new Set(has("branch").map(({ branch }) => branch)),
      worktrees: has("worktree").map(({ id, branch }) => ({
        path: `/r/.worktrees/${id}`,
        branch,
      })),
    },
  };
}

describe("the plan", () => {
  const abc = plan("x", "a", "b", "c");

  test.each<[Kind[], string, string[]]>([
    [[], "active", ["unknown", "to-come", "to-come"]],
    [["pass"], "active", ["done", "unknown", "to-come"]],
    [["pass", "fail"], "active", ["done", "current", "to-come"]],
    [["pass", "timeout"], "active", ["done", "current", "to-come"]],
    [["fail", "pass", "pass"], "active", ["current", "to-come", "to-come"]],
    [["", "pass", "fail"], "active", ["unknown", "to-come", "to-come"]],
    [["pass", "pass", "pass"], "legs-done", ["done", "done", "done"]],
  ])("with the results %p is %s: %p", (kinds, phase, states) => {
    const [view] = planView(facts([abc], [results(abc, kinds)]));
    expect(view!.phase).toBe(phase as never);
    expect(view!.legs.map(({ state }) => state as string)).toEqual(states);
    // Only what is on show has an age.
    for (const { at, state } of view!.legs)
      expect(at !== undefined).toBe(state === "done" || state === "current");
  });

  test("keeps its order, and follows git and the PRs", () => {
    const items = ["z", "new", "lost", "merged", "a"].map((id) => plan(id, "a", "b"));
    const passed = items.map((item) => results(item, ["pass"]));
    passed[3] = results(items[3]!, ["fail"], pull(40, "MERGED"));
    const without = { worktree: ["new", "lost", "merged"], branch: ["new"] };
    const view = planView(facts(items, passed, [], without));
    expect(view.map(({ id, phase }) => [id, phase])).toEqual([
      ["z", "active"],
      ["new", "not-started"],
      ["lost", "worktree-missing"],
      ["merged", "merged"],
      ["a", "active"],
    ]);
    // What was saved of an earlier branch with this name says nothing.
    expect(view[1]!.legs.map(({ state }) => state)).toEqual(["to-come", "to-come"]);
    expect(view[3]!.legs).toEqual([]);
  });

  test("shows saved results if git cannot tell what has started", () => {
    const view = planView({ ...facts([abc], [results(abc, ["pass"])]), git: null });
    expect(view[0]!.legs.map(({ state }) => state)).toEqual(["done", "unknown", "to-come"]);
  });

  test("finds cooks by their leg's id, and prefers one that is open", () => {
    const dead = cook("%1", "x", "b", done, { dead: true });
    const moved = cook("%2", "x", "b", working, { number: "7" });
    const removed = cook("%3", "x", "gone");
    const first = lead("%4", "x");
    const view = planView(facts([abc], [], [dead, moved, removed, first, cook("%5", "y", "a")]));
    expect(view[0]!.legs.map((item) => item.cook?.pane.id)).toEqual([undefined, "%2", undefined]);
    expect(view[0]!.lead).toBe(first);
    expect(cooksIn(view)).toEqual([first, moved]);
  });

  test("is as old as its oldest result on show", () => {
    const at = (kinds: Kind[], pr?: PullRequest) =>
      oldest(planView(facts([abc], [results(abc, kinds, pr)])));
    expect(at([])).toBeUndefined();
    expect(at(["pass", "fail"])).toBe((NOW - 120) * 1000);
    expect(at(["fail", "", "pass"])).toBe((NOW - 60) * 1000);
    expect(at([], pull(1, "OPEN"))).toBe((NOW - 30) * 1000);
  });
});

const plain = (lines: string[]) => lines.map((line) => Bun.stripANSI(line).trimEnd());
const rowsOf = (given: PlanFacts, extra = {}) =>
  boardRows(given.cooks, NOW, { plan: planView(given), ...extra });
const draw = (rows: BoardRow[], cursor?: string, width = 62, height = 40) =>
  plain(renderBoard({ title: "Soyer: my-app", rows }, { width, height }, cursor))
    .slice(2, -2)
    .join("\n")
    .trimEnd();

describe("the popup's rows", () => {
  const login = plan("feat-login", "design", "tests", "build", "pr");
  const cache = plan("fix-cache", "repro", "tests");
  const search = plan("feat-search", "plan");
  const exported = plan("feat-export", "plan");

  test("show who needs the user, the plan, and everybody else", () => {
    const needy = cook("%1", "feat-login", "build", asked(), { number: "3" });
    const notes: BoardCook = {
      ...{ pane: pane("%4", { window: "notes" }), kind: "hand" },
      status: { kind: "quiet", text: "open" },
    };
    const given = facts(
      [login, cache, search, exported],
      [
        results(login, ["pass", "pass", "fail"], "none"),
        results(cache, ["pass"], pull(42, "OPEN")),
        results(exported, [], pull(40, "MERGED")),
      ],
      [needy, cook("%2", "fix-cache", "tests"), cook("%3", "old-effort", "plan", done), notes],
      { worktree: ["feat-search"], branch: ["feat-search"] },
    );
    expect(draw(rowsOf(given), "%1", 56).split("\n")).toEqual([
      "NEEDS YOU",
      "> ! feat-login / 3 build   asked a question           4m",
      "",
      "PLAN                                      checked 3m ago",
      "  feat-login               no PR",
      "    ✓ 1 design",
      "    ✓ 2 tests",
      "    ! 3 build              asked a question",
      "    ○ 4 pr",
      "  fix-cache                PR #42 open",
      "    ✓ 1 repro",
      "    ▸ 2 tests              working",
      "  feat-search              not started",
      "    ○ 1 plan",
      "  ✓ feat-export            PR #40 merged",
      "",
      "OTHER COOKS",
      "    old-effort / 1 plan    done",
      "",
      "OPENED BY HAND",
      "    window notes           open",
    ]);
  });

  test("say what a leg waits for: its cook first, then its result", () => {
    const line = (kind: Kind, status?: CookStatus) => {
      const given = facts(
        [cache],
        [results(cache, [kind])],
        status ? [cook("%1", "fix-cache", "repro", status)] : [],
      );
      const row = rowsOf(given).findLast(({ text }) => text.includes("1 repro"))!;
      return row.text.trim().replaceAll(/ +/g, " ");
    };
    expect(line("")).toBe("? 1 repro not checked yet");
    expect(line("fail")).toBe("▸ 1 repro check failed");
    expect(line("timeout")).toBe("▸ 1 repro check did not finish");
    expect(line("pass")).toBe("✓ 1 repro");
    expect(line("", working)).toBe("▸ 1 repro working");
    expect(line("fail", working)).toBe("▸ 1 repro working");
    expect(line("pass", working)).toBe("✓ 1 repro working");
    expect(line("fail", done)).toBe("▸ 1 repro done · check failed");
    expect(line("pass", done)).toBe("✓ 1 repro done");
    expect(line("fail", asked())).toBe("! 1 repro asked a question");
    expect(line("fail", asked(true))).toBe("▸ 1 repro asked a question · seen");
  });

  test("show a cook of a leg that is to come, and a lead on its effort's line", () => {
    const given = facts(
      [cache],
      [results(cache, ["fail", "pass"])],
      [cook("%1", "fix-cache", "tests", done), lead("%2", "fix-cache")],
    );
    const text = draw(rowsOf(given), "%2");
    expect(text).toMatch(/^> fix-cache +PR unknown · lead working$/m);
    expect(text).toMatch(/^ {4}○ 2 tests +done$/m);
    expect(text).not.toContain("OTHER COOKS");

    const calling = facts([cache], [], [lead("%2", "fix-cache", asked())]);
    expect(draw(rowsOf(calling), "%2")).toMatch(/^ {2}! fix-cache +PR unknown · lead asked/m);
  });

  test("list a merged effort's cooks, and a second one on a leg, under OTHER COOKS", () => {
    const given = facts(
      [exported, cache],
      [results(exported, [], pull(40, "MERGED"))],
      [
        cook("%1", "feat-export", "plan", done),
        cook("%2", "fix-cache", "repro"),
        cook("%3", "fix-cache", "repro"),
      ],
    );
    const rows = rowsOf(given);
    const others = rows.slice(rows.findIndex(({ text }) => text === "OTHER COOKS"));
    expect(others.flatMap((row) => row.pane ?? [])).toEqual(["%1", "%3"]);
    expect(rows.flatMap((row) => row.pane ?? []).sort()).toEqual(["%1", "%2", "%3"]);
  });

  test("say what goes on and what went wrong, without anything a terminal would obey", () => {
    const given = facts([cache], [results(cache, ["pass"])]);
    const problems = ["GitHub could not be reached: \x1b[31mno\n way"];
    expect(draw(rowsOf(given, { checking: true }))).toMatch(/^PLAN +checking…$/m);
    const text = draw(rowsOf(given, { problems }));
    expect(text).toContain("  GitHub could not be reached: [31mno way");
    expect(text).toContain("fix-cache");
    expect(draw(rowsOf(facts([])))).toContain("The plan has no efforts yet");
  });

  test("are the cooks by themselves if the plan cannot be read, with the reason", () => {
    const text = draw(boardRows([cook("%1", "x", "a")], NOW, { problems: ["No plan"] }), "%1");
    expect(text).toBe("PLAN\n  No plan\n\nCOOKS\n>   x / 1 a   working");
    const empty = draw(boardRows([], NOW, { problems: ["No plan"] }));
    expect(empty).toContain("There are no cooks");
    expect(empty).toContain("No plan");
  });
});

describe("a plan with 10 efforts of 6 legs", () => {
  const efforts = Array.from({ length: 10 }, (_, i) =>
    plan(`effort-${i}`, ...["a", "b", "c", "d", "e", "f"]),
  );
  const HEIGHT = 17;

  /** Presses a key until nothing changes. Returns all rows and cursors that were in view. */
  function walk(rows: BoardRow[], from: Position, by: 1 | -1) {
    const seen = new Set<string>();
    const cursors: (string | undefined)[] = [from.cursor];
    let position = from;
    for (let i = 0; i < 200; i++) {
      const view = { title: "t", rows };
      const size = { width: 62, height: HEIGHT };
      for (const line of plain(renderBoard(view, size, position.cursor, position.scroll)))
        seen.add(line.replace(">", " "));
      const next = move(rows, HEIGHT, position, by);
      if (next.cursor === position.cursor && next.scroll === position.scroll) break;
      if (next.cursor !== position.cursor) cursors.push(next.cursor);
      position = next;
    }
    return { seen, cursors, position };
  }

  const needy = cook("%1", "effort-4", "c", asked());
  test.each<[string, BoardCook[]]>([
    ["no cooks", []],
    ["one cook", [cook("%1", "effort-0", "a")]],
    ["cooks far apart", [cook("%1", "effort-1", "a"), cook("%2", "effort-8", "f")]],
    ["one that needs the user", [needy, cook("%2", "effort-8", "f"), cook("%3", "old", "a")]],
  ])("can be read and walked through from end to end with %s", (_, cooks) => {
    const rows = rowsOf(facts(efforts, [], cooks));
    const panes = rows.flatMap((row) => row.pane ?? []);
    expect(new Set(panes).size).toBe(panes.length);
    const all = draw(rows, undefined, 62, 200).split("\n");

    const down = walk(rows, { cursor: panes[0], scroll: 0 }, 1);
    expect(down.cursors).toEqual(panes.length ? panes : [undefined]);
    const up = walk(rows, down.position, -1);
    expect(all.filter((line) => !up.seen.has(line))).toEqual([]);
    expect(up.cursors).toEqual(panes.length ? panes.toReversed() : [undefined]);
  });

  test("knows when the cursor has scrolled out of view", () => {
    const rows = rowsOf(facts(efforts, [], [cook("%1", "effort-0", "a")]));
    let position: Position = { cursor: "%1", scroll: 0 };
    expect(seesCursor(rows, HEIGHT, position)).toBe(true);
    for (let i = 0; i < 4; i++) position = move(rows, HEIGHT, position, 1);
    expect(position.cursor).toBe("%1");
    expect(seesCursor(rows, HEIGHT, position)).toBe(false);
  });
});

const shows = (client: Client, text: string | RegExp, timeoutMs = 5000) =>
  until(
    `the screen shows ${text}`,
    () => (typeof text === "string" ? client.screen().includes(text) : text.test(client.screen())),
    timeoutMs,
  );
const closes = (client: Client, timeoutMs = 5000) =>
  until("the popup has closed", () => !client.screen().includes(HELP), timeoutMs);

async function openPopup(fx: Fixture) {
  await openOrchestrator(fx);
  const client = fx.attachClient();
  client.keys("C-b", "S");
  await shows(client, HELP);
  return client;
}

describe("in a real popup", () => {
  test("the plan shows while a check and gh still run, and Escape ends both at once", async () => {
    const fx = createFixture();
    const pidFile = join(fx.root, "pid");
    const hangs = `sleep 60 & echo $! > "${pidFile}.tmp"; mv "${pidFile}.tmp" "${pidFile}"; wait`;
    const a = effort("feat/a", [leg("plan", "true"), leg("build", hangs)]);
    const b = effort("feat/b");
    const c = effort("feat/c");
    fx.writeContract({});
    const worktree = fx.addWorktree(a);
    const at = Date.now() - 150_000;
    const commit = fx.git(["rev-parse", "HEAD"], worktree);
    saveCheck(fx.repo, "feat-a", "plan", { check: "true", commit, result: "pass", at });
    savePr(fx.repo, "feat-b", { pr: pull(41, "OPEN"), at });
    savePr(fx.repo, "feat-c", { pr: pull(40, "MERGED"), at });
    fx.addWorktree(b);
    fx.setPr("feat/c", "MERGED");
    // Soyer's own status waits for both, so they hang only from here on.
    await openOrchestrator(fx);
    fx.hangGh("feat/b");
    fx.writeContract({ efforts: [a, b, c] });

    const client = fx.attachClient();
    client.keys("C-b", "S");
    await shows(client, /PLAN +checking…/);
    await until("the check runs", () => existsSync(pidFile));
    await shows(client, /✓ 1 The plan leg/);
    const screen = client.screen();
    expect(screen).toMatch(/\? 2 The build leg +not checked yet/);
    expect(screen).toMatch(/feat-b +PR #41 open/);
    expect(screen).toMatch(/✓ feat-c +PR #\d+ merged/);
    expect(screen.indexOf("feat-a")).toBeLessThan(screen.indexOf("feat-b"));
    expect(screen.match(/The plan leg/g)).toHaveLength(2);

    client.keys("Escape");
    await closes(client, 2000);
    const pid = Number(readFileSync(pidFile, "utf8"));
    await until("the check's child is dead", () => !alive(pid), 2000);
    expect(existsSync(join(fx.repo, ".soyer/progress/checks/feat-a/build.json"))).toBe(false);
  });

  test("a check can clean up after the popup has closed", async () => {
    const fx = createFixture();
    const [began, clean] = [join(fx.root, "began"), join(fx.root, "clean")];
    const script = join(fx.root, "check.sh");
    const trap = `trap 'sleep 1; echo bye; echo bye; touch "${clean}"; exit' TERM`;
    writeFileSync(script, `${trap}\ntouch "${began}"\nwhile :; do sleep 0.05; done\n`);
    const item = effort("feat/a", [leg("plan", `sh "${script}"; true`)]);
    fx.writeContract({});
    fx.addWorktree(item);
    await openOrchestrator(fx);
    fx.writeContract({ efforts: [item] });
    const client = fx.attachClient();
    client.keys("C-b", "S");
    await until("the check runs", () => existsSync(began));
    client.keys("Escape");
    await closes(client, 900);
    expect(existsSync(clean)).toBe(false);
    await until("it has cleaned up", () => existsSync(clean), 4000);
  });

  test("a gh that fails leaves the old PR, its age and the reason", async () => {
    const fx = createFixture();
    fx.writeContract({ efforts: [effort("feat/a", [leg("plan", "false")])] });
    fx.addWorktree(effort("feat/a"));
    savePr(fx.repo, "feat-a", { pr: pull(41, "OPEN"), at: Date.now() - 200_000 });
    fx.failGh("HTTP 502: it is down");
    const client = await openPopup(fx);
    await shows(client, /PLAN +checked 3m ago/);
    await shows(client, "GitHub could not be reached: HTTP 502: it is down");
    expect(client.screen()).toMatch(/feat-a +PR #41 open/);
    expect(client.screen()).toMatch(/▸ 1 The plan leg +check failed/);

    fx.failGh(null);
    fx.setPr("feat/a", "OPEN");
    client.keys("r");
    await shows(client, /feat-a +PR #7 open/);
    await shows(client, /PLAN +checked <1m ago/);
    expect(client.screen()).not.toContain("could not be reached");
  });

  test("r checks the current leg again, but not beside a working cook, and says why", async () => {
    const fx = createFixture();
    const ok = join(fx.root, "ok");
    const item = effort("feat/a", [leg("plan", `test -f "${ok}"`)]);
    fx.writeContract({ efforts: [item] });
    fx.addWorktree(item);
    const client = await openPopup(fx);
    await shows(client, /▸ 1 The plan leg +check failed/);
    await shows(client, /checked <1m ago/);

    writeFileSync(ok, "");
    const busy = fx.newWindow("feat-a");
    const tags = { root: fx.repo, effort: "feat-a", leg: "plan", number: "1", state: "working" };
    fx.tag(busy, tags);
    await shows(client, /▸ 1 The plan leg +working/);
    client.keys("r");
    await shows(client, "Not checked while a cook may be working there: feat-a");
    client.keys("j");
    await shows(client, HELP);

    // Its own check saves a result, which the popup shows without being asked.
    const head = fx.git(["rev-parse", "HEAD"]);
    const check = { check: "x", commit: head, result: "timeout", at: Date.now() } as const;
    saveCheck(fx.repo, "feat-a", "plan", check);
    fx.tmux("kill-pane", "-t", busy);
    await shows(client, /▸ 1 The plan leg +check did not finish/);
    client.keys("r");
    await shows(client, /✓ 1 The plan leg/);
  });

  test("a plan that cannot be read leaves the cooks, and r reads it again", async () => {
    const fx = createFixture();
    await openOrchestrator(fx);
    const good = readFileSync(fx.contractPath, "utf8");
    writeFileSync(fx.contractPath, "{nope");
    fx.tag(fx.newWindow("feat-a"), {
      ...{ root: fx.repo, effort: "feat-a", leg: "plan", number: "1", state: "working" },
    });
    const client = fx.attachClient();
    client.keys("C-b", "S");
    await shows(client, "The plan cannot be read: .soyer/contract.json: not valid JSON");
    expect(client.screen()).toMatch(/feat-a \/ 1 plan +working/);
    writeFileSync(fx.contractPath, good);
    client.keys("r");
    await shows(client, "The plan has no efforts yet");
    await shows(client, "OTHER COOKS");
  });

  test("deleting what was saved gives the same view after the refresh", async () => {
    const fx = createFixture();
    const item = effort("feat/a", [leg("plan", "true"), leg("build", "false"), leg("ship")]);
    fx.writeContract({ efforts: [item, effort("feat/b")] });
    fx.addWorktree(item);
    const client = await openPopup(fx);
    const settled = async () => {
      await shows(client, /checked <1m ago/);
      return client.screen().split("\n").slice(0, -1);
    };
    const before = await settled();
    client.keys("Escape");
    await closes(client);
    rmSync(join(fx.repo, ".soyer", "progress"), { recursive: true });
    client.keys("C-b", "S");
    await shows(client, HELP);
    expect(await settled()).toEqual(before);
  });
});
