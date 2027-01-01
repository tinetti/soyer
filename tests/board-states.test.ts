import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { boardCooks, type CookStatus, cookStatus, counts, markSeen } from "../src/board.ts";
import { type Job, settle } from "../src/settle.ts";
import { listPanes, type Pane } from "../src/tmux.ts";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";
import { pane } from "./helpers/pane.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const NOW = 1_800_000_000;
const START_LIMIT = 20;
const SETTLE_LIMIT = 660;

const ago = (seconds: number) => String(NOW - seconds);
const legCook = (values: Partial<Pane>) => pane("%1", { root: "/p", effort: "a", ...values });
const lead = (values: Partial<Pane>) => legCook({ role: "lead", ...values });
const byHand = (values: Partial<Pane>) => pane("%1", { cook: String(process.pid), ...values });

const running = (text: string): CookStatus => ({ kind: "running", text });
const quiet = (text: string): CookStatus => ({ kind: "quiet", text });

/** A need, which counts until it is seen. Afterwards it only keeps its reason and time. */
function expectNeed(cook: Pane, code: string, text: string, since: number) {
  const need = { code, text, since };
  const seen = `${code}:${since}`;
  const expected = { kind: "needs", text };
  expect(cookStatus(cook, NOW)).toEqual({ ...expected, need: { ...need, seen: false } } as never);
  expect(cookStatus({ ...cook, seen }, NOW)).toEqual({
    ...expected,
    need: { ...need, seen: true },
  } as never);
  // Neither an earlier need nor another reason makes this one seen.
  for (const other of [`${code}:${since - 1}`, `other:${since}`])
    expect(cookStatus({ ...cook, seen: other }, NOW).need?.seen).toBe(false);
}

describe.each([
  ["leg cook", legCook],
  ["lead", lead],
])("a live %s", (_, cook) => {
  const isLead = cook === lead;

  test.each(["starting", "", "nonsense"])("in the state %p starts, or never did", (state) => {
    for (const age of [0, START_LIMIT - 1, START_LIMIT])
      expect(cookStatus(cook({ state, startedAt: ago(age) }), NOW)).toEqual(running("starting"));
    for (const age of [START_LIMIT + 1, 5000])
      expectNeed(
        cook({ state, startedAt: ago(age) }),
        "never-started",
        "never started",
        NOW - age + START_LIMIT,
      );
  });

  test("that is working", () => {
    expect(cookStatus(cook({ state: "working" }), NOW)).toEqual(running("working"));
  });

  test("whose check is running, or never reported", () => {
    for (const age of [0, SETTLE_LIMIT - 1])
      expect(cookStatus(cook({ state: "working", settling: ago(age) }), NOW)).toEqual(
        running("checking"),
      );
    for (const age of [SETTLE_LIMIT, SETTLE_LIMIT + 1])
      expectNeed(
        cook({ state: "working", settling: ago(age) }),
        "overdue",
        "its check result never came",
        NOW - age + SETTLE_LIMIT,
      );
  });

  test.each([
    ["question", "asked a question"],
    ["permission", "wants permission"],
    ["dialog", "shows a dialog"],
    ["check-failed", "check failed"],
    ["check-slow", "check did not finish"],
    ["check-broken", "check could not run"],
    ["no-wait", "stopped, and nothing will wake it"],
    ["lost", "its effort's state is unknown"],
    ["overdue", "its check result never came"],
  ])("that needs attention for %s", (need, text) => {
    expectNeed(cook({ state: "attention", need, since: ago(7) }), need, text, NOW - 7);
  });

  test("that is idle or done", () => {
    expect(cookStatus(cook({ state: "idle" }), NOW)).toEqual(
      quiet(isLead ? "waiting for its legs" : "idle"),
    );
    expect(cookStatus(cook({ state: "done" }), NOW)).toEqual(
      quiet(isLead ? "every leg done" : "done"),
    );
  });
});

describe.each([
  ["leg cook", legCook],
  ["lead", lead],
])("a %s that exited", (_, cook) => {
  const dead = (values: Partial<Pane>) => cook({ dead: true, deadAt: ago(3), ...values });

  test("after it was done", () => {
    expect(cookStatus(dead({ state: "done" }), NOW)).toEqual(quiet("done, exited"));
  });

  test("while its check runs", () => {
    expect(cookStatus(dead({ state: "working", settling: ago(SETTLE_LIMIT - 1) }), NOW)).toEqual(
      running("checking"),
    );
  });

  test.each([
    { state: "starting", startedAt: ago(1) },
    { state: "" },
    { state: "working" },
    { state: "working", settling: ago(SETTLE_LIMIT) },
    { state: "attention", need: "question", since: ago(9) },
    { state: "idle" },
  ])("in any other state: %p", (values) => {
    expectNeed(dead(values), "exited", "exited", NOW - 3);
  });
});

