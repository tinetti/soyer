import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  openOrchestrator,
  TEST_TIMEOUT,
  told,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const inSession = (branch: string, session: string) => ({ ...effort(branch), session });

function project(...efforts: ReturnType<typeof effort>[]): Fixture {
  const fx = createFixture();
  fx.writeContract({ efforts });
  expect(fx.cli(["orchestrator"]).code).toBe(0);
  return fx;
}

function run(fx: Fixture, ...args: string[]): string {
  const result = fx.cli(args);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  return result.stdout;
}

/** Every window on the server, as its session and its name. */
const windows = (fx: Fixture) =>
  fx.tmux("list-windows", "-a", "-F", "#{session_name} > #{window_name}").split("\n").sort();

test("start creates the session with only the effort's window in it", async () => {
  const fx = project(inSession("feat/a", "work"));
  const before = fx.tmux("display-message", "-p", "-t", "0:", "#{window_id}");
  const text = run(fx, "start", "feat-a");
  const [worker] = await fx.workers(1);
  expect(worker).toMatchObject({
    cwd: join(fx.repo, ".worktrees", "feat-a"),
    nesting: "unsetunset",
    root: fx.repo,
    effort: "feat-a",
    leg: "plan",
  });
  expect(text).toContain(`in pane ${worker!.pane} of the tmux session work`);
  expect(windows(fx)).toEqual(["0 > Soyer", "work > feat-a"]);
  expect(fx.geometry(worker!.pane)).toHaveLength(1);
  expect(fx.option(worker!.pane, "remain-on-exit")).toBe("on");
  const option = (name: string) => fx.tmux("show-options", "-w", "-v", "-t", worker!.pane, name);
  expect(option("@soyer_window_effort")).toBe("feat-a");
  expect(option("pane-border-status")).toBe("top");
  expect(fx.tmux("display-message", "-p", "-t", "0:", "#{window_id}")).toBe(before);
});

test("what the user opens in a created session later is not taken for a cook", async () => {
  const fx = project(inSession("feat/a", "work"));
  run(fx, "start", "feat-a");
  await fx.workers(1);
  expect(fx.tmux("show-environment", "-t", "=work")).not.toContain("SOYER_");
  // The worktree will be removed one day.
  expect(fx.tmux("display-message", "-p", "-t", "=work:", "#{session_path}")).toBe(fx.repo);
});

test("an existing session gets the window, and the next leg and a lead join it", async () => {
  const fx = project(inSession("feat/a", "work"));
  fx.newSession("work");
  fx.tmux("rename-window", "-t", "=work:", "mine");
  run(fx, "start", "feat-a");
  const first = (await fx.workers(1))[0]!;
  const expected = ["0 > Soyer", "work > feat-a", "work > mine"];
  expect(windows(fx)).toEqual(expected);
  writeFileSync(join(first.cwd, "plan.done"), "");
  expect(run(fx, "launch", "feat-a")).toContain("of the tmux session work");
  run(fx, "launch", "feat-a", "--lead");
  await fx.workers(3);
  expect(windows(fx)).toEqual(expected);
  expect(fx.geometry(first.pane)).toHaveLength(3);
});

test("a lead can open the session too", async () => {
  const fx = project(inSession("feat/a", "work"));
  run(fx, "start", "feat-a", "--lead");
  expect((await fx.workers(1))[0]).toMatchObject({ lead: "1", leg: "" });
  expect(windows(fx)).toEqual(["0 > Soyer", "work > feat-a"]);
});

test("Soyer's own session gets the window beside Soyer, as without the field", () => {
  const fx = project(inSession("feat/a", "0"));
  fx.newWindow("last");
  run(fx, "start", "feat-a");
  const names = fx.tmux("list-windows", "-t", "=0:", "-F", "#{window_name}").split("\n");
  expect(names).toEqual(["Soyer", "feat-a", "last"]);
});

test("a window that exists elsewhere is kept, and the reply says where it is", async () => {
  const fx = project(effort("feat/a"));
  expect(run(fx, "start", "feat-a")).not.toContain("tmux session");
  const first = (await fx.workers(1))[0]!;
  writeFileSync(join(first.cwd, "plan.done"), "");
  fx.writeContract({ efforts: [inSession("feat/a", "work")] });
  expect(run(fx, "launch", "feat-a")).toContain("of the tmux session 0");
  await fx.workers(2);
  expect(windows(fx)).toEqual(["0 > Soyer", "0 > feat-a"]);
  // Once it is gone, the next one opens where the plan says.
  fx.tmux("kill-window", "-t", first.pane);
  run(fx, "launch", "feat-a");
  await fx.workers(3);
  expect(windows(fx)).toEqual(["0 > Soyer", "work > feat-a"]);
});

