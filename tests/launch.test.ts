import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Contract } from "../src/contract.ts";
import { ASKING } from "../src/render.ts";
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

function project(contract: Partial<Contract> = {}, name?: string): Fixture {
  const fx = createFixture(name);
  fx.writeContract({ efforts: [effort("feat/a")], ...contract });
  expect(fx.cli(["orchestrator"]).code).toBe(0);
  return fx;
}

const windows = (fx: Fixture) =>
  fx.tmux("list-windows", "-F", "#{window_name}#{?window_active,*,}").split("\n");

function refused(fx: Fixture, args: string[], ...messages: string[]) {
  const result = fx.cli(args);
  expect(result.code).toBe(1);
  for (const message of messages) expect(result.stderr).toContain(message);
}

async function exited(fx: Fixture, pane: string) {
  for (let i = 0; i < 100; i++) {
    if (fx.tmux("display-message", "-p", "-t", pane, "#{pane_dead}") === "1") return;
    await Bun.sleep(20);
  }
  throw new Error(`${pane} is still running`);
}

test("start creates the worktree, the window and the first worker", async () => {
  const fx = project();
  fx.newWindow("last");
  fx.tmux("set-environment", "-g", "CLAUDECODE", "1");
  fx.tmux("set-environment", "-g", "CLAUDE_CODE_CHILD_SESSION", "1");
  const before = Math.floor(Date.now() / 1000);
  const result = fx.cli(["start", "feat-a"]);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  const [worker] = await fx.workers(1);
  const worktree = join(fx.repo, ".worktrees", "feat-a");
  expect(worker).toMatchObject({
    cwd: worktree,
    nesting: "unsetunset",
    root: fx.repo,
    effort: "feat-a",
    leg: "plan",
  });
  expect(worker!.args.slice(0, 3)).toEqual(["--name", "feat-a/1-plan", "--"]);
  expect(worker!.args).toHaveLength(4);
  expect(result.stdout).toContain(worker!.pane);
  expect(fx.git(["branch", "--show-current"], worktree)).toBe("feat/a");
  expect(windows(fx)).toEqual(["Soyer*", "feat-a", "last"]);
  const pane = worker!.pane;
  expect(fx.tmux("show-options", "-w", "-v", "-t", pane, "automatic-rename")).toBe("off");
  expect(fx.option(pane, "remain-on-exit")).toBe("on");
  expect(fx.option(pane, "@soyer_root")).toBe(fx.repo);
  expect(fx.option(pane, "@soyer_effort")).toBe("feat-a");
  expect(fx.option(pane, "@soyer_leg")).toBe("plan");
  expect(fx.option(pane, "@soyer_state")).toBe("starting");
  expect(Number(fx.option(pane, "@soyer_started_at"))).toBeGreaterThanOrEqual(before);
  expect(fx.cli(["status"]).stdout).toContain(`cook ${pane} is starting`);
});

test("the brief holds the goal, prompt, check and relevant decisions", async () => {
  const fx = project({
    efforts: [effort("feat/a"), effort("feat/b")],
    decisions: [
      { at: "2026-01-02", decision: "Use bun", why: "It is fast" },
      { at: "2026-01-02", decision: "Only for A", why: "Reasons", effort: "feat-a" },
      { at: "2026-01-02", decision: "Only for B", why: "Reasons", effort: "feat-b" },
    ],
  });
  fx.cli(["start", "feat-a"]);
  const brief = (await fx.workers(1))[0]!.args[3]!;
  expect(readFileSync(join(fx.repo, ".soyer/briefs/feat-a-plan.md"), "utf8").trimEnd()).toBe(brief);
  for (const part of ["Goal of feat/a", "The plan leg", "Do plan", "test -f plan.done"])
    expect(brief).toContain(part);
  expect(brief).toContain(ASKING);
  expect(brief).toContain("Use bun. Why: It is fast");
  expect(brief).toContain("Only for A");
  expect(brief).not.toContain("Only for B");
});

