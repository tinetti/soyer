import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeAll, createFixture, effort, TEST_TIMEOUT } from "./helpers/fixture.ts";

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
  const { fx, worktree, open } = await running();
  expect(fx.cli(["finish", "feat-a"])).toMatchObject({ code: 0, stderr: "" });
  expect(existsSync(worktree)).toBe(false);
  expect(open()).toEqual([fx.pane]);
  expect(fx.git(["branch", "--list", "feat/a"])).toContain("feat/a");
});

test("uncommitted work stops it, and nothing closes", async () => {
  const { fx, worktree, panes, open } = await running();
  writeFileSync(join(worktree, "draft"), "");
  const result = fx.cli(["finish", "feat-a"]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("?? draft");
  expect(result.stderr).toContain("Nothing was deleted");
  expect(result.stderr).toContain("user decides");
  expect(result.stderr).not.toContain("force");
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
  expect(stderr).toContain("?? new");
  expect(existsSync(join(worktree, "new"))).toBe(true);
});

test("a long list of uncommitted files is cut short", () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const worktree = fx.addWorktree(effort("feat/a"));
  for (let i = 1; i <= 7; i++) writeFileSync(join(worktree, `new-${i}`), "");
  const { stderr } = fx.cli(["finish", "feat-a"]);
  expect(stderr).toContain("?? new-5, and 2 more");
  expect(stderr).not.toContain("new-6");
});

test("another refusal by git is passed on without its hint to force it", () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const worktree = fx.addWorktree(effort("feat/a"));
  fx.git(["worktree", "lock", "--reason", "on a disk", worktree]);
  const { code, stderr } = fx.cli(["finish", "feat-a"]);
  expect(code).toBe(1);
  expect(stderr).toContain("lock reason: on a disk");
  expect(stderr).toContain("user decides");
  expect(stderr).not.toMatch(/force| -f/);
  expect(existsSync(worktree)).toBe(true);
});

describe("the branch of a merged PR", () => {
  /** An effort whose PR was merged at the commit that its worktree has. */
  function merged(service: "GitHub" | "GitLab" = "GitHub") {
    const fx = createFixture();
    fx.writeContract({ efforts: [effort("feat/a")] });
    const worktree = fx.addWorktree(effort("feat/a"));
    const commit = (message: string, cwd = worktree) =>
      fx.git(["commit", "-q", "--allow-empty", "-m", message], cwd);
    commit("work");
    const head = fx.git(["rev-parse", "HEAD"], worktree).trim();
    if (service === "GitHub") fx.setPr("feat/a", "MERGED", head);
    else {
      fx.git(["remote", "add", "origin", "git@gitlab.example.test:team/app.git"]);
      fx.setMr("feat/a", "merged", head);
    }
    const finish = () => {
      const result = fx.cli(["finish", "feat-a"]);
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(existsSync(worktree)).toBe(false);
      return result.stdout;
    };
    return { fx, worktree, commit, finish };
  }

  test.each(["GitHub", "GitLab"] as const)(
    "is kept without a remark when the PR on %s has all of it",
    (service) => {
      const { finish } = merged(service);
      expect(finish()).not.toContain("unmerged");
    },
  );

  test.each(["GitHub", "GitLab"] as const)(
    "is said to have a commit made after the merge on %s",
    (service) => {
      const { commit, finish } = merged(service);
      commit("late");
      expect(finish()).toContain("It has 1 unmerged commit, not in PR #7");
    },
  );

  test("is said to have all the commits made after the merge", () => {
    const two = merged();
    two.commit("late");
    two.commit("later");
    expect(two.finish()).toContain("It has 2 unmerged commits, not in PR #7");
    expect(two.fx.git(["log", "--format=%s", "feat/a"])).toContain("later");
  });

  test("does not count what came from the default branch since", () => {
    const { fx, worktree, commit, finish } = merged();
    commit("someone else's", fx.repo);
    fx.addOrigin();
    fx.git(["fetch", "-q", "origin"]);
    fx.git(["remote", "set-head", "origin", "--auto"]);
    fx.git(["reset", "-q", "--hard", "origin/HEAD"], worktree);
    commit("late");
    expect(finish()).toContain("It has 1 unmerged commit,");
  });

  test("is not guessed about when the PR's head is unknown", () => {
    const { fx, finish } = merged();
    fx.setPr("feat/a", "MERGED", "1".repeat(40));
    const said = finish();
    expect(said).toContain("could not check whether it has unmerged commits");
    expect(said).not.toContain("It has");
  });

  test("is not guessed about when GitHub cannot be asked", () => {
    const { fx, finish } = merged();
    fx.failGh("offline");
    expect(finish()).toContain("could not check whether it has unmerged commits");
  });
});
