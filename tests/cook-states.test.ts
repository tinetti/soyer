import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readEvents } from "../src/events.ts";
import { prCheck } from "../src/github.ts";
import { renderEvent } from "../src/render.ts";
import { choice, contract, efforts, project, start, state, type, typed } from "./helpers/cook.ts";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** Types the command where it cannot work, and returns the reason. */
function refusedOrder(fx: Fixture, options: { pane: string | null; cwd?: string }): string {
  const { code, stdout } = fx.cli(["order"], { ...options, input: typed("fix it") });
  expect(code).toBe(0);
  expect(stdout).toStartWith("No cook was started: ");
  return stdout;
}

/** Answers an order so that it has to fail before anything is saved, and returns the reason. */
function refused(fx: Fixture, pane: string, input: string, text = "fix it"): string {
  const id = type(fx, pane, text);
  const before = state(fx);
  const { code, stdout, stderr } = fx.cli(["cook", id], { pane, input });
  expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
  expect(state(fx)).toEqual(before);
  expect(readEvents(fx.repo)).toEqual([]);
  return stderr;
}

/** Puts a commit on origin that the project does not have yet. Returns its hash. */
function moveOrigin(fx: Fixture, origin: string): string {
  const clone = join(fx.root, "clone");
  if (!existsSync(clone)) fx.git(["clone", "-q", origin, clone], fx.root);
  fx.git(["commit", "-q", "--allow-empty", "-m", "elsewhere"], clone);
  fx.git(["push", "-q", "origin", "HEAD:main"], clone);
  return fx.git(["rev-parse", "HEAD"], clone);
}

describe("order refuses", () => {
  test("to run outside tmux, git and a project with a plan", async () => {
    const { fx, soyer } = await project();
    expect(refusedOrder(fx, { pane: null })).toContain("not inside tmux");
    expect(refusedOrder(fx, { pane: soyer, cwd: fx.root })).toContain("is not in a git repo");
    const bare = fx.addOrigin();
    expect(refusedOrder(fx, { pane: soyer, cwd: bare })).toContain("bare repos");
    const other = fx.addRepo("other");
    expect(refusedOrder(fx, { pane: soyer, cwd: other })).toContain("run /soyer:soyer");
    expect(existsSync(join(other, ".soyer"))).toBe(false);
    expect(existsSync(join(fx.repo, ".soyer", "orders"))).toBe(false);
  });

  test("a project whose Soyer has ended, and so does cook", async () => {
    const { fx, soyer } = await project();
    const { pane } = await fx.openCook();
    const id = type(fx, pane, "fix it");
    const before = contract(fx);
    await fx.quit(soyer).catch(() => {});
    expect(refusedOrder(fx, { pane })).toContain("Run /soyer:soyer");
    const late = fx.cli(["cook", id], { pane, input: choice("fix/it") });
    expect(late.code).toBe(1);
    expect(late.stderr).toContain("Run /soyer:soyer");
    expect(contract(fx)).toEqual(before);
  });

  test("a role whose session has ended in a shell that goes on", async () => {
    const fx = createFixture();
    fx.writeContract({});
    // The fixture's pane runs no claude.
    expect(fx.cli(["orchestrator"]).code).toBe(0);
    expect(refusedOrder(fx, { pane: fx.pane })).toContain("Run /soyer:soyer");
  });

  test("a plan that git tracks", async () => {
    const { fx, soyer } = await project();
    fx.git(["add", "-f", ".soyer/contract.json"]);
    expect(refusedOrder(fx, { pane: soyer })).toContain("git tracks");
  });
});

describe("the name is taken", () => {
  const AGAIN = "Pick another branch and make the call again";

  test.each(["feat/a", "Feat/A", "feat-a", "feat/a/more", "feat"])(
    "by an effort, for %s",
    async (branch) => {
      const { fx, soyer } = await project(effort("feat/a"));
      const stderr = refused(fx, soyer, choice(branch));
      expect(stderr).toContain(`the name ${branch} is taken by the effort feat-a`);
      expect(stderr).toContain(AGAIN);
    },
  );

  test.each(["fix/b", "FIX/b", "fix/b/c", "fix"])("by a local branch, for %s", async (branch) => {
    const { fx, soyer } = await project();
    fx.git(["branch", "fix/b"]);
    expect(refused(fx, soyer, choice(branch))).toContain("is taken by the branch fix/b");
  });

  test.each(["fix/b", "FIX/b", "fix/b/c", "fix"])("by origin's, for %s", async (branch) => {
    const { fx, soyer } = await project();
    fx.git(["branch", "fix/b"], fx.addOrigin());
    expect(refused(fx, soyer, choice(branch))).toContain("is taken by the branch origin/fix/b");
  });

  test("but not by a longer name that ends in the same way", async () => {
    const { fx, soyer } = await project();
    fx.git(["branch", "feat/login"], fx.addOrigin());
    expect(start(fx, soyer, "fix it", choice("login"))).toMatchObject({ code: 0, stderr: "" });
  });

  test.each(["OPEN", "MERGED", "CLOSED"] as const)("by a PR that is %s", async (pr) => {
    const { fx, soyer } = await project();
    fx.setPr("fix/b", pr);
    expect(refused(fx, soyer, choice("fix/b"))).toContain(`PR #7, which is ${pr.toLowerCase()}`);
  });

  test("and Claude may not choose another if the user gave it", async () => {
    const { fx, soyer } = await project(effort("feat/a"));
    const stderr = refused(fx, soyer, "goal: x", "--name feat/a fix it");
    expect(stderr).toContain("with another --name");
    expect(stderr).not.toContain(AGAIN);
  });
});

