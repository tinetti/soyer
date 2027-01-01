import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeAll, createFixture, effort, TEST_TIMEOUT, until } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** An effort with a worker on each of its two legs, both idle. */
async function running() {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  fx.cli(["orchestrator"]);
  fx.cli(["start", "feat-a"]);
  const { cwd: worktree } = (await fx.workers(1))[0]!;
  writeFileSync(join(worktree, "plan.done"), "");
  fx.cli(["launch", "feat-a"]);
  const panes = (await fx.workers(2)).map((worker) => worker.pane);
  for (const pane of panes) fx.tag(pane, { state: "done" });
  rmSync(join(worktree, "plan.done"));
  const open = () => fx.tmux("list-panes", "-a", "-F", "#{pane_id}").split("\n");
  return { fx, worktree, panes, open };
}

test("removes the worktree, closes the window and keeps the branch", async () => {
  const { fx, worktree, panes, open } = await running();
  const build = panes.find((pane) => fx.option(pane, "@soyer_leg") === "build")!;
  await fx.fire(build, "Stop", { last_assistant_message: "Built it" });
  const report = join(fx.repo, ".soyer/reports/feat-a.build.md");
  expect(readFileSync(report, "utf8")).toBe("Built it");
  // Its check, which does not pass, must have run before the state is set by hand.
  await until("its check has run", () => fx.option(build, "@soyer_state") === "attention");
  fx.tag(build, { state: "done" });
  expect(fx.cli(["finish", "feat-a"])).toMatchObject({ code: 0, stderr: "" });
  expect(existsSync(worktree)).toBe(false);
  expect(existsSync(report)).toBe(false);
  expect(open()).toEqual([fx.pane]);
  expect(fx.git(["branch", "--list", "feat/a"])).toContain("feat/a");
});

test("uncommitted work stops it, and nothing closes", async () => {
  const { fx, worktree, panes, open } = await running();
  writeFileSync(join(worktree, "draft"), "");
  const result = fx.cli(["finish", "feat-a"]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("untracked");
  expect(existsSync(join(worktree, "draft"))).toBe(true);
  expect(open().sort()).toEqual([fx.pane, ...panes].sort());
});

test("a busy worker stops it, naming the pane", async () => {
  const { fx, worktree, panes } = await running();
  for (const state of ["starting", "working", "attention"]) {
    fx.tag(panes[0]!, { state });
    const result = fx.cli(["finish", "feat-a"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(panes[0]!);
    expect(existsSync(worktree)).toBe(true);
  }
});

test("a worker of a leg that left the plan still counts", async () => {
  const { fx, panes } = await running();
  fx.tag(panes[0]!, { state: "working", leg: "renamed" });
  expect(fx.cli(["finish", "feat-a"]).code).toBe(1);
  fx.tag(panes[0]!, { state: "done" });
  expect(fx.cli(["finish", "feat-a"]).code).toBe(0);
});

test("the user's own pane, and so the window, stays open", async () => {
  const { fx, panes, open } = await running();
  const mine = fx.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", panes[0]!, "sh");
  expect(fx.cli(["finish", "feat-a"]).code).toBe(0);
  expect(open().sort()).toEqual([fx.pane, mine].sort());
});

test("closes leftover panes when the worktree is already gone, then has nothing to do", async () => {
  const { fx, worktree, open } = await running();
  rmSync(worktree, { recursive: true });
  expect(fx.cli(["finish", "feat-a"])).toMatchObject({ code: 0, stderr: "" });
  expect(open()).toEqual([fx.pane]);
  const again = fx.cli(["finish", "feat-a"]);
  expect(again.code).toBe(1);
  expect(again.stderr).toContain("nothing to finish");
});

test("never touches the main checkout, or a worktree that is not on its branch", async () => {
  const { fx, worktree } = await running();
  fx.git(["checkout", "-q", "--detach"], worktree);
  expect(fx.cli(["finish", "feat-a"]).stderr).toContain("not on its branch");
  expect(existsSync(worktree)).toBe(true);
  fx.git(["worktree", "remove", worktree]);
  fx.git(["checkout", "-q", "feat/a"]);
  expect(fx.cli(["finish", "feat-a"]).stderr).toContain("main checkout");
});

test("finish keeps untracked files that the project's git settings hide", () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const worktree = fx.addWorktree(effort("feat/a"));
  fx.git(["config", "status.showUntrackedFiles", "no"]);
  writeFileSync(join(worktree, "new"), "");
  const { code, stderr } = fx.cli(["finish", "feat-a"]);
  expect(code).toBe(1);
  expect(stderr).toContain("git worktree failed");
  expect(existsSync(join(worktree, "new"))).toBe(true);
});
