import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Effort } from "../src/contract.ts";
import { readEvents, writeEvent } from "../src/events.ts";
import { COMMAND } from "../src/render.ts";
import { settle } from "../src/settle.ts";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const LIMIT_MS = 30_000;

/** A project whose efforts each have a worker on their first leg, by effort id. */
async function working(...efforts: Effort[]) {
  const { fx, panes } = await launched(...efforts);
  for (const pane of Object.values(panes)) await begin(fx, pane);
  return { fx, panes };
}

async function launched(...efforts: Effort[]) {
  const fx = createFixture();
  fx.writeContract({ efforts });
  expect(fx.cli(["orchestrator"]).code).toBe(0);
  for (const { id } of efforts)
    expect(fx.cli(["start", id])).toMatchObject({ code: 0, stderr: "" });
  const workers = await fx.workers(efforts.length);
  const panes = Object.fromEntries(workers.map((worker) => [worker.effort, worker.pane]));
  return { fx, panes };
}

async function begin(fx: Fixture, pane: string) {
  await fx.fire(pane, "SessionStart", { source: "startup" });
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
}

const pass = (fx: Fixture, id: string, legId = "plan") =>
  writeFileSync(join(fx.repo, ".worktrees", id, `${legId}.done`), "");
const pidFile = (fx: Fixture) => join(fx.repo, ".soyer", "wait.pid");
const waiting = (fx: Fixture, pid: number) =>
  until("the wait has started", () => {
    return existsSync(pidFile(fx)) && readFileSync(pidFile(fx), "utf8").trim() === String(pid);
  });
const leftovers = (fx: Fixture) => readdirSync(join(fx.repo, ".soyer", "events"));

test("every event that changes a worker's state is registered", () => {
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks/hooks.json"), "utf8")) as {
    hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
  };
  const events: [string, string][] = [
    ["SessionStart", "startup"],
    ["UserPromptSubmit", ""],
    ["PreToolUse", "AskUserQuestion"],
    ["PostToolUse", "Bash"],
    ["PostToolUseFailure", "Bash"],
    ["PermissionRequest", "Bash"],
    ["Notification", "permission_prompt"],
    ["Notification", "elicitation_dialog"],
    ["Stop", ""],
    ["StopFailure", ""],
  ];
  for (const [event, subject] of events) {
    const commands = (hooks[event] ?? [])
      .filter(({ matcher }) => !matcher || new RegExp(`^(${matcher})$`).test(subject))
      .flatMap((entry) => entry.hooks.map((hook) => hook.command));
    expect(commands.filter((command) => command.endsWith(`worker.sh" ${event}`))).toHaveLength(1);
  }
});

test("a finished leg wakes the wait, which names it and the next one", async () => {
  const { fx, panes } = await working(effort("feat/a"));
  const pane = panes["feat-a"]!;
  const wait = fx.background(["wait"]);
  await waiting(fx, wait.pid);
  pass(fx, "feat-a");
  const from = Date.now();
  expect(await fx.fire(pane, "Stop")).toEqual({ code: 0, stdout: "", stderr: "" });
  const { code, stdout, at } = await wait.done;
  expect(code).toBe(0);
  expect(at - from).toBeLessThan(LIMIT_MS);
  expect(stdout).toContain("feat-a/1-plan is done. Next: propose leg 2 (build)");
  expect(stdout).toContain("launch feat-a");
  expect(existsSync(pidFile(fx))).toBe(false);
  expect(leftovers(fx)).toEqual([]);
  // The next leg can be launched beside it, and is the last.
  expect(fx.cli(["launch", "feat-a"])).toMatchObject({ code: 0, stderr: "" });
  const second = (await fx.workers(2)).find((worker) => worker.leg === "build")!.pane;
  await begin(fx, second);
  pass(fx, "feat-a", "build");
  await fx.fire(second, "Stop");
  const last = fx.cli(["wait"]).stdout;
  expect(last).toContain("feat-a/2-build is done. Next: ");
  expect(last).toContain("last leg");
  expect(fx.cli(["finish", "feat-a"]).stdout).not.toContain("Closed 2");
});

