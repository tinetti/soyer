import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  alive,
  closeAll,
  createFixture,
  type Fixture,
  openOrchestrator,
  orchestrators,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** Everything that a refused takeover must leave as it was. */
const snapshot = (fx: Fixture) => [
  fx.tmux(
    ...["list-panes", "-a", "-F"],
    "#{pane_id} #{pane_pid} #{pane_dead} #{automatic-rename} #{remain-on-exit} " +
      "#{@soyer_role} #{@soyer_root} #{@soyer_orchestrator} #{@soyer_told} #{@soyer_told_who} #{@soyer_news}",
  ),
  existsSync(fx.contractPath),
  existsSync(join(fx.repo, ".soyer", "wait.pid")),
];

/** Tries to take over the project in `cwd` and expects a refusal that changes nothing. */
function refused(fx: Fixture, pane: string, cwd = fx.repo): string {
  const before = snapshot(fx);
  const result = fx.cli(["orchestrator"], { pane, cwd });
  expect(result).toMatchObject({ code: 1, stdout: "" });
  expect(snapshot(fx)).toEqual(before);
  return result.stderr;
}

test("refuses when a claude runs there that may or may not be the orchestrator", async () => {
  const fx = createFixture();
  const old = await fx.openCook({ shell: true });
  // As an earlier version of Soyer left it, without the pid of the orchestrator's claude.
  fx.tag(old.pane, { role: "orchestrator", root: fx.repo });
  const own = await fx.openCook();
  expect(refused(fx, own.pane)).toContain(`Quit it in pane ${old.pane}`);
  // A prompt there proves nothing.
  await fx.fire(old.pane, "UserPromptSubmit", { prompt: "hi" });
  expect(refused(fx, own.pane)).toContain(`Quit it in pane ${old.pane}`);
  expect(alive(old.pid)).toBe(true);
  // What the message asks for does help.
  await fx.order(old.pane, "exit 0");
  await until("it has exited", () => !alive(old.pid));
  expect(fx.cli(["orchestrator"], { pane: own.pane }).code).toBe(0);
});

for (const start of ["nothing", "SessionStart", "UserPromptSubmit", "PostToolUse"])
  test(`a later claude for another project in its pane survives, after ${start}`, async () => {
    const fx = createFixture();
    const other = fx.addRepo("other");
    const old = await openOrchestrator(fx, { shell: true });
    await fx.order(old.pane, "exit 0");
    await until("the old claude has exited", () => !alive(old.pid));
    const later = await fx.openCook({ pane: old.pane });
    if (start !== "nothing") {
      await fx.fire(old.pane, start, {
        source: "startup",
        prompt: "hi",
        tool_name: "Read",
        cwd: other,
      });
      // It ended the role, and is an ordinary cook.
      expect(orchestrators(fx)).toEqual([]);
      expect(fx.option(old.pane, "@soyer_cook")).toBe(String(later.pid));
    }
    const own = await openOrchestrator(fx);
    expect(alive(later.pid)).toBe(true);
    expect(fx.option(old.pane, "remain-on-exit")).toBe("");
    expect(orchestrators(fx)).toEqual([`${own.pane} ${fx.repo}`]);
  });

test("a later claude there that was briefed as Soyer is the orchestrator, and is stopped", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx, { shell: true });
  await fx.order(old.pane, "exit 0");
  await until("the old claude has exited", () => !alive(old.pid));
  const later = await fx.openCook({ pane: old.pane });
  const brief = await fx.fire(old.pane, "SessionStart", { source: "resume" });
  expect(brief.stdout).toContain("You are Soyer");
  await openOrchestrator(fx);
  expect(alive(later.pid)).toBe(false);
});

/** Makes ps fail while `act` runs, for every hook or only for the one in `script`. */
async function withoutPs<T>(fx: Fixture, script: string, act: () => Promise<T>): Promise<T> {
  const ps = join(fx.root, "bin", "ps");
  const other = `case "$(/bin/ps -o command= -p $PPID)" in *${script}*) exit 1;; esac`;
  writeFileSync(ps, `#!/bin/sh\n${other}\nexec /bin/ps "$@"\n`, { mode: 0o755 });
  try {
    return await act();
  } finally {
    rmSync(ps);
  }
}

for (const source of ["startup", "resume"])
  test(`the role goes with the brief, even if ps fails once (${source})`, async () => {
    const fx = createFixture();
    fx.newSession("two");
    const old = await openOrchestrator(fx, { shell: true });
    await fx.order(old.pane, "exit 0");
    await until("the old claude has exited", () => !alive(old.pid));
    const later = await fx.openCook({ pane: old.pane });
    const brief = await withoutPs(fx, "", () => fx.fire(old.pane, "SessionStart", { source }));
    expect(brief.stdout).toContain("You are Soyer");
    await fx.fire(old.pane, "UserPromptSubmit", { prompt: "hi" });
    // It is Soyer, but nobody knows its pid, so a takeover must not pass it by.
    expect(fx.cli(["status"], { pane: old.pane }).stdout).toContain(`- Soyer: pane ${old.pane}`);
    const own = await fx.openCook({ session: "two" });
    expect(refused(fx, own.pane)).toContain(`Quit it in pane ${old.pane}`);
    expect(alive(later.pid)).toBe(true);
    // Its next start settles it.
    await fx.fire(old.pane, "SessionStart", { source: "clear" });
    expect(fx.cli(["orchestrator"], { pane: own.pane }).code).toBe(0);
    expect(alive(later.pid)).toBe(false);
  });

