import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deriveState } from "../src/state.ts";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  TEST_TIMEOUT,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const three = () => effort("feat/a", [leg("plan"), leg("build"), leg("review")]);

function started(item = three()) {
  const fx = createFixture();
  fx.writeContract({ efforts: [item] });
  const worktree = fx.addWorktree(item);
  const pass = (id: string) => writeFileSync(join(worktree, `${id}.done`), "");
  return { fx, item, worktree, pass };
}

async function derive(fx: Fixture, checkBudgetMs = 10_000) {
  const view = await deriveState(fx.repo, { checkBudgetMs });
  return { view, first: view.efforts[0]!, warnings: view.warnings };
}

function worker(fx: Fixture, legId: string, state?: string): string {
  const pane = fx.newWindow("feat-a");
  fx.tag(pane, { root: fx.repo, effort: "feat-a", leg: legId, ...(state ? { state } : {}) });
  return pane;
}

test("no branch: not started, at the first leg", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [three()] });
  const { first, warnings } = await derive(fx);
  expect(first).toMatchObject({ phase: "not-started", pr: "none" });
  expect(first.current).toMatchObject({ number: 1, result: "not-run" });
  expect(warnings).toEqual([]);
});

test("the current leg is the first whose check does not pass", async () => {
  const { fx, pass, worktree } = started();
  expect((await derive(fx)).first.current?.leg.id).toBe("plan");
  pass("plan");
  const { first } = await derive(fx);
  expect(first.phase).toBe("active");
  expect(first.current).toMatchObject({ number: 2, result: "fail" });
  expect(first.legs.map((view) => view.result)).toEqual(["pass", "fail", "not-run"]);
  pass("build");
  pass("review");
  expect((await derive(fx)).first).toMatchObject({ phase: "legs-done", current: null });
  rmSync(join(worktree, "plan.done"));
  expect((await derive(fx)).first.current?.number).toBe(1);
});

test("a PR merged outside Soyer finishes the effort without running checks", async () => {
  const { fx, item, worktree } = started(effort("feat/a", [leg("plan", "touch ran; false")]));
  fx.setPr(item.branch, "OPEN");
  expect((await derive(fx)).first).toMatchObject({ phase: "active", pr: { state: "OPEN" } });
  rmSync(join(worktree, "ran"));
  fx.setPr(item.branch, "MERGED");
  expect((await derive(fx)).first).toMatchObject({ phase: "finished", current: null });
  expect(existsSync(join(worktree, "ran"))).toBe(false);
  expect(fx.cli(["status"]).stdout).toContain("finished");
});

test("a merged PR still counts after its branch is deleted", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [three()] });
  fx.setPr("feat/a", "MERGED");
  expect((await derive(fx)).first.phase).toBe("finished");
});

test("GitHub unreachable: unknown and one warning, however many efforts", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [three(), effort("feat/b")] });
  fx.failGh("could not resolve host");
  const { view, warnings } = await derive(fx);
  expect(view.efforts.map((item) => item.pr)).toEqual(["unknown", "unknown"]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("could not resolve host");
  const shown = fx.cli(["status"]);
  expect(shown.code).toBe(0);
  expect(shown.stdout).toContain("GitHub could not be reached");
  expect(shown.stdout).toContain("PR unknown");
});

test("a missing gh is unknown too", async () => {
  const { fx } = started();
  fx.restrictPath(["bun", "tmux", "claude"]);
  expect((await derive(fx)).first).toMatchObject({ phase: "active", pr: "unknown" });
});

test("a worktree deleted by hand is reported", async () => {
  const { fx, worktree } = started();
  rmSync(worktree, { recursive: true });
  const { first, warnings } = await derive(fx);
  expect(first).toMatchObject({ phase: "worktree-missing", current: null });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("feat-a");
});

test("a worktree in the middle of a rebase is still found", async () => {
  const { fx, worktree } = started();
  fx.git(["checkout", "-q", "--detach"], worktree);
  expect((await derive(fx)).first.phase).toBe("active");
});

test("a pane closed by hand disappears", async () => {
  const { fx } = started();
  const pane = worker(fx, "plan", "attention");
  expect((await derive(fx)).first.current?.pane).toEqual({ id: pane, state: "attention" });
  fx.tmux("kill-pane", "-t", pane);
  expect((await derive(fx)).first.current?.pane).toBeUndefined();
});

test("a dead pane is exited, whatever its tag says, and its check runs", async () => {
  const { fx, pass } = started();
  const pane = worker(fx, "plan", "working");
  fx.tmux("set-option", "-p", "-t", pane, "remain-on-exit", "on");
  fx.tmux("respawn-pane", "-k", "-t", pane, "true");
  for (let i = 0; i < 100; i++) {
    if (fx.tmux("display-message", "-p", "-t", pane, "#{pane_dead}") === "1") break;
    await Bun.sleep(20);
  }
  expect((await derive(fx)).first.current).toMatchObject({
    result: "fail",
    pane: { id: pane, state: "exited" },
  });
  pass("plan");
  expect((await derive(fx)).first.current?.number).toBe(2);
});