test("two workers that stop together are reported together", async () => {
  const failing = effort("feat/b", [leg("plan", "echo first; echo 'no plan yet'; exit 4")]);
  const { fx, panes } = await working(effort("feat/a"), failing);
  const wait = fx.background(["wait"]);
  await waiting(fx, wait.pid);
  pass(fx, "feat-a");
  await Promise.all([fx.fire(panes["feat-a"]!, "Stop"), fx.fire(panes["feat-b"]!, "Stop")]);
  const { stdout } = await wait.done;
  expect(stdout).toContain("feat-a/1-plan is done.");
  const line = stdout.split("\n").find((text) => text.startsWith("feat-b/1-plan"))!;
  expect(line).toContain("needs attention");
  expect(line).toContain("no plan yet");
  expect(line).toContain(panes["feat-b"]!);
  expect(fx.cli(["status"]).stdout).toContain(`cook ${panes["feat-b"]} is waiting for attention`);
});

test("an event with no wait running is kept, and shown until a wait reports it", async () => {
  const { fx, panes } = await working(effort("feat/a"));
  pass(fx, "feat-a");
  await fx.fire(panes["feat-a"]!, "Stop");
  await until("there is an event", () => readEvents(fx.repo).length === 1);
  for (let i = 0; i < 2; i++) expect(fx.cli(["status"]).stdout).toContain("feat-a/1-plan is done.");
  expect(fx.hook("SessionStart", { source: "clear" }).stdout).toContain("feat-a/1-plan is done.");
  expect(fx.cli(["wait"]).stdout).toContain("feat-a/1-plan is done.");
  expect(fx.cli(["status"]).stdout).not.toContain("feat-a/1-plan is done.");
});

test("an event file that cannot be read is skipped", () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  fx.cli(["orchestrator"]);
  const events = join(fx.repo, ".soyer", "events");
  mkdirSync(events);
  writeFileSync(join(events, "1.json"), "{nope");
  writeFileSync(join(events, "2.json"), '{"kind":"nope"}');
  writeFileSync(join(events, "3.json.tmp"), "{");
  writeEvent(fx.repo, { kind: "done", effort: "gone", leg: "left-the-plan", pane: "%9" });
  expect(readEvents(fx.repo)).toHaveLength(1);
  expect(fx.cli(["wait"])).toMatchObject({ code: 0, stderr: "" });
  expect(leftovers(fx).sort()).toEqual(["1.json", "2.json", "3.json.tmp"]);
});

test("there is one wait at a time, and a stale pid file does not count", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  fx.cli(["orchestrator"]);
  // A process that is alive, but is not a wait.
  writeFileSync(pidFile(fx), `${process.pid}\n`);
  const first = fx.background(["wait"]);
  await waiting(fx, first.pid);
  const second = fx.cli(["wait"]);
  expect(second.code).toBe(0);
  expect(second.stdout).toContain("already waiting");
  expect(readFileSync(pidFile(fx), "utf8").trim()).toBe(String(first.pid));
  process.kill(first.pid, "SIGKILL");
  await first.done;
  const together = [fx.background(["wait"]), fx.background(["wait"])];
  const loser = await Promise.race(together.map((wait) => wait.done));
  expect(loser.code).toBe(0);
  const winner = Number(readFileSync(pidFile(fx), "utf8"));
  expect(together.map((wait) => wait.pid)).toContain(winner);
  writeEvent(fx.repo, { kind: "done", effort: "feat-a", leg: "plan", pane: "%9" });
  const outputs = await Promise.all(together.map((wait) => wait.done));
  expect(outputs.filter(({ stdout }) => stdout.includes("is done."))).toHaveLength(1);
});

test("a wait ends when the orchestrator's pane goes, and needs one to start", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const refused = fx.cli(["wait"]);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain("/soyer:orchestrator");
  fx.newWindow("other");
  fx.cli(["orchestrator"]);
  const wait = fx.background(["wait"]);
  await waiting(fx, wait.pid);
  fx.tmux("kill-pane", "-t", fx.pane);
  const { code, stdout } = await wait.done;
  expect(code).toBe(0);
  expect(stdout).toContain("pane is gone");
  expect(existsSync(pidFile(fx))).toBe(false);
});

