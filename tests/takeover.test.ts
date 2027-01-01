import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  alive,
  becomeSoyer,
  closeAll,
  createFixture,
  effort,
  type Fixture,
  openOrchestrator,
  orchestrators,
  TEST_TIMEOUT,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const LIMIT_MS = 10_000;

const show = (fx: Fixture, pane: string, format: string) =>
  fx.tmux("display-message", "-p", "-t", pane, format);
const news = (fx: Fixture) => show(fx, fx.pane, "#{@soyer_news}");

/** Takes over from a pane, and checks how long that took. */
function takeOver(fx: Fixture, pane: string, cwd = fx.repo): string {
  const from = Date.now();
  const result = becomeSoyer(fx, { pane, cwd });
  expect(result).toMatchObject({ code: 0, stderr: "" });
  expect(Date.now() - from).toBeLessThan(LIMIT_MS);
  return result.stdout;
}

for (const [how, shell] of [
  ["tmux", false],
  ["a shell", true],
] as const)
  test(`replaces the orchestrator of its session when ${how} started its claude`, async () => {
    const fx = createFixture();
    const old = await openOrchestrator(fx, { shell });
    const own = await fx.openCook();
    const text = takeOver(fx, own.pane);
    expect(orchestrators(fx)).toEqual([`${own.pane} ${fx.repo}`]);
    expect(alive(old.pid)).toBe(false);
    expect(alive(own.pid)).toBe(true);
    expect(show(fx, old.pane, "#{pane_id} #{pane_dead}")).toBe(`${old.pane} ${shell ? 0 : 1}`);
    const [first] = text.split("\n");
    expect(first).toContain(`pane ${old.pane} in window Soyer`);
    expect(first).toContain("claude --resume");
    expect(text).toContain("You are Soyer");
    expect(text).not.toContain("/rename");
  });

test("replaces both the project's orchestrator elsewhere and the session's own", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  fx.newSession("two");
  const ofProject = await openOrchestrator(fx, { session: "two" });
  const ofSession = await openOrchestrator(fx, { cwd: other });
  expect(orchestrators(fx)).toHaveLength(2);
  const own = await fx.openCook();
  const lines = takeOver(fx, own.pane).split("\n");
  expect(orchestrators(fx)).toEqual([`${own.pane} ${fx.repo}`]);
  for (const old of [ofProject, ofSession]) {
    expect(alive(old.pid)).toBe(false);
    expect(show(fx, old.pane, "#{pane_dead}")).toBe("1");
    expect(lines.slice(0, 2).some((line) => line.includes(`pane ${old.pane} `))).toBe(true);
  }
});

test("leaves another project's orchestrator in another session alone", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  fx.newSession("two");
  const neighbour = await openOrchestrator(fx, { session: "two", cwd: other });
  const own = await openOrchestrator(fx);
  expect(own.stdout).toStartWith("You are Soyer");
  expect(alive(neighbour.pid)).toBe(true);
  expect(orchestrators(fx)).toEqual(
    [`${neighbour.pane} ${other}`, `${own.pane} ${fx.repo}`].sort(),
  );
});

test("a window that is linked into this session counts as part of it", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  fx.newSession("two");
  const neighbour = await openOrchestrator(fx, { session: "two", cwd: other });
  const window = show(fx, neighbour.pane, "#{window_id}");
  const target = `${show(fx, fx.pane, "#{session_name}")}:9`;
  fx.tmux("link-window", "-d", "-s", window, "-t", target);
  const { stdout } = await openOrchestrator(fx);
  expect(alive(neighbour.pid)).toBe(false);
  expect(stdout.match(/^Replaced/gm)).toHaveLength(1);
});

test("running it again in the same pane only briefs again", async () => {
  const fx = createFixture();
  const own = await openOrchestrator(fx);
  const before = news(fx);
  expect(takeOver(fx, own.pane)).toStartWith("You are Soyer");
  expect(news(fx)).toBe(before);
  expect(alive(own.pid)).toBe(true);
  expect(orchestrators(fx)).toEqual([`${own.pane} ${fx.repo}`]);
});