test("a working leg is current and its check is not run", async () => {
  const { fx, worktree } = started(effort("feat/a", [leg("plan", "touch ran"), leg("build")]));
  worker(fx, "plan", "working");
  expect((await derive(fx)).first.current).toMatchObject({ number: 1, result: "not-run" });
  expect(existsSync(join(worktree, "ran"))).toBe(false);
});

test("panes of other projects do not count", async () => {
  const { fx } = started();
  const pane = worker(fx, "plan", "working");
  fx.tag(pane, { root: "/somewhere/else" });
  expect((await derive(fx)).first.current?.pane).toBeUndefined();
});

test("an earlier check that stops passing is a warning, not a hidden fact", async () => {
  const { fx, pass, worktree } = started();
  pass("plan");
  const pane = worker(fx, "build", "working");
  expect((await derive(fx)).warnings).toEqual([]);
  rmSync(join(worktree, "plan.done"));
  const { first, warnings } = await derive(fx);
  expect(first.current?.number).toBe(1);
  expect(first.legs[1]?.pane?.id).toBe(pane);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("leg 1's check no longer passes");
  const next = () => /Next: .*/.exec(fx.cli(["status"]).stdout)?.[0];
  expect(next()).toContain(`look at pane ${pane}`);
  expect(next()).toContain("leg 1 (plan)");
  expect(next()).not.toContain("launch leg");
  fx.tmux("kill-pane", "-t", pane);
  expect(next()).toContain("launch leg 1 (plan)");
});

test("checks stop at the budget, and efforts are checked in parallel", async () => {
  const fx = createFixture();
  const efforts = ["feat/a", "feat/b", "feat/c"].map((branch) =>
    effort(branch, [leg("slow", "sleep 1"), leg("stuck", "sleep 60")]),
  );
  fx.writeContract({ efforts });
  for (const item of efforts) fx.addWorktree(item);
  const from = Date.now();
  const { view } = await derive(fx, 2500);
  expect(Date.now() - from).toBeLessThan(5000);
  for (const item of view.efforts)
    expect(item.legs.map((entry) => entry.result)).toEqual(["pass", "timeout"]);
});

test("works outside tmux, where no panes are known", () => {
  const { fx } = started();
  const result = fx.cli(["status"], { pane: null });
  expect(result).toMatchObject({ code: 0, stderr: "" });
  expect(result.stdout).toContain("leg 1 of 3, plan");
});

test("shows efforts, next steps and decisions", () => {
  const { fx, pass } = started();
  fx.writeContract({
    efforts: [three(), effort("fix/b")],
    decisions: [{ at: "2026-01-02", decision: "Use bun", why: "It is fast", effort: "fix-b" }],
  });
  pass("plan");
  const { stdout } = fx.cli(["status"]);
  expect(stdout).toContain("feat-a: active");
  expect(stdout).toContain("leg 2 of 3, build");
  expect(stdout).toContain("Next: launch leg 2 (build)");
  expect(stdout).toContain("fix-b: not started");
  expect(stdout).toContain("2026-01-02 (fix-b): Use bun. Why: It is fast");
});

test("shows the note with its age, before the decisions", () => {
  const { fx } = started();
  const decisions = [{ at: "2026-01-02", decision: "Use bun", why: "It is fast" }];
  const at = new Date(Date.now() - 3 * 3600_000 - 60_000).toISOString();
  fx.writeContract({ decisions, note: { at, text: "Waiting for CI.\nThen merge." } });
  const { stdout } = fx.cli(["status"]);
  const shown = "Where things stand (note saved 3h ago):\nWaiting for CI.\nThen merge.\n\n";
  expect(stdout).toContain(`${shown}Decisions:`);
  fx.writeContract({ decisions });
  expect(fx.cli(["status"]).stdout).not.toContain("Where things stand");
});

test("refuses without a contract, outside a repo, and with a tracked contract", () => {
  const { fx, worktree } = started(effort("feat/a", [leg("plan", "touch ran")]));
  fx.git(["add", "-f", ".soyer/contract.json"]);
  const tracked = fx.cli(["status"]);
  expect(tracked.code).toBe(1);
  expect(tracked.stderr).toContain("git tracks");
  expect(existsSync(join(worktree, "ran"))).toBe(false);
  expect(fx.cli(["status"], { cwd: fx.root }).stderr).toContain("git repo");
  expect(createFixture().cli(["status"]).stderr).toContain("/soyer:soyer");
});

test("an unknown command prints usage", () => {
  const result = createFixture().cli(["nope"]);
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("orchestrator | apply | status");
});