test("the role goes with the brief when only the cook hook fails", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx, { shell: true });
  await fx.order(old.pane, "exit 0");
  await until("the old claude has exited", () => !alive(old.pid));
  const later = await fx.openCook({ pane: old.pane });
  const brief = await withoutPs(fx, "cook.ts", () =>
    fx.fire(old.pane, "SessionStart", { source: "startup" }),
  );
  expect(brief.stdout).toContain("You are Soyer");
  expect(fx.option(old.pane, "@soyer_orchestrator")).toBe(String(later.pid));
  await openOrchestrator(fx);
  expect(alive(later.pid)).toBe(false);
});

test("the orchestrator stays known when ps fails while it clears its conversation", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  await withoutPs(fx, "", () => fx.fire(soyer.pane, "SessionStart", { source: "clear" }));
  expect(fx.option(soyer.pane, "@soyer_orchestrator")).toBe(String(soyer.pid));
});

test("a later claude there takes the role itself by asking for it", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx, { shell: true });
  await fx.order(old.pane, "exit 0");
  await until("the old claude has exited", () => !alive(old.pid));
  const later = await openOrchestrator(fx, { pane: old.pane });
  await openOrchestrator(fx);
  expect(alive(later.pid)).toBe(false);
});

test("the orchestrator keeps its role while it works in another project's folder", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  const soyer = await openOrchestrator(fx);
  await fx.fire(soyer.pane, "PostToolUse", { tool_name: "Bash", cwd: other });
  await fx.fire(soyer.pane, "UserPromptSubmit", { prompt: "hi", cwd: other });
  expect(orchestrators(fx)).toEqual([`${soyer.pane} ${fx.repo}`]);
  await openOrchestrator(fx);
  expect(alive(soyer.pid)).toBe(false);
});

test("refuses when two claudes run side by side there", async () => {
  const fx = createFixture();
  const pane = fx.newWindow("both");
  fx.tmux("send-keys", "-t", pane, `STUB_NAME=beside ${fx.root}/bin/claude beside &`, "Enter");
  const old = await fx.openCook({ pane });
  await fx.fire(pane, "UserPromptSubmit", { prompt: "hi" });
  expect(fx.option(pane, "@soyer_cook")).toBe(String(old.pid));
  fx.tag(pane, { role: "orchestrator", root: fx.repo, orchestrator: String(old.pid) });
  const own = await fx.openCook();
  const message = refused(fx, own.pane);
  expect(message).toContain("side by side");
  expect(message).toContain(pane);
  expect(alive(old.pid)).toBe(true);
});

test("one doubtful orchestrator protects the other one too", async () => {
  const fx = createFixture();
  fx.newSession("two");
  const other = fx.addRepo("other");
  const known = await openOrchestrator(fx, { cwd: other });
  const unknown = await fx.openCook({ session: "two" });
  fx.tag(unknown.pane, { role: "orchestrator", root: fx.repo });
  const own = await fx.openCook();
  refused(fx, own.pane);
  expect([alive(known.pid), alive(unknown.pid)]).toEqual([true, true]);
});

test("a claude inside the orchestrator's does not get in the way", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  await fx.nest(old.pane, "inner");
  const own = await openOrchestrator(fx);
  expect(alive(old.pid)).toBe(false);
  expect(orchestrators(fx)).toEqual([`${own.pane} ${fx.repo}`]);
});

test("one that does not exit keeps the role, and the next try needs only that one", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  fx.newSession("two");
  const stubborn = await openOrchestrator(fx, { session: "two" });
  const willing = await openOrchestrator(fx, { cwd: other });
  await fx.order(stubborn.pane, `trap '' TERM; touch '${join(fx.root, "trapped")}'`);
  await until("SIGTERM is ignored", () => existsSync(join(fx.root, "trapped")));
  const own = await fx.openCook();
  const from = Date.now();
  const failed = fx.cli(["orchestrator"], { pane: own.pane });
  expect(Date.now() - from).toBeLessThan(12_000);
  expect(failed).toMatchObject({ code: 1, stdout: "" });
  expect(failed.stderr).toContain(`the orchestrator in pane ${stubborn.pane} `);
  expect(failed.stderr).toContain("did not exit");
  expect(failed.stderr).toContain(`The one in pane ${willing.pane} `);
  expect([alive(stubborn.pid), alive(willing.pid)]).toEqual([true, false]);
  expect(orchestrators(fx)).toContain(`${stubborn.pane} ${fx.repo}`);
  expect(orchestrators(fx).join()).not.toContain(`${own.pane} `);
  await fx.order(stubborn.pane, "trap - TERM");
  await Bun.sleep(300);
  expect(fx.cli(["orchestrator"], { pane: own.pane }).code).toBe(0);
  expect(orchestrators(fx)).toEqual([`${own.pane} ${fx.repo}`]);
});

test("fails when somebody else takes the role while the old one is exiting", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  await fx.order(old.pane, `trap '' TERM; touch '${join(fx.root, "trapped")}'`);
  await until("SIGTERM is ignored", () => existsSync(join(fx.root, "trapped")));
  const own = await fx.openCook();
  const takeover = fx.background(["orchestrator"], { pane: own.pane });
  await until("the takeover is waiting", () => fx.option(old.pane, "remain-on-exit") === "on");
  const winner = fx.newWindow("winner");
  fx.tag(winner, { role: "orchestrator", root: fx.repo });
  await fx.order(old.pane, "exit 0");
  const { code, stderr } = await takeover.done;
  expect(code).toBe(1);
  expect(stderr).toContain(`pane ${winner} `);
  expect(stderr).toContain("at the same moment");
  expect(orchestrators(fx).join()).not.toContain(`${own.pane} `);
});

test("without a list of processes it refuses rather than guesses", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  const own = await fx.openCook();
  writeFileSync(join(fx.root, "bin", "ps"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(refused(fx, own.pane)).toContain("ps");
  expect(alive(old.pid)).toBe(true);
});