test("a worker that exits is reported once, and again after a relaunch", async () => {
  const { fx, panes } = await working(effort("feat/a"));
  const pane = panes["feat-a"]!;
  const wait = fx.background(["wait"]);
  await waiting(fx, wait.pid);
  const from = Date.now();
  await fx.quit(pane);
  const { stdout, at } = await wait.done;
  expect(at - from).toBeLessThan(LIMIT_MS);
  expect(stdout).toContain("feat-a/1-plan exited");
  expect(stdout).toContain("launch feat-a");

  const next = fx.background(["wait"]);
  await waiting(fx, next.pid);
  await Bun.sleep(2500);
  expect(readEvents(fx.repo)).toEqual([]);
  expect(existsSync(pidFile(fx))).toBe(true);
  // The wait is watching throughout, so a relaunch must never look like an exit.
  fx.cli(["launch", "feat-a"]);
  await fx.workers(2);
  await begin(fx, pane);
  await Bun.sleep(1500);
  expect(existsSync(pidFile(fx))).toBe(true);
  await fx.quit(pane);
  expect((await next.done).stdout).toContain("feat-a/1-plan exited");
});

test("a worker whose leg is done can exit without a report", async () => {
  const { fx, panes } = await working(effort("feat/a", [leg("plan", "sleep 3")]));
  const wait = fx.background(["wait"]);
  await waiting(fx, wait.pid);
  await fx.fire(panes["feat-a"]!, "Stop");
  // It exits while its check is still running.
  await fx.quit(panes["feat-a"]!);
  const { stdout } = await wait.done;
  expect(stdout).toContain("is done.");
  expect(stdout).not.toContain("exited");
  const next = fx.background(["wait"]);
  await waiting(fx, next.pid);
  await Bun.sleep(2500);
  expect(existsSync(pidFile(fx))).toBe(true);
});

test("one permission prompt is one report, however many events it fires", async () => {
  const { fx, panes } = await working(effort("feat/a"));
  const pane = panes["feat-a"]!;
  const wait = fx.background(["wait"]);
  await waiting(fx, wait.pid);
  const from = Date.now();
  await fx.fire(pane, "PermissionRequest", { tool_name: "WebFetch" });
  const { stdout, at } = await wait.done;
  expect(at - from).toBeLessThan(LIMIT_MS);
  expect(stdout).toContain("feat-a/1-plan is waiting for an answer");
  expect(stdout).toContain("WebFetch");
  expect(stdout).toContain(pane);
  const again = { notification_type: "permission_prompt", message: "needs\nyou" };
  await fx.fire(pane, "Notification", again);
  expect(readEvents(fx.repo)).toEqual([]);
  await fx.fire(pane, "PostToolUse", { tool_name: "WebFetch" });
  await fx.fire(pane, "Notification", again);
  expect(readEvents(fx.repo)).toHaveLength(1);
  // One line per event, whatever the detail holds.
  const lines = fx.cli(["wait"]).stdout.split("\n");
  expect(lines.filter((line) => line.includes("needs") || line.includes("you"))).toHaveLength(1);
});

test("a prompt after a denied one is reported too", async () => {
  const { fx, panes } = await working(effort("feat/a"));
  const pane = panes["feat-a"]!;
  // Nothing fires between the prompts.
  await fx.fire(pane, "PermissionRequest", { tool_name: "WebFetch" });
  await fx.fire(pane, "PermissionRequest", { tool_name: "Bash" });
  await fx.fire(pane, "Notification", { notification_type: "permission_prompt", message: "x" });
  await fx.fire(pane, "PreToolUse", { tool_name: "AskUserQuestion" });
  await fx.fire(pane, "PermissionRequest", { tool_name: "AskUserQuestion" });
  await fx.fire(pane, "Notification", { notification_type: "elicitation_dialog", message: "y" });
  expect(readEvents(fx.repo).map(({ event }) => event.detail)).toEqual([
    "it wants to use WebFetch",
    "it wants to use Bash",
    "it asked a question",
    "y",
  ]);
});

