import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  closeAll,
  createFixture,
  effort,
  type ExecOptions,
  type Fixture,
  leg,
  openOrchestrator,
  TEST_TIMEOUT,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** The section about cooks, without its heading. */
function tree(text: string): string[] {
  const section = text.split("\n\n").find((part) => part.startsWith("Cooks:\n"));
  return section!.trimEnd().split("\n").slice(1);
}
function status(fx: Fixture, options?: ExecOptions): string {
  const result = fx.cli(["status"], options);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  return result.stdout;
}
/** A claude that has registered. */
async function cookIn(fx: Fixture, options: Parameters<Fixture["openCook"]>[0]) {
  const cook = await fx.openCook(options);
  await fx.fire(cook.pane, "SessionStart", { source: "startup" });
  return cook;
}
const WARNING = "before Soyer was installed or updated";

test("every cook is listed once, under its parent, in status and the brief", async () => {
  const fx = createFixture();
  fx.writeContract({
    efforts: [effort("feat/b", [leg("plan", "true"), leg("build", "false")]), effort("feat/a")],
  });
  const soyer = await openOrchestrator(fx);
  fx.cli(["start", "feat-b"], { pane: soyer.pane });
  const plan = (await fx.workers(1))[0]!.pane;
  fx.tag(plan, { state: "done" });
  fx.cli(["launch", "feat-b"], { pane: soyer.pane });
  const build = (await fx.workers(2)).find((cook) => cook.leg === "build")!.pane;
  await fx.fire(build, "SessionStart", { source: "startup" });
  // A cook of this project in another tmux session still belongs to it. Its claude has exited.
  const far = fx.newSession("two");
  fx.tag(far, { root: fx.repo, effort: "feat-a", leg: "plan", number: "1", state: "working" });
  fx.tmux("set-option", "-p", "-t", far, "remain-on-exit", "on");
  fx.tmux("respawn-pane", "-k", "-t", far, "true");
  await Bun.sleep(200);

  const notes = await cookIn(fx, { window: "notes" });
  await cookIn(fx, { window: "elsewhere", session: "two" });
  // The same pane twice in tmux's list.
  const window = fx.tmux("display-message", "-p", "-t", notes.pane, "#{window_id}");
  fx.tmux("link-window", "-d", "-s", window, "-t", "two:9");
  // Another project's cook in this tmux session.
  const guest = fx.newWindow("guest");
  const theirs = { root: "/work/other", effort: "feat-x", leg: "test", number: "2" };
  fx.tag(guest, { ...theirs, state: "attention" });

  const expected = [
    `- Soyer: pane ${soyer.pane} (this project's orchestrator)`,
    "  - feat-a",
    `    - leg 1, plan: pane ${far}, exited`,
    "  - feat-b",
    `    - leg 2, build: pane ${build}, working`,
    `    - leg 1, plan: pane ${plan}, idle`,
    `  - opened by hand: pane ${notes.pane} in window notes, open`,
    `- project other: feat-x, leg 2, test: pane ${guest}, waiting for attention`,
  ];
  expect(tree(status(fx, { pane: soyer.pane }))).toEqual(expected);
  // It does not depend on who asks.
  expect(tree(status(fx, { pane: far }))).toEqual(expected);
  const { stdout } = await fx.fire(soyer.pane, "SessionStart", { source: "clear" });
  const brief = JSON.parse(stdout).hookSpecificOutput.additionalContext as string;
  expect(tree(brief)).toEqual(expected);
});