describe("a session opened by hand", () => {
  test("is open, working, waiting or stopped", () => {
    expect(cookStatus(byHand({}), NOW)).toEqual(quiet("open"));
    expect(cookStatus(byHand({ state: "working" }), NOW)).toEqual(running("working"));
    const since = ago(40);
    expectNeed(
      byHand({ state: "attention", need: "permission", since }),
      "permission",
      "wants permission",
      NOW - 40,
    );
    expectNeed(byHand({ state: "stopped", since }), "stopped", "stopped", NOW - 40);
  });
});

describe("the board", () => {
  const list = (...panes: Pane[]) =>
    boardCooks("/p", "$0", panes, NOW).map((cook) => `${cook.kind} ${cook.pane.id}`);
  const mine = { cook: String(process.pid) };
  /** No process has this pid. */
  const gone = { cook: "99999999" };

  test("has the project's launched cooks, in any tmux session", () => {
    const elsewhere = { root: "/p", effort: "a", sessionId: "$7", session: "7" };
    expect(
      list(pane("%1", elsewhere), pane("%2", { ...elsewhere, role: "lead", dead: true })),
    ).toEqual(["leg %1", "lead %2"]);
    expect(list(pane("%1", { root: "/q", effort: "a" }))).toEqual([]);
  });

  test("has the live sessions opened by hand in its tmux session", () => {
    expect(
      list(
        pane("%1", mine),
        pane("%2", { ...mine, sessionId: "$7" }),
        pane("%3", gone),
        pane("%4", { ...mine, dead: true }),
        pane("%5"),
        // It is told about another project, but is counted where it is.
        pane("%6", { ...mine, follows: "/q" }),
      ),
    ).toEqual(["hand %1", "hand %6"]);
  });

  test("has a pane of a window in two tmux sessions once", () => {
    const copies = [pane("%1", mine), pane("%1", { ...mine, sessionId: "$7" })];
    expect(list(...copies)).toEqual(["hand %1"]);
    expect(list(...copies.toReversed())).toEqual(["hand %1"]);
  });

  test("leaves out Soyer, but not a later claude in its pane", () => {
    const role = { ...mine, role: "orchestrator", root: "/p" };
    expect(list(pane("%1", { ...role, orchestrator: mine.cook }))).toEqual([]);
    expect(list(pane("%1", role))).toEqual([]);
    expect(list(pane("%1", { ...role, orchestrator: "1" }))).toEqual(["hand %1"]);
  });

  test("counts needs until they are seen", () => {
    const stopped = { ...mine, state: "stopped", since: ago(5) };
    const cooks = boardCooks(
      "/p",
      "$0",
      [
        pane("%1", stopped),
        pane("%2", { ...stopped, seen: `stopped:${ago(5)}` }),
        pane("%3", { ...mine, state: "working" }),
        pane("%4", mine),
        legCook({ id: "%5", state: "done" }),
        legCook({ id: "%6", state: "working", settling: ago(5) }),
      ],
      NOW,
    );
    expect(counts(cooks)).toEqual({ needs: 1, running: 2 });
  });
});

test("only the active pane of a focused client is in view", async () => {
  const fx = createFixture();
  const since = String(NOW);
  const stopped = { state: "stopped", since, cook: String(process.pid) };
  const shown = fx.newWindow("shown");
  const other = fx.newWindow("other");
  for (const id of [shown, other]) fx.tag(id, stopped);
  const cooks = boardCooks("/p", (await listPanes())[0]!.sessionId, await listPanes(), NOW);
  const client = { name: "c", session: "$0", focused: true, control: false };
  const key = `stopped:${since}`;

  for (const values of [{ focused: false }, { control: true }])
    expect(counts(await markSeen(cooks, [{ ...client, pane: shown, ...values }])).needs).toBe(2);
  expect(fx.option(shown, "@soyer_seen")).toBe("");

  // A pane that closes meanwhile does not keep the others from being marked.
  const closed = { ...cooks[0]!, pane: pane("%99") };
  const clients = ["%99", shown].map((id) => ({ ...client, pane: id }));
  const marked = await markSeen([closed, ...cooks], clients);
  expect(marked.map(({ status }) => status.need?.seen)).toEqual([false, true, false]);
  expect(fx.option(shown, "@soyer_seen")).toBe(key);
  expect(fx.option(other, "@soyer_seen")).toBe("");
});

