import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { boardCooks, markSeen } from "../src/board.ts";
import { listClients, listPanes } from "../src/tmux.ts";
import {
  alive,
  closeAll,
  createFixture,
  effort,
  type Fixture,
  openOrchestrator,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const SILENT = { code: 0, stdout: "", stderr: "" };
const QUESTION = { tool_name: "AskUserQuestion" };
const BASH = { tool_name: "Bash" };

const state = (fx: Fixture, pane: string) => fx.option(pane, "@soyer_state");
const need = (fx: Fixture, pane: string) => fx.option(pane, "@soyer_need");
const since = (fx: Fixture, pane: string) => Number(fx.option(pane, "@soyer_since"));
const sessionId = (fx: Fixture, pane: string) =>
  fx.tmux("display-message", "-p", "-t", pane, "#{session_id}");

/** What the board says about each cook that it lists in the first tmux session. */
async function board(fx: Fixture) {
  const cooks = boardCooks(fx.repo, sessionId(fx, fx.pane), await listPanes(), Date.now() / 1000);
  return Object.fromEntries(cooks.map(({ pane, status }) => [pane.id, status]));
}

const nextSecond = async () => {
  const from = Math.floor(Date.now() / 1000);
  while (Math.floor(Date.now() / 1000) === from) await Bun.sleep(25);
};

test("every event gives the session its state, and none prints anything", async () => {
  const fx = createFixture();
  const { pane } = await fx.openCook();
  const fire = async (event: string, input: Record<string, unknown> = {}) => {
    expect(await fx.fire(pane, event, input)).toEqual(SILENT);
    return [state(fx, pane), need(fx, pane)];
  };
  const open = ["", ""];
  const working = ["working", ""];

  expect(await fire("SessionStart", { source: "startup" })).toEqual(open);
  expect((await board(fx))[pane]).toEqual({ kind: "quiet", text: "open" });
  expect(await fire("UserPromptSubmit", { prompt: "go" })).toEqual(working);
  expect(fx.option(pane, "@soyer_since")).toBe("");

  expect(await fire("PreToolUse", QUESTION)).toEqual(["attention", "question"]);
  const asked = since(fx, pane);
  expect(Math.abs(Date.now() / 1000 - asked)).toBeLessThan(10);
  await nextSecond();
  // The same prompt again, in another event's words.
  expect(await fire("PermissionRequest", QUESTION)).toEqual(["attention", "question"]);
  const notified = { notification_type: "permission_prompt" };
  expect(await fire("Notification", notified)).toEqual(["attention", "question"]);
  expect(since(fx, pane)).toBe(asked);
  // Nothing fires when a question is dismissed, so a second one is always news.
  expect(await fire("PreToolUse", QUESTION)).toEqual(["attention", "question"]);
  expect(since(fx, pane)).toBeGreaterThan(asked);

  expect(await fire("PostToolUse", QUESTION)).toEqual(working);
  expect(await fire("PermissionRequest", BASH)).toEqual(["attention", "permission"]);
  expect(await fire("PostToolUseFailure", BASH)).toEqual(working);
  expect(await fire("Notification", { notification_type: "elicitation_dialog" })).toEqual([
    "attention",
    "dialog",
  ]);
  expect(await fire("UserPromptSubmit", { prompt: "go on" })).toEqual(working);

  for (const event of ["Stop", "StopFailure"]) {
    expect((await fire(event))[0]).toBe("stopped");
    const status = (await board(fx))[pane];
    expect(status).toMatchObject({ kind: "needs", need: { code: "stopped", seen: false } });
    expect(await fire("SessionStart", { source: "compact" })).toEqual(["stopped", "stopped"]);
    expect((await board(fx))[pane]).toEqual(status!);
    expect(await fire("UserPromptSubmit", { prompt: "go on" })).toEqual(working);
  }
  expect(await fire("SessionStart", { source: "compact" })).toEqual(working);
  for (const source of ["clear", "resume"]) {
    await fire("Stop");
    expect(await fire("SessionStart", { source })).toEqual(open);
  }
});

test("a session that has not registered yet gets its state at the next event", async () => {
  const fx = createFixture();
  const { pane, pid } = await fx.openCook();
  expect(await board(fx)).toEqual({});
  await fx.fire(pane, "Stop");
  expect(fx.option(pane, "@soyer_cook")).toBe(String(pid));
  expect((await board(fx))[pane]).toMatchObject({ kind: "needs", text: "stopped" });
});

test("hooks of one event that run at once do not undo each other", async () => {
  const fx = createFixture();
  for (let round = 0; round < 3; round++) {
    const { pane } = await fx.openCook();
    expect(await fx.fire(pane, "UserPromptSubmit", { prompt: "go" }, 3)).toEqual(SILENT);
    expect(state(fx, pane)).toBe("working");
  }
});

test("subagents and nested claudes change nothing", async () => {
  const fx = createFixture();
  const { pane } = await fx.openCook();
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  const nested = await fx.nest(pane, "inner");
  const events: [string, Record<string, unknown>][] = [
    ["SessionStart", { source: "startup" }],
    ["PreToolUse", QUESTION],
    ["PermissionRequest", BASH],
    ["Notification", { notification_type: "elicitation_dialog" }],
    ["Stop", {}],
    ["StopFailure", {}],
  ];
  for (const [event, input] of events) {
    await fx.fire(pane, event, { ...input, agent_id: "a1" });
    await fx.fire(nested.pane, event, input);
    expect([event, state(fx, pane), need(fx, pane)]).toEqual([event, "working", ""]);
  }
  await fx.fire(pane, "Stop");
  for (const event of ["PostToolUse", "PostToolUseFailure", "UserPromptSubmit"]) {
    await fx.fire(pane, event, { ...BASH, agent_id: "a1" });
    await fx.fire(nested.pane, event, BASH);
    expect([event, state(fx, pane)]).toEqual([event, "stopped"]);
  }
});

test("a claude that replaces another in its pane does not take over its state", async () => {
  const fx = createFixture();
  const first = await fx.openCook({ shell: true });
  await fx.fire(first.pane, "UserPromptSubmit", { prompt: "go" });
  await fx.fire(first.pane, "Stop");
  await fx.order(first.pane, "exit 0");
  await until("the first one has exited", () => !alive(first.pid));
  expect(await board(fx)).toEqual({});

  const second = await fx.openCook({ pane: first.pane });
  // Only cook.sh registers it here: compaction does not concern the board.
  await fx.fire(second.pane, "SessionStart", { source: "compact" });
  expect(fx.option(second.pane, "@soyer_cook")).toBe(String(second.pid));
  expect(await board(fx)).toEqual({ [second.pane]: { kind: "quiet", text: "open" } });
  expect([need(fx, second.pane), fx.option(second.pane, "@soyer_since")]).toEqual(["", ""]);
});

test("Soyer and launched cooks are left out", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const soyer = await openOrchestrator(fx);
  const before = state(fx, soyer.pane);
  for (const [event, input] of [
    ["UserPromptSubmit", { prompt: "hi" }],
    ["PreToolUse", QUESTION],
    ["Stop", {}],
  ] as const) {
    await fx.fire(soyer.pane, event, input);
    expect(state(fx, soyer.pane)).toBe(before);
  }
  expect(await board(fx)).toEqual({});

  expect(fx.cli(["start", "feat-a"], { pane: soyer.pane }).code).toBe(0);
  const { pane } = (await fx.workers(1))[0]!;
  await fx.fire(pane, "SessionStart", { source: "startup" });
  await fx.fire(pane, "PermissionRequest", BASH);
  expect((await board(fx))[pane]).toMatchObject({ kind: "needs", text: "wants permission" });
  await fx.fire(pane, "Stop");
  // By hand, it would be "stopped" at once.
  expect(state(fx, pane)).not.toBe("stopped");
});