test("legs are listed under their lead, until it exits", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a"), effort("feat/b")] });
  const soyer = await openOrchestrator(fx);
  const cook = (tags: Record<string, string>) => {
    const pane = fx.newWindow("x");
    fx.tag(pane, { root: fx.repo, effort: "feat-a", ...tags });
    return pane;
  };
  const plan = cook({ leg: "plan", number: "1", state: "done" });
  const lead = cook({ role: "lead", leg: "", state: "idle" });
  const build = cook({ leg: "build", number: "2", state: "working" });
  const unled = cook({ effort: "feat-b", leg: "plan", number: "1", state: "working" });
  const ours = `- Soyer: pane ${soyer.pane} (this project's orchestrator)`;
  const other = ["  - feat-b", `    - leg 1, plan: pane ${unled}, working`];
  expect(tree(status(fx, { pane: soyer.pane }))).toEqual([
    ours,
    "  - feat-a",
    `    - lead: pane ${lead}, waiting for its legs`,
    `      - leg 2, build: pane ${build}, working`,
    `      - leg 1, plan: pane ${plan}, idle`,
    ...other,
  ]);
  fx.tmux("set-option", "-p", "-t", lead, "remain-on-exit", "on");
  fx.tmux("respawn-pane", "-k", "-t", lead, "true");
  const dead = () => fx.tmux("display-message", "-p", "-t", lead, "#{pane_dead}") === "1";
  while (!dead()) await Bun.sleep(20);
  expect(tree(status(fx, { pane: soyer.pane }))).toEqual([
    ours,
    "  - feat-a",
    `    - lead: pane ${lead}, exited`,
    `    - leg 2, build: pane ${build}, working`,
    `    - leg 1, plan: pane ${plan}, idle`,
    ...other,
  ]);
});

test("without an orchestrator, it says so and uses the session that asks", async () => {
  const fx = createFixture();
  fx.writeContract({});
  const other = fx.addRepo("other");
  const two = fx.newSession("two");
  const near = await cookIn(fx, {});
  const far = await cookIn(fx, { session: "two" });
  const nobody = "- Soyer: this project has no orchestrator now";
  const open = (pane: string) => `  - opened by hand: pane ${pane} in window notes, open`;
  expect(tree(status(fx))).toEqual([nobody, open(near.pane)]);
  expect(tree(status(fx, { pane: two }))).toEqual([nobody, open(far.pane)]);
  expect(tree(status(fx, { pane: null }))).toEqual([nobody]);
  // Somebody else's orchestrator is not this project's.
  const theirs = await openOrchestrator(fx, { cwd: other });
  expect(tree(status(fx))).toEqual([
    nobody,
    open(near.pane),
    `- project other: pane ${theirs.pane} (its orchestrator)`,
  ]);
});

test("a cook that quit is not listed, and neither is its orchestrator", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx, { shell: true });
  const cook = await cookIn(fx, { shell: true });
  for (const { pane } of [soyer, cook]) await fx.order(pane, "exit 0");
  await Bun.sleep(300);
  expect(tree(status(fx, { pane: soyer.pane }))).toEqual([
    "- Soyer: this project has no orchestrator now",
  ]);
});

test("sessions that have not registered are counted in one warning", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const soyer = await openOrchestrator(fx);
  const first = await fx.openCook();
  const second = await fx.openCook({ shell: true });
  fx.newSession("two");
  await fx.openCook({ session: "two" });
  // One that Soyer has just launched will register by itself.
  fx.cli(["start", "feat-a"], { pane: soyer.pane });
  await fx.workers(1);
  const before = status(fx);
  expect(before).toContain("2 Claude sessions in this tmux session");
  expect(before.split(WARNING)).toHaveLength(2);
  expect(tree(before).join()).not.toContain("opened by hand");
  for (const { pane } of [first, second]) await fx.fire(pane, "UserPromptSubmit", { prompt: "hi" });
  const after = status(fx);
  expect(after).not.toContain(WARNING);
  expect(tree(after).filter((line) => line.includes("opened by hand"))).toHaveLength(2);
});

test("without ps, status still works and says what it cannot know", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const cook = await cookIn(fx, {});
  writeFileSync(join(fx.root, "bin", "ps"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const text = status(fx);
  expect(tree(text)).toEqual([
    `- Soyer: pane ${soyer.pane} (this project's orchestrator)`,
    `  - opened by hand: pane ${cook.pane} in window notes, open`,
  ]);
  expect(text).toContain("may still be listed");
});