test("a slow check and a worker that never starts are both reported in time", async () => {
  const slow = effort("feat/slow", [leg("plan", "sleep 25"), leg("build")]);
  const { fx, panes } = await launched(slow, effort("feat/stuck"));
  const launchedAt = Number(fx.option(panes["feat-stuck"]!, "@soyer_started_at")) * 1000;
  await begin(fx, panes["feat-slow"]!);
  const stoppedAt = Date.now();
  await fx.fire(panes["feat-slow"]!, "Stop");
  // The hook must not hold the worker up while the check runs.
  expect(Date.now() - stoppedAt).toBeLessThan(3000);
  expect(fx.cli(["status"]).stdout).toContain(`cook ${panes["feat-slow"]} is working`);
  const seen: { stdout: string; at: number }[] = [];
  while (!seen.some(({ stdout }) => stdout.includes("feat-slow/1-plan is done.")))
    seen.push(await fx.background(["wait"]).done);
  const time = (text: string) => {
    const matches = seen.filter(({ stdout }) => stdout.includes(text));
    expect(matches).toHaveLength(1);
    return matches[0]!.at;
  };
  expect(time("feat-stuck/1-plan has not started") - launchedAt).toBeLessThan(LIMIT_MS);
  expect(time("feat-slow/1-plan has stopped") - stoppedAt).toBeLessThan(LIMIT_MS);
  // 25 seconds after it stopped, plus what is allowed for noticing the end of the check.
  expect(time("feat-slow/1-plan is done.") - stoppedAt - 25_000).toBeLessThan(LIMIT_MS);
}, 60_000);

test("a check that cannot run, or does not end, needs attention", async () => {
  const { fx, panes } = await working(effort("feat/a", [leg("plan", "sleep 60")]));
  const pane = panes["feat-a"]!;
  const job = {
    ...{ root: fx.repo, effort: "feat-a", leg: "plan", pane },
    ...{ attempt: "1", turn: fx.option(pane, "@soyer_turn") },
  };
  await settle(job, { checkMs: 300, stillMs: 100 });
  const events = () => readEvents(fx.repo).map(({ event }) => event);
  expect(events().map((event) => event.kind)).toEqual(["still-checking", "needs-attention"]);
  expect(events()[1]!.detail).toContain("did not finish");
  expect(fx.option(pane, "@soyer_state")).toBe("attention");

  writeFileSync(fx.contractPath, "{nope");
  await fx.fire(pane, "Stop");
  await until("there is another event", () => events().length === 3);
  expect(events()[2]).toMatchObject({ kind: "needs-attention", effort: "feat-a", leg: "plan" });
  expect(events()[2]!.detail).toContain("not valid JSON");
  expect(fx.cli(["wait"])).toMatchObject({ code: 1 });
  expect(events()).toHaveLength(3);
});

/** Makes tmux refuse to change a worker's state this many times. */
function refuseChanges(fx: Fixture, times: number) {
  const real = Bun.which("tmux", { PATH: process.env.PATH! })!;
  const count = join(fx.root, "refusals");
  writeFileSync(count, "x".repeat(times));
  const script = `#!/bin/sh
left=$(cat "${count}")
case "$*" in *if-shell*)
  if [ -n "$left" ]; then printf %s "\${left#x}" > "${count}"; echo busy >&2; exit 1; fi ;;
esac
exec "${real}" "$@"
`;
  writeFileSync(join(fx.root, "bin", "tmux"), script, { mode: 0o755 });
}

test("a result survives a tmux that fails for a moment", async () => {
  const { fx, panes } = await working(effort("feat/a"));
  const pane = panes["feat-a"]!;
  pass(fx, "feat-a");
  const turn = fx.option(pane, "@soyer_turn");
  refuseChanges(fx, 1);
  await settle({ root: fx.repo, effort: "feat-a", leg: "plan", pane, attempt: "1", turn });
  expect(fx.option(pane, "@soyer_state")).toBe("done");
  expect(readEvents(fx.repo).map(({ event }) => event.kind)).toEqual(["done"]);
});