test("nothing in a brief is run or changed on the way", async () => {
  const prompt = `it's "quoted" $(touch ran) \`touch ran\` #{pane_id} # é\n\nlast line;`;
  const item = effort("feat/a", [{ ...leg("plan"), prompt, check: "true;" }]);
  item.legs[0]!.check = 'test "$(echo a)" = b;';
  const fx = project({ efforts: [item] });
  fx.cli(["start", "feat-a"]);
  const worker = (await fx.workers(1))[0]!;
  expect(worker.args[3]).toContain(prompt);
  expect(worker.args[3]).toContain('test "$(echo a)" = b;');
  expect(existsSync(join(worker.cwd, "ran"))).toBe(false);
});

test("handles project and branch names that tmux or a shell would misread", async () => {
  const branch = "feat/#12-$HOME;";
  const fx = project({ efforts: [effort(branch)] }, "it's #{pane_id} é;");
  const id = "feat-#12-$HOME;";
  expect(fx.cli(["start", id])).toMatchObject({ code: 0, stderr: "" });
  const worker = (await fx.workers(1))[0]!;
  expect(worker).toMatchObject({
    cwd: join(fx.repo, ".worktrees", id),
    root: fx.repo,
    effort: id,
  });
  expect(worker.args[1]).toBe(`${id}/1-plan`);
  expect(windows(fx)).toEqual(["Soyer*", id]);
});

test("branches from the remote's default branch, freshly fetched", () => {
  const fx = project();
  const origin = fx.addOrigin();
  const other = join(fx.root, "other");
  fx.git(["clone", "-q", origin, other]);
  fx.git(["checkout", "-q", "-b", "trunk"], other);
  fx.git(["commit", "-q", "--allow-empty", "-m", "newer"], other);
  fx.git(["push", "-q", "origin", "trunk"], other);
  fx.git(["symbolic-ref", "HEAD", "refs/heads/trunk"], origin);
  fx.git(["commit", "-q", "--allow-empty", "-m", "local only"]);
  expect(fx.cli(["start", "feat-a"]).code).toBe(0);
  const worktree = join(fx.repo, ".worktrees", "feat-a");
  expect(fx.git(["log", "-1", "--format=%s"], worktree)).toBe("newer");
  expect(fx.git(["for-each-ref", "--format=%(upstream)", "refs/heads/feat/a"])).toBe("");
});

test("without a remote, branches from the local default branch", () => {
  const fx = project();
  fx.git(["checkout", "-q", "-b", "elsewhere"]);
  fx.git(["commit", "-q", "--allow-empty", "-m", "not on main"]);
  expect(fx.cli(["start", "feat-a"]).code).toBe(0);
  const worktree = join(fx.repo, ".worktrees", "feat-a");
  expect(fx.git(["log", "-1", "--format=%s"], worktree)).toBe("initial");
});

test("refuses when the remote cannot be reached, and creates nothing", () => {
  const fx = project();
  fx.git(["remote", "add", "origin", join(fx.root, "missing.git")]);
  refused(fx, ["start", "feat-a"], "missing.git");
  expect(existsSync(join(fx.repo, ".worktrees"))).toBe(false);
  expect(fx.git(["branch", "--list", "feat/a"])).toBe("");
  expect(windows(fx)).toEqual(["Soyer*"]);
});

test("ignores .worktrees/ in git's own file, once, and never in .gitignore", () => {
  const fx = project({ efforts: [effort("feat/a"), effort("feat/b")] });
  const exclude = join(fx.repo, ".git", "info", "exclude");
  writeFileSync(exclude, "*.log");
  fx.cli(["start", "feat-a"]);
  fx.cli(["start", "feat-b"]);
  expect(readFileSync(exclude, "utf8")).toBe("*.log\n/.worktrees/\n");
  expect(existsSync(join(fx.repo, ".gitignore"))).toBe(false);
  expect(fx.git(["status", "--porcelain"])).toBe("");
  closeAll();

  const ignored = project();
  writeFileSync(join(ignored.repo, ".gitignore"), ".worktrees/\n");
  rmSync(join(ignored.repo, ".git", "info"), { recursive: true, force: true });
  ignored.cli(["start", "feat-a"]);
  expect(existsSync(join(ignored.repo, ".git", "info", "exclude"))).toBe(false);
});