test("a name that starts like another session's gets its own session", () => {
  const fx = project(inSession("feat/a", "work"), inSession("feat/b", "wor"));
  run(fx, "start", "feat-a");
  run(fx, "start", "feat-b");
  expect(windows(fx)).toEqual(["0 > Soyer", "wor > feat-b", "work > feat-a"]);
});

for (const name of ["my work", "a.b", "a:b", "=x", "$1", "#{pane_id} é;", "-d", "wo*"])
  test(`two efforts share the session "${name}"`, async () => {
    const fx = project(inSession("feat/a", name), inSession("feat/b", name));
    run(fx, "start", "feat-a");
    run(fx, "start", "feat-b");
    await fx.workers(2);
    const all = windows(fx);
    expect(all).toHaveLength(3);
    const sessionOf = (id: string) =>
      all.find((line) => line.endsWith(` > ${id}`))!.replace(` > ${id}`, "");
    // Older versions of tmux put an underscore for a dot or a colon.
    expect([name, name.replace(/[.:]/g, "_")]).toContain(sessionOf("feat-a"));
    expect(sessionOf("feat-b")).toBe(sessionOf("feat-a"));
  });

test("finds its session again when tmux changes the name", async () => {
  const fx = project(inSession("feat/a", "a.b"), inSession("feat/b", "a.b"));
  // As older versions of tmux do with the name of a new session.
  const shim = join(fx.root, "bin", "tmux");
  const real = Bun.which("tmux")!;
  writeFileSync(
    shim,
    `#!/bin/bash\nargs=("$@")\n` +
      `for i in "\${!args[@]}"; do [ "\${args[i]}" = a.b ] && args[i]=a_b; done\n` +
      `exec '${real}' "\${args[@]}"\n`,
  );
  chmodSync(shim, 0o755);
  expect(run(fx, "start", "feat-a")).toContain("of the tmux session a_b");
  expect(run(fx, "start", "feat-b")).toContain("of the tmux session a_b");
  await fx.workers(2);
  expect(windows(fx)).toEqual(["0 > Soyer", "a_b > feat-a", "a_b > feat-b"]);
});

test("two efforts that start at once share the new session", async () => {
  const fx = project(inSession("feat/a", "work"), inSession("feat/b", "work"));
  for (const id of ["feat/a", "feat/b"]) fx.addWorktree(effort(id));
  const both = ["feat-a", "feat-b"].map((id) => fx.background(["launch", id]).done);
  for (const result of await Promise.all(both)) expect(result).toMatchObject({ code: 0 });
  await fx.workers(2);
  expect(windows(fx)).toEqual(["0 > Soyer", "work > feat-a", "work > feat-b"]);
});

test("a cook in another session belongs to its own project's Soyer", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [inSession("feat/a", "work")] });
  const soyer = await openOrchestrator(fx);
  fx.newSession("work");
  const other = await openOrchestrator(fx, { cwd: fx.addRepo("other"), session: "work" });
  expect(fx.cli(["start", "feat-a"], { pane: soyer.pane }).code).toBe(0);
  const { pane } = (await fx.workers(1))[0]!;
  const brief = told(await fx.fire(pane, "SessionStart", { source: "startup" }));
  expect(brief).toContain(`in pane ${soyer.pane}`);
  expect(brief).not.toContain(`in pane ${other.pane}`);
  expect(run(fx, "status")).toContain(`leg 1, plan: pane ${pane}`);
});

test("organize leaves the window where it is, from either session", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [inSession("feat/a", "work")] });
  const soyer = await openOrchestrator(fx);
  expect(fx.cli(["start", "feat-a"], { pane: soyer.pane }).code).toBe(0);
  const { pane } = (await fx.workers(1))[0]!;
  const before = fx.layouts();
  const organized = fx.cli(["organize"], { pane: soyer.pane });
  expect(organized).toMatchObject({ code: 0, stdout: "Everything is already in place\n" });
  expect(fx.cli(["organize"], { pane }).stderr).toContain("not running in this tmux session");
  expect(fx.layouts()).toEqual(before);
});

test("Soyer is told how to choose a session", () => {
  const brief = project().cli(["orchestrator"]).stdout;
  expect(brief).toContain('"files", "session"?, "legs"}');
});