test("a pane can move on to another project, and hears what it left", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  const own = await openOrchestrator(fx);
  const before = news(fx);
  const text = takeOver(fx, own.pane, other);
  expect(text).toContain(`the project ${fx.repo} has no Soyer now.`);
  expect(orchestrators(fx)).toEqual([`${own.pane} ${other}`]);
  expect(Number(news(fx))).toBe(Number(before) + 1);
  expect(alive(own.pid)).toBe(true);
});

test("a role left in a pane without a claude is cleared, and nothing is signalled", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  const quit = await openOrchestrator(fx, { shell: true });
  await fx.order(quit.pane, "exit 0");
  const dead = fx.newWindow("dead");
  fx.tmux("set-option", "-p", "-t", dead, "remain-on-exit", "on");
  fx.tmux("respawn-pane", "-k", "-t", dead, "true");
  // The pid of a dead pane tells nothing, and neither does a tag that is left there.
  fx.tag(dead, { role: "orchestrator", root: other, cook: String(process.pid) });
  const shell = show(fx, quit.pane, "#{pane_pid}");
  const own = await openOrchestrator(fx);
  expect(orchestrators(fx)).toEqual([`${own.pane} ${fx.repo}`]);
  expect(own.stdout.match(/^Replaced .* had already ended/gm)).toHaveLength(2);
  expect(alive(Number(shell))).toBe(true);
});

test("the window name moves along, also between panes of one window", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx, { shell: true });
  const own = await openOrchestrator(fx);
  const naming = (pane: string) =>
    fx.tmux("show-options", "-w", "-A", "-v", "-t", pane, "automatic-rename");
  expect(show(fx, own.pane, "#{window_name}")).toBe("Soyer");
  expect([naming(old.pane), naming(own.pane)]).toEqual(["on", "off"]);
  const beside = fx.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", own.pane, "sh");
  takeOver(fx, beside);
  expect(show(fx, beside, "#{window_name}")).toBe("Soyer");
  expect(naming(beside)).toBe("off");
  expect(alive(own.pid)).toBe(false);
});

test("the window of a Soyer whose pane is dead says so, until the next Soyer is there", async () => {
  const fx = createFixture();
  fx.tmux("set-option", "-g", "automatic-rename", "on");
  const old = await openOrchestrator(fx);
  const own = await openOrchestrator(fx);
  expect(show(fx, old.pane, "#{pane_dead}")).toBe("1");
  const name = () => show(fx, old.pane, "#{window_name}");
  expect(name()).toBe("Previous Soyer");
  // tmux names a window after its pane's folder, and a dead pane has none.
  await Bun.sleep(1000);
  expect(name()).toBe("Previous Soyer");
  expect(show(fx, own.pane, "#{window_name}")).toBe("Soyer");
  fx.tmux("respawn-pane", "-t", old.pane, "sh");
  await openOrchestrator(fx, { pane: old.pane });
  expect(name()).toBe("Soyer");
  expect(show(fx, own.pane, "#{window_name}")).toBe("Previous Soyer");
});

test("warns about a project whose cooks are left without an orchestrator", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  const old = await openOrchestrator(fx);
  const cook = fx.newWindow("feat-a");
  fx.tag(cook, { root: fx.repo, effort: "feat-a", leg: "plan", state: "working" });
  const own = await openOrchestrator(fx, { cwd: other });
  expect(alive(old.pid)).toBe(false);
  expect(own.stdout).toContain(
    `the project ${fx.repo} has no Soyer now, but still has cooks in ${cook}`,
  );
  // Its plan is left as it was.
  expect(existsSync(fx.contractPath)).toBe(true);
  expect(existsSync(join(other, ".soyer", "contract.json"))).toBe(true);
});

test("an old orchestrator that is gone, tags and all, does not matter", async () => {
  const fx = createFixture();
  fx.writeContract({ goal: "Keep me", efforts: [effort("feat/a")] });
  const old = await openOrchestrator(fx);
  fx.tmux("kill-pane", "-t", old.pane);
  const own = await openOrchestrator(fx);
  expect(own.stdout).toStartWith("You are Soyer");
  expect(own.stdout).toContain("Keep me");
});