test("start refuses an unknown, started or finished effort, and one without an orchestrator", () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a"), effort("feat/b")] });
  refused(fx, ["start", "feat-a"], "/soyer:soyer");
  expect(existsSync(join(fx.repo, ".worktrees"))).toBe(false);
  fx.cli(["orchestrator"]);
  refused(fx, ["start", "nope"], "nope", "feat-a");
  refused(fx, ["start"], "start <effort>");
  expect(fx.cli(["start", "feat-a"]).code).toBe(0);
  refused(fx, ["start", "feat-a"], "already started");
  fx.setPr("feat/b", "MERGED");
  refused(fx, ["start", "feat-b"], "merged");
});

test("start uses a branch that has no worktree, at its current leg", async () => {
  const fx = project();
  fx.git(["checkout", "-q", "-b", "feat/a"]);
  writeFileSync(join(fx.repo, "plan.done"), "");
  fx.git(["add", "plan.done"]);
  fx.git(["commit", "-q", "-m", "earlier work"]);
  fx.git(["checkout", "-q", "main"]);
  expect(fx.cli(["start", "feat-a"]).code).toBe(0);
  const worker = (await fx.workers(1))[0]!;
  expect(worker.leg).toBe("build");
  expect(worker.args[1]).toBe("feat-a/2-build");
  expect(fx.git(["log", "-1", "--format=%s"], worker.cwd)).toBe("earlier work");
});

test("start replaces a worktree whose folder was deleted by hand", async () => {
  const fx = project();
  rmSync(fx.addWorktree(effort("feat/a")), { recursive: true });
  expect(fx.cli(["start", "feat-a"])).toMatchObject({ code: 0, stderr: "" });
  expect((await fx.workers(1))[0]!.leg).toBe("plan");
});

test("if the worker cannot be launched, the worktree stays and launch continues", async () => {
  const fx = project();
  const briefs = join(fx.repo, ".soyer", "briefs");
  writeFileSync(briefs, "in the way");
  refused(fx, ["start", "feat-a"], "worktree", "launch feat-a");
  expect(existsSync(join(fx.repo, ".worktrees", "feat-a"))).toBe(true);
  expect(windows(fx)).toEqual(["Soyer*"]);
  rmSync(briefs);
  expect(fx.cli(["launch", "feat-a"]).code).toBe(0);
  expect((await fx.workers(1))[0]!.leg).toBe("plan");
  expect(windows(fx)).toEqual(["Soyer*", "feat-a"]);
});

test("launch opens the next leg beside the finished one", async () => {
  const fx = project();
  fx.cli(["start", "feat-a"]);
  const first = (await fx.workers(1))[0]!;
  writeFileSync(join(first.cwd, "plan.done"), "");
  const result = fx.cli(["launch", "feat-a"]);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  const second = (await fx.workers(2)).find((worker) => worker.leg === "build")!;
  expect(fx.geometry(first.pane).map((pane) => pane.id)).toEqual([second.pane, first.pane]);
  writeFileSync(join(first.cwd, "build.done"), "");
  refused(fx, ["launch", "feat-a"], "every leg");
});

test("launch refuses while the leg has a live worker, naming the pane", async () => {
  const fx = project();
  fx.cli(["start", "feat-a"]);
  const { pane } = (await fx.workers(1))[0]!;
  for (const state of ["starting", "working", "attention", "done"]) {
    fx.tag(pane, { state });
    refused(fx, ["launch", "feat-a"], pane);
  }
  await fx.workers(1);
});