test.each(["HEAD", "a b", "a..b", "-x", "@{-1}", "a.lock", "/a"])(
  "%p is not a branch name",
  async (branch) => {
    const { fx, soyer } = await project();
    expect(refused(fx, soyer, choice(branch))).toContain("is not a valid branch name");
  },
);

test("nothing is saved when origin cannot be reached", async () => {
  const { fx, soyer } = await project();
  rmSync(fx.addOrigin(), { recursive: true });
  const stderr = refused(fx, soyer, choice("fix/it", "check: false"));
  expect(stderr).toContain("git ls-remote failed");
  expect(stderr).toContain("type /soyer:cook again");
});

test("from a worktree, the branch still starts from origin's default branch", async () => {
  const { fx, soyer } = await project();
  const origin = fx.addOrigin();
  const worktree = fx.addWorktree(effort("feat/a"));
  fx.git(["commit", "-q", "--allow-empty", "-m", "only here"], worktree);
  const head = moveOrigin(fx, origin);
  const id = type(fx, soyer, "fix it", worktree);
  const options = { pane: soyer, cwd: worktree, input: choice("fix/it") };
  expect(fx.cli(["cook", id], options)).toMatchObject({ code: 0, stderr: "" });
  expect(fx.git(["rev-parse", "fix/it"])).toBe(head);
});

test("warns when the files overlap an unfinished effort", async () => {
  const other = { ...effort("feat/a"), files: ["src/"] };
  const { fx, soyer } = await project(other);
  fx.addWorktree(other);
  const reply = start(fx, soyer, "fix it", choice("fix/it", "file: src/login.ts"));
  expect(reply.code).toBe(0);
  expect(reply.stdout).toContain("Overlaps feat-a: src/login.ts");
});

describe("after a failure since the save", () => {
  const panes: Record<string, (fx: Fixture, soyer: string) => Promise<string>> = {
    "Soyer's pane": async (_, soyer) => soyer,
    "a lead's": async (fx, soyer) => {
      fx.cli(["start", "feat-a", "--lead"], { pane: soyer });
      return (await fx.workers(1))[0]!.pane;
    },
    "a hand-opened one": async (fx) => (await fx.openCook()).pane,
  };

  const expectGuidance = (
    fx: Fixture,
    stderr: string,
    pane: string,
    soyer: string,
    next: string,
  ) => {
    expect(stderr).toContain("fix-it is in the plan, but its cook was not launched");
    const events = readEvents(fx.repo).map(({ event }) => event);
    if (pane === soyer) {
      expect(stderr).toContain(`run: bun`);
      expect(stderr).toContain(`cli.ts "from=$PWD" ${next} fix-it`);
      expect(events).toEqual([]);
      return;
    }
    expect(stderr).toContain(`ask the user to have Soyer, in pane ${soyer}, run ${next} fix-it`);
    expect(events).toMatchObject([{ kind: "started", effort: "fix-it", pane: "", retry: next }]);
    const text = renderEvent(events[0]!, contract(fx));
    expect(text).toStartWith(
      `The user asked for fix-it with /soyer:cook in pane ${pane}, but it was not launched: `,
    );
    expect(text).toEndWith(`Next: tell the user, then ${next} fix-it`);
    expect(fx.cli(["status"], { pane: soyer }).stdout).toContain(text);
  };

  test.each(Object.keys(panes))("of the worktree, from %s", async (kind) => {
    const { fx, soyer } = await project(effort("feat/a"));
    const pane = await panes[kind]!(fx, soyer);
    // As a git that was killed leaves it, so the branch cannot be created.
    const lock = join(fx.repo, ".git", "refs", "heads", "fix", "it.lock");
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, "");
    const reply = start(fx, pane, "fix it", choice("fix/it", "check: true"));
    expect(reply).toMatchObject({ code: 1, stdout: "" });
    expectGuidance(fx, reply.stderr, pane, soyer, "start");
    // Not the one that Claude gave, which passes already.
    expect(efforts(fx).at(-1)!.legs[0]!.check).toBe(prCheck("fix/it"));

    rmSync(lock);
    expect(fx.cli(["start", "fix-it"], { pane: soyer })).toMatchObject({ code: 0, stderr: "" });
  });

  test.each(Object.keys(panes))("of the launch, from %s", async (kind) => {
    const { fx, soyer } = await project(effort("feat/a"));
    const pane = await panes[kind]!(fx, soyer);
    // The briefs' folder cannot be made.
    const briefs = join(fx.repo, ".soyer", "briefs");
    rmSync(briefs, { recursive: true, force: true });
    writeFileSync(briefs, "");
    const reply = start(fx, pane, "fix it", choice("fix/it"));
    expect(reply).toMatchObject({ code: 1, stdout: "" });
    expectGuidance(fx, reply.stderr, pane, soyer, "launch");

    rmSync(briefs);
    expect(fx.cli(["launch", "fix-it"], { pane: soyer })).toMatchObject({ code: 0, stderr: "" });
  });
});