test("bun starts after a tool call only if the state has to change", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const { pane } = await fx.openCook();
  await fx.fire(pane, "SessionStart", { source: "startup" });
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  fx.restrictPath(["tmux"]);
  const bun = join(fx.root, "only", "bun");
  await Bun.write(bun, `#!/bin/sh\necho "$1" >> "${fx.root}/started"\n`);
  fx.exec(["/bin/chmod", "+x", bun]);
  const started = async (id: string, event: string) => {
    await Bun.write(`${fx.root}/started`, "");
    expect(fx.hook(event, BASH, { pane: id })).toEqual(SILENT);
    return (await Bun.file(`${fx.root}/started`).text()).includes("src/hooks/hand-state.ts");
  };
  for (const event of ["PostToolUse", "PostToolUseFailure"]) {
    fx.tag(pane, { state: "working" });
    expect(await started(pane, event)).toBe(false);
    fx.tag(pane, { state: "attention" });
    expect(await started(pane, event)).toBe(true);
    expect(await started(soyer.pane, event)).toBe(false);
  }
});

test("a new permission prompt counts again after a visit, but late events of the old one do not", async () => {
  const fx = createFixture();
  const { pane } = await fx.openCook();
  const counted = async () => {
    const { need } = (await board(fx))[pane]!;
    return need && !need.seen;
  };
  const visit = () => fx.tag(pane, { seen: `${need(fx, pane)}:${since(fx, pane)}` });
  const notified = { notification_type: "permission_prompt" };
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  await fx.fire(pane, "PermissionRequest", BASH);
  // The user visits it and says no, after which no event comes. The next prompt may be the same.
  for (let round = 0; round < 2; round++) {
    expect(await counted()).toBe(true);
    visit();
    await nextSecond();
    await fx.fire(pane, "Notification", notified);
    expect(await counted()).toBe(false);
    await fx.fire(pane, "PermissionRequest", BASH);
  }
  expect(await counted()).toBe(true);

  // A question fires PermissionRequest as well, which is no news either.
  await fx.fire(pane, "PreToolUse", QUESTION);
  expect(await counted()).toBe(true);
  visit();
  await nextSecond();
  await fx.fire(pane, "PermissionRequest", QUESTION);
  await fx.fire(pane, "Notification", notified);
  expect(await counted()).toBe(false);
});

test("a visit stops a need from counting until there is a new one", async () => {
  const fx = createFixture();
  const { pane } = await fx.openCook();
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  const look = async () => {
    const panes = await listPanes();
    const cooks = boardCooks(fx.repo, sessionId(fx, fx.pane), panes, Date.now() / 1000);
    return (await markSeen(cooks, await listClients()))[0]!.status.need?.seen;
  };
  const client = fx.attachClient();
  await fx.fire(pane, "PreToolUse", QUESTION);
  expect(await look()).toBe(false);
  fx.tmux("select-window", "-t", pane);
  expect(await look()).toBe(true);
  fx.tmux("select-window", "-t", fx.pane);
  expect(await look()).toBe(true);
  // It is still listed, with its reason.
  expect((await board(fx))[pane]).toMatchObject({ kind: "needs", text: "asked a question" });

  await nextSecond();
  await fx.fire(pane, "PreToolUse", QUESTION);
  expect(await look()).toBe(false);

  // A session that stops while the user looks at it has been seen at once.
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  fx.tmux("select-window", "-t", pane);
  await fx.fire(pane, "Stop");
  expect(await look()).toBe(true);

  // Nobody sees what is only the active pane of a session that no client shows.
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  client.close();
  await nextSecond();
  await fx.fire(pane, "Stop");
  expect(await look()).toBe(false);
});