describe("the real hooks", () => {
  const need = (fx: Fixture, id: string) =>
    ["need", "since"].map((name) => fx.option(id, `@soyer_${name}`));
  const nextSecond = async () => {
    const from = Math.floor(Date.now() / 1000);
    while (Math.floor(Date.now() / 1000) === from) await Bun.sleep(25);
  };
  const isNow = (since: string | undefined) =>
    expect(Math.abs(Date.now() / 1000 - Number(since))).toBeLessThan(10);

  /** A project with a cook on its first leg, or a lead. */
  async function working(check?: string, ...flags: string[]) {
    const fx = createFixture();
    fx.writeContract({ efforts: [effort("feat/a", [leg("plan", check)])] });
    expect(fx.cli(["orchestrator"]).code).toBe(0);
    expect(fx.cli(["start", "feat-a", ...flags])).toMatchObject({ code: 0 });
    const id = (await fx.workers(1))[0]!.pane;
    await fx.fire(id, "SessionStart", { source: "startup" });
    return { fx, id };
  }

  test("one prompt has one time, a new one has another, and work clears both", async () => {
    const { fx, id } = await working("true");
    const question = { tool_name: "AskUserQuestion" };
    await fx.fire(id, "PermissionRequest", { tool_name: "WebFetch" });
    const [code, since] = need(fx, id);
    expect(code).toBe("permission");
    isNow(since);
    await nextSecond();
    await fx.fire(id, "Notification", { notification_type: "permission_prompt" });
    expect(need(fx, id)).toEqual(["permission", since!]);

    await fx.fire(id, "PreToolUse", question);
    const [asked, second] = need(fx, id);
    expect(asked).toBe("question");
    expect(Number(second)).toBeGreaterThan(Number(since));
    await nextSecond();
    await fx.fire(id, "PermissionRequest", question);
    expect(need(fx, id)).toEqual(["question", second!]);
    await fx.fire(id, "PreToolUse", question);
    expect(Number(need(fx, id)[1])).toBeGreaterThan(Number(second));

    await fx.fire(id, "PostToolUse", question);
    expect(need(fx, id)).toEqual(["", ""]);
    await fx.fire(id, "Notification", { notification_type: "elicitation_dialog" });
    expect(need(fx, id)[0]).toBe("dialog");
    await fx.fire(id, "Stop");
    expect(need(fx, id)).toEqual(["", ""]);
    await until("its check has passed", () => fx.option(id, "@soyer_state") === "done");
    expect(need(fx, id)).toEqual(["", ""]);
  });

  test("a launched cook that registers keeps its state", async () => {
    const { fx, id } = await working();
    expect(fx.option(id, "@soyer_cook")).not.toBe("");
    expect(fx.option(id, "@soyer_state")).toBe("working");
  });

  test("a check that fails, is slow or cannot run says so", async () => {
    const { fx, id } = await working("exit 3");
    await fx.fire(id, "Stop");
    await until("its check has failed", () => fx.option(id, "@soyer_state") === "attention");
    const [code, since] = need(fx, id);
    expect(code).toBe("check-failed");
    isNow(since);

    const job: Job = {
      ...{ root: fx.repo, effort: "feat-a", leg: "plan", pane: id },
      attempt: fx.option(id, "@soyer_attempt"),
      turn: fx.option(id, "@soyer_turn"),
    };
    await settle(job, { checkMs: 0 });
    expect(need(fx, id)[0]).toBe("check-slow");
    writeFileSync(fx.contractPath, "{nope");
    await settle(job);
    expect(need(fx, id)[0]).toBe("check-broken");
  });

  test("a lead that stops with no wait, or an unreadable plan, says so", async () => {
    const { fx, id } = await working("false", "--lead");
    await fx.fire(id, "Stop");
    await until("it has been judged", () => need(fx, id)[0] === "no-wait");
    await fx.fire(id, "UserPromptSubmit", { prompt: "go on" });
    expect(need(fx, id)).toEqual(["", ""]);
    writeFileSync(fx.contractPath, "{nope");
    await fx.fire(id, "Stop");
    await until("it has been judged again", () => need(fx, id)[0] === "lost");
  });

  test("a wait that finds an overdue check keeps the time it was due", async () => {
    const { fx, id } = await working();
    const settling = Math.floor(Date.now() / 1000) - 2 * SETTLE_LIMIT;
    fx.tag(id, { settling: String(settling) });
    const before = (await listPanes()).find((candidate) => candidate.id === id)!;
    const now = Date.now() / 1000;
    expect(fx.cli(["wait"]).stdout).toContain("never came");
    expect(need(fx, id)).toEqual(["overdue", String(settling + SETTLE_LIMIT)]);
    const after = (await listPanes()).find((candidate) => candidate.id === id)!;
    expect(cookStatus(after, now)).toEqual(cookStatus(before, now));
  });

  test("a pane that dies has the time of its death", async () => {
    const { fx, id } = await working();
    await fx.quit(id);
    const dead = (await listPanes()).find((candidate) => candidate.id === id)!;
    const { need: exited } = cookStatus(dead, Date.now() / 1000);
    expect(exited).toMatchObject({ code: "exited", seen: false });
    isNow(String(exited!.since));
  });
});