test("cook may be cut off after the save, and leaves a plan to go on with", async () => {
  const { fx, soyer } = await project();
  const id = type(fx, soyer, "fix it");
  const input = choice("fix/it", "check: sleep 15");
  const running = fx.background(["cook", id], { pane: soyer, input });
  await until("the worktree is there", () => existsSync(join(fx.repo, ".worktrees", "fix-it")));
  expect(efforts(fx)).toHaveLength(1);
  process.kill(running.pid, "SIGKILL");
  await running.done;
  expect(efforts(fx)[0]!.legs[0]!.check).toBe(prCheck("fix/it"));
  const again = fx.cli(["cook", id], { pane: soyer, input });
  expect(again.code).toBe(1);
  expect(again.stderr).toContain("already started the effort fix-it");
  expect(again.stderr).toContain("launch fix-it");
  await until("git is done", () => !existsSync(join(fx.repo, ".git/worktrees/fix-it/index.lock")));
  expect(fx.cli(["launch", "fix-it"], { pane: soyer })).toMatchObject({ code: 0, stderr: "" });
});

describe("one order starts one effort", () => {
  test("when it is used again", async () => {
    const { fx, soyer } = await project();
    const id = type(fx, soyer, "fix it");
    const call = (branch: string) => fx.cli(["cook", id], { pane: soyer, input: choice(branch) });
    expect(call("fix/one").code).toBe(0);
    const again = call("fix/two");
    expect(again.code).toBe(1);
    expect(again.stderr).toContain("already started the effort fix-one");
    expect(efforts(fx)).toHaveLength(1);
  });

  test("when it is used twice at once", async () => {
    const { fx, soyer } = await project();
    const id = type(fx, soyer, "fix it");
    const results = await Promise.all(
      ["fix/one", "fix/two"].map(
        (branch) => fx.background(["cook", id], { pane: soyer, input: choice(branch) }).done,
      ),
    );
    expect(results.map(({ code }) => code).sort()).toEqual([0, 1]);
    expect(efforts(fx)).toHaveLength(1);
    const loser = results.find(({ code }) => code === 1)!;
    expect(loser.stderr).toMatch(/already started the effort fix-(one|two)|is starting/);
    await fx.workers(1);
  });

  test("and there is none for an id that is unknown, or not one", async () => {
    const { fx, soyer } = await project();
    for (const id of [crypto.randomUUID(), "../contract"]) {
      const { code, stderr } = fx.cli(["cook", id], { pane: soyer, input: choice("fix/it") });
      expect(code).toBe(1);
      expect(stderr).toContain("type /soyer:cook again");
    }
  });
});

test("different orders start at once, also when origin has moved", async () => {
  const { fx, soyer } = await project();
  const origin = fx.addOrigin();
  fx.git(["fetch", "-q", "origin"]);
  const names = ["fix/one", "fix/two", "fix/three"];
  const orders = names.map((name) => [name, type(fx, soyer, name)] as const);
  const head = moveOrigin(fx, origin);
  const results = await Promise.all(
    orders.map(
      ([name, id]) => fx.background(["cook", id], { pane: soyer, input: choice(name) }).done,
    ),
  );
  for (const result of results) expect(result).toMatchObject({ code: 0, stderr: "" });
  expect(
    efforts(fx)
      .map(({ branch }) => branch)
      .sort(),
  ).toEqual([...names].sort());
  for (const name of names) expect(fx.git(["rev-parse", name])).toBe(head);
  await fx.workers(3);
});