test("a result that tmux never takes still gets an event, but not that it is done", async () => {
  const { fx, panes } = await working(effort("feat/a"));
  const pane = panes["feat-a"]!;
  pass(fx, "feat-a");
  const turn = fx.option(pane, "@soyer_turn");
  refuseChanges(fx, 100);
  await settle({ root: fx.repo, effort: "feat-a", leg: "plan", pane, attempt: "1", turn });
  const events = readEvents(fx.repo).map(({ event }) => event);
  expect(events).toMatchObject([{ kind: "needs-attention", effort: "feat-a", leg: "plan" }]);
  expect(events[0]!.detail).toContain("busy");
});

test("a check whose process died needs attention once it is overdue", async () => {
  const { fx, panes } = await working(effort("feat/a"), effort("feat/b"));
  const now = Math.floor(Date.now() / 1000);
  fx.tag(panes["feat-a"]!, { settling: String(now - 3600) });
  fx.tag(panes["feat-b"]!, { settling: String(now - 60) });
  const { stdout } = fx.cli(["status"]);
  expect(stdout).toContain(`cook ${panes["feat-a"]} is waiting for attention`);
  expect(stdout).toContain(`cook ${panes["feat-b"]} is working`);
  const news = fx.cli(["wait"]).stdout;
  expect(news).toContain("feat-a/1-plan needs attention");
  expect(news).not.toContain("feat-b");
  expect(fx.option(panes["feat-a"]!, "@soyer_state")).toBe("attention");
  expect(fx.option(panes["feat-b"]!, "@soyer_state")).toBe("working");
  // It is reported once.
  const next = fx.background(["wait"]);
  await waiting(fx, next.pid);
  await Bun.sleep(2500);
  expect(existsSync(pidFile(fx))).toBe(true);
});

test("a check does not count as part of the worker", async () => {
  const check = 'test -z "$SOYER_EFFORT$SOYER_LEG$SOYER_ROOT"';
  const { fx, panes } = await working(effort("feat/a", [leg("plan", check)]));
  await fx.fire(panes["feat-a"]!, "Stop");
  expect(fx.cli(["wait"]).stdout).toContain("feat-a/1-plan is done.");
});

test("a result is kept for a closed pane only if the leg is done", async () => {
  const { fx, panes } = await working(effort("feat/a"), effort("feat/b"));
  pass(fx, "feat-a");
  for (const id of ["feat-a", "feat-b"]) {
    const pane = panes[id]!;
    const turn = fx.option(pane, "@soyer_turn");
    fx.tmux("kill-pane", "-t", pane);
    await settle({ root: fx.repo, effort: id, leg: "plan", pane, attempt: "1", turn });
  }
  expect(readEvents(fx.repo).map(({ event }) => event)).toMatchObject([
    { kind: "done", effort: "feat-a" },
  ]);
});

test("the worker hooks leave every other session alone", async () => {
  const { fx, panes } = await working(effort("feat/a"));
  const pane = panes["feat-a"]!;
  const mine = { SOYER_ROOT: fx.repo, SOYER_EFFORT: "feat-a", SOYER_LEG: "plan" };
  const silent = { code: 0, stdout: "", stderr: "" };
  const before = fx.option(pane, "@soyer_turn");
  for (const options of [
    { pane },
    { pane, env: { ...mine, SOYER_LEG: "build" } },
    { pane, env: { ...mine, SOYER_ROOT: "/somewhere/else" } },
    { pane: fx.newWindow("x"), env: mine },
    { pane: null, env: mine },
  ])
    for (const event of ["Stop", "PermissionRequest", "PostToolUse"])
      expect(fx.hook(event, { tool_name: "Bash" }, options)).toEqual(silent);
  expect(fx.option(pane, "@soyer_turn")).toBe(before);
  expect(fx.option(pane, "@soyer_state")).toBe("working");
  expect(readEvents(fx.repo)).toEqual([]);
  // A failure must never block the worker, which exit code 2 would.
  fx.restrictPath(["tmux"]);
  const broken = fx.hook("Stop", {}, { pane, env: mine });
  expect(broken).toMatchObject({ code: 0, stdout: "" });
  expect(broken.stderr).toContain("bun");
});

test("waiting needs no approval", () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const input = { tool_name: "Bash", tool_input: { command: `${COMMAND} wait` } };
  expect(fx.hook("PreToolUse", input)).toEqual({ code: 0, stdout: "", stderr: "" });
});