test("launch refuses while a later leg has a live worker", async () => {
  const fx = project();
  fx.cli(["start", "feat-a"]);
  const { cwd } = (await fx.workers(1))[0]!;
  writeFileSync(join(cwd, "plan.done"), "");
  fx.cli(["launch", "feat-a"]);
  const started = await fx.workers(2);
  const pane = (id: string) => started.find((worker) => worker.leg === id)!.pane;
  fx.tmux("kill-pane", "-t", pane("plan"));
  rmSync(join(cwd, "plan.done"));
  refused(fx, ["launch", "feat-a"], pane("build"));
});

test("launch refuses an effort without a worktree, pointing at start", () => {
  const fx = project();
  refused(fx, ["launch", "feat-a"], "start feat-a");
  fx.git(["branch", "feat/a"]);
  refused(fx, ["launch", "feat-a"], "start feat-a");
});

test("never launches in the main checkout", () => {
  const fx = project();
  fx.git(["checkout", "-q", "-b", "feat/a"]);
  refused(fx, ["start", "feat-a"], "main checkout");
  refused(fx, ["launch", "feat-a"], "main checkout");
});

test("a claude that exits at once leaves its pane, and is relaunched there", async () => {
  const fx = project();
  fx.claudeExits(true);
  fx.cli(["start", "feat-a"]);
  const { pane } = (await fx.workers(1))[0]!;
  await exited(fx, pane);
  expect(fx.tmux("capture-pane", "-p", "-S", "-", "-t", pane)).toContain("stub claude: exiting");
  expect(fx.cli(["status"]).stdout).toContain(`cook ${pane} is exited`);
  fx.tag(pane, { state: "attention", started_at: "1" });
  fx.claudeExits(false);
  expect(fx.cli(["launch", "feat-a"]).code).toBe(0);
  const again = (await fx.workers(2)).find((worker) => worker.args[1] === "feat-a/1-plan.2")!;
  expect(again).toMatchObject({ pane, cwd: join(fx.repo, ".worktrees", "feat-a"), leg: "plan" });
  expect(fx.option(pane, "@soyer_state")).toBe("starting");
  expect(Number(fx.option(pane, "@soyer_started_at"))).toBeGreaterThan(1);
  expect(fx.geometry(pane)).toHaveLength(1);
});

test("a window that is gone is recreated after the orchestrator's", async () => {
  const fx = project();
  fx.newWindow("last");
  fx.cli(["start", "feat-a"]);
  fx.tmux("kill-window", "-t", (await fx.workers(1))[0]!.pane);
  expect(fx.cli(["launch", "feat-a"]).code).toBe(0);
  await fx.workers(2);
  expect(windows(fx)).toEqual(["Soyer*", "feat-a", "last"]);
});

test("a window that only shares the effort's name is not used", async () => {
  const fx = project();
  const mine = fx.newWindow("feat-a");
  fx.cli(["start", "feat-a"]);
  await fx.workers(1);
  expect(fx.geometry(mine)).toHaveLength(1);
  expect(windows(fx)).toEqual(["Soyer*", "feat-a", "feat-a"]);
});

test("a worker whose brief is missing fails where the user can see it", async () => {
  const fx = project();
  const script = join(import.meta.dir, "..", "bin", "worker.sh");
  const pane = fx.tmux(
    ...["new-window", "-d", "-P", "-F", "#{pane_id}"],
    ...["sh", script, "x/1-plan", join(fx.root, "missing.md")],
  );
  await exited(fx, pane);
  expect(fx.tmux("capture-pane", "-p", "-S", "-", "-t", pane)).toContain("missing.md");
  await fx.workers(0);
});

test("refuses a contract that git tracks", () => {
  const fx = project();
  mkdirSync(join(fx.repo, ".soyer"), { recursive: true });
  fx.git(["add", "-f", ".soyer/contract.json"]);
  for (const command of ["start", "launch", "finish"])
    refused(fx, [command, "feat-a"], "git tracks");
});