describe("an order is given back when its effort cannot be saved", () => {
  /** Runs these while the contract is locked, so that each has claimed its order before any saves. */
  async function whileLocked(fx: Fixture, soyer: string, calls: [string, string][], ms = 0) {
    const lock = `${fx.contractPath}.lock`;
    writeFileSync(lock, "");
    const running = calls.map(([id, input]) => fx.background(["cook", id], { pane: soyer, input }));
    const claimed = (id: string) =>
      existsSync(join(fx.repo, ".soyer", "orders", `${id}.started.json`));
    await until("the orders are claimed", () => calls.every(([id]) => claimed(id)));
    await Bun.sleep(ms);
    rmSync(lock);
    return Promise.all(running.map(({ done }) => done));
  }

  test("because another took the name at the same moment", async () => {
    const { fx, soyer } = await project();
    const ids = [type(fx, soyer, "one"), type(fx, soyer, "two")];
    const results = await whileLocked(
      fx,
      soyer,
      ids.map((id) => [id, choice("fix/it")]),
    );
    expect(results.map(({ code }) => code).sort()).toEqual([0, 1]);
    expect(efforts(fx)).toHaveLength(1);
    const loser = results.findIndex(({ code }) => code === 1);
    expect(results[loser]!.stderr).toContain("the name fix/it is taken by the effort fix-it");
    expect(results[loser]!.stderr).toContain("Pick another branch and make the call again");

    const again = fx.cli(["cook", ids[loser]!], { pane: soyer, input: choice("fix/other") });
    expect(again).toMatchObject({ code: 0, stderr: "" });
    expect(efforts(fx).map(({ branch }) => branch)).toEqual(["fix/it", "fix/other"]);
    expect(efforts(fx)[1]!.legs[0]!.prompt).toBe(["one", "two"][loser]!);
  });

  test("and the user has to choose another name if the user gave it", async () => {
    const { fx, soyer } = await project();
    const ids = ["one", "two"].map((text) => type(fx, soyer, `--name fix/it ${text}`));
    const results = await whileLocked(
      fx,
      soyer,
      ids.map((id) => [id, "goal: x"]),
    );
    const { stderr } = results.find(({ code }) => code === 1)!;
    expect(stderr).toContain("with another --name");
    expect(stderr).not.toContain("make the call again");
  });

  test("because the contract stays locked", async () => {
    const { fx, soyer } = await project();
    const id = type(fx, soyer, "fix it");
    const [result] = await whileLocked(fx, soyer, [[id, choice("fix/it")]], 6000);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result!.stderr).toContain("another command is changing the contract");
    expect(result!.stderr).toContain("type /soyer:cook again");
    expect(efforts(fx)).toEqual([]);
    const again = fx.cli(["cook", id], { pane: soyer, input: choice("fix/it") });
    expect(again).toMatchObject({ code: 0, stderr: "" });
  });
});

test("orders go after a day", async () => {
  const { fx, soyer } = await project();
  const before = state(fx);
  const folder = join(fx.repo, ".soyer", "orders");
  const old = type(fx, soyer, "one");
  expect(state(fx)).toEqual(before);
  const longAgo = Date.now() / 1000 - 25 * 60 * 60;
  utimesSync(join(folder, `${old}.json`), longAgo, longAgo);
  const recent = type(fx, soyer, "two");
  const latest = type(fx, soyer, "three");
  expect(readdirSync(folder).sort()).toEqual([`${recent}.json`, `${latest}.json`].sort());
});

test("a folder that is in use takes the name, and an empty one does not", async () => {
  const { fx, soyer } = await project();
  const folder = join(fx.repo, ".worktrees", "fix-it");
  fx.git(["worktree", "add", "-q", "-b", "fix-it", folder]);
  const id = type(fx, soyer, "fix it");
  const before = state(fx);
  const { code, stderr } = fx.cli(["cook", id], { pane: soyer, input: choice("fix/it") });
  expect(code).toBe(1);
  expect(stderr).toContain(`the name fix/it is taken by the folder ${folder}`);
  expect(stderr).toContain("Pick another branch and make the call again");
  expect(state(fx)).toEqual(before);

  mkdirSync(join(fx.repo, ".worktrees", "fix-other"));
  expect(fx.cli(["cook", id], { pane: soyer, input: choice("fix/other") }).code).toBe(0);
});
