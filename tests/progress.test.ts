import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  readCheck,
  readPr,
  readProgress,
  readResults,
  refreshProgress,
  type RefreshOptions,
  saveCheck,
  type SavedCheck,
  savePr,
} from "../src/progress.ts";
import { settle } from "../src/settle.ts";
import {
  alive,
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  openOrchestrator,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** Checks that count their runs in the project's folder, where git does not see them. */
function setUp({ legs = ["plan"], start = true } = {}) {
  const fx = createFixture();
  const logged = (id: string, then: string) => `echo ${id} >> "${fx.root}/runs"; ${then}`;
  const item = effort(
    "feat/a",
    legs.map((id) => leg(id, logged(id, `test -f "${fx.root}/${id}.ok"`))),
  );
  fx.writeContract({ efforts: [item] });
  const worktree = start ? fx.addWorktree(item) : "";
  return {
    ...{ fx, item, worktree, logged },
    /** The checks that ran since the last look. */
    runs() {
      const file = join(fx.root, "runs");
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      rmSync(file, { force: true });
      return text.split("\n").filter(Boolean);
    },
    pass: (id: string) => writeFileSync(join(fx.root, `${id}.ok`), ""),
    unpass: (id: string) => rmSync(join(fx.root, `${id}.ok`)),
    commit: () => fx.git(["commit", "-q", "--allow-empty", "-m", "more"], worktree),
  };
}

/** What opening the popup does, or `r` with `again`. */
async function refresh(fx: Fixture, options: Partial<RefreshOptions> = {}) {
  const progress = await readProgress(fx.repo);
  const busy: string[] = [];
  await refreshProgress(fx.repo, progress, {
    ...{ again: false, signal: new AbortController().signal },
    busy: (id) => busy.push(id),
    ...options,
  });
  return { ...progress, busy };
}
const again = { again: true };

/** A pane that counts as a cook of the effort. */
function addCook(fx: Fixture, tags: Record<string, string>) {
  const pane = fx.newWindow("feat-a");
  fx.tag(pane, { root: fx.repo, effort: "feat-a", leg: "plan", number: "1", ...tags });
  return pane;
}

const saved = (values: Partial<SavedCheck> = {}): SavedCheck => ({
  ...{ check: "true", commit: "abc", result: "pass", at: 1000 },
  ...values,
});

describe("when a check runs", () => {
  test("without a saved result, on opening and on r", async () => {
    for (const options of [{}, again]) {
      const { fx, runs } = setUp();
      await refresh(fx, options);
      expect(runs()).toEqual(["plan"]);
      expect(readCheck(fx.repo, "feat-a", "plan")!.result).toBe("fail");
    }
  });

  test("with the same command and commit, only on r and only for the current leg", async () => {
    const { fx, runs, pass } = setUp({ legs: ["plan", "build", "ship"] });
    pass("plan");
    await refresh(fx);
    expect(runs()).toEqual(["plan", "build"]);
    await refresh(fx);
    expect(runs()).toEqual([]);
    await refresh(fx, again);
    expect(runs()).toEqual(["build"]);

    // Once it passes, the next leg has its turn.
    pass("build");
    await refresh(fx, again);
    expect(runs()).toEqual(["build", "ship"]);
    pass("ship");
    await refresh(fx, again);
    expect(runs()).toEqual(["ship"]);
    await refresh(fx, again);
    expect(runs()).toEqual([]);
  });

  test("once after a new commit, and once after the command was edited", async () => {
    for (const options of [{}, again]) {
      const { fx, item, runs, pass, commit, logged, worktree } = setUp({ legs: ["plan", "build"] });
      pass("plan");
      await refresh(fx);
      runs();
      commit();
      await refresh(fx, options);
      expect(runs()).toEqual(["plan", "build"]);
      expect(readCheck(fx.repo, "feat-a", "plan")!.commit).toBe(
        fx.git(["rev-parse", "HEAD"], worktree),
      );
      await refresh(fx);
      expect(runs()).toEqual([]);

      const edited = [leg("plan", logged("edited", "true")), item.legs[1]!];
      fx.writeContract({ efforts: [{ ...item, legs: edited }] });
      await refresh(fx);
      expect(runs()).toEqual(["edited"]);
      await refresh(fx);
      expect(runs()).toEqual([]);
    }
  });

  test("not for uncommitted changes, until r", async () => {
    const { fx, runs, worktree } = setUp();
    await refresh(fx);
    runs();
    writeFileSync(join(worktree, "new"), "");
    await refresh(fx);
    expect(runs()).toEqual([]);
    await refresh(fx, again);
    expect(runs()).toEqual(["plan"]);
  });

  const now = () => String(Math.floor(Date.now() / 1000));
  test("not while a cook of the effort starts, works or is checked", async () => {
    const { fx, runs } = setUp();
    const pane = addCook(fx, { state: "", started_at: now() });
    const states: Record<string, string>[] = [
      {},
      { state: "working" },
      { settling: now() },
      { role: "lead", leg: "", settling: "" },
    ];
    for (const tags of states) {
      fx.tag(pane, tags);
      for (const options of [{}, again])
        expect((await refresh(fx, options)).busy).toEqual(["feat-a"]);
    }
    expect(runs()).toEqual([]);

    // Nothing tells that a prompt was approved, so a cook that shows one may be working. Without a
    // code it is not known why it needs the user.
    for (const need of ["question", "permission", "dialog", ""])
      for (const role of ["lead", ""]) {
        fx.tag(pane, { state: "attention", need, role });
        for (const options of [{}, again])
          expect((await refresh(fx, options)).busy).toEqual(["feat-a"]);
      }
    expect(runs()).toEqual([]);

    // A lead that only waits is no reason, and nor is a cook that has stopped.
    for (const [state, need] of [["idle"], ["done"], ["attention", "check-failed"]]) {
      fx.tag(pane, { state: state!, need: need ?? "", role: "lead" });
      expect((await refresh(fx, again)).busy).toEqual([]);
      expect(runs()).toEqual(["plan"]);
    }
  });

  test("not if a cook starts between opening and the check", async () => {
    const { fx, runs, pass } = setUp({ legs: ["plan", "build"] });
    pass("plan");
    let started = false;
    const { busy } = await refresh(fx, {
      changed() {
        // The first leg's result has just come in, and the second leg's check is next.
        if (started || !readCheck(fx.repo, "feat-a", "plan")) return;
        started = true;
        addCook(fx, { state: "working" });
      },
    });
    expect(started).toBe(true);
    expect(busy).toEqual(["feat-a"]);
    expect(runs()).toEqual(["plan"]);
  });

  test("not for an effort that is merged, not started or without a worktree", async () => {
    for (const options of [{}, again]) {
      const merged = setUp();
      merged.fx.setPr("feat/a", "MERGED");
      await refresh(merged.fx, options);
      expect(merged.runs()).toEqual([]);
      expect(readPr(merged.fx.repo, "feat-a")!.pr).toMatchObject({ state: "MERGED" });

      const { fx, runs } = setUp({ start: false });
      await refresh(fx, options);
      fx.git(["branch", "feat/a"]);
      await refresh(fx, options);
      expect(runs()).toEqual([]);
    }
  });

  test("not if git cannot list the worktrees, and the saved results stay", async () => {
    const { fx, runs } = setUp();
    await refresh(fx);
    runs();
    const progress = await readProgress(fx.repo);
    await refreshProgress(
      fx.repo,
      { ...progress, git: null },
      { ...again, signal: new AbortController().signal },
    );
    expect(runs()).toEqual([]);
    expect(progress.results.get("feat-a")!.checks.get("plan")!.result).toBe("fail");
  });
});

describe("the check of a cook that stops", () => {
  test("is saved, and opening the popup does not run it again", async () => {
    const { fx, item, runs, pass, worktree } = setUp();
    fx.git(["worktree", "remove", worktree]);
    fx.git(["branch", "-D", item.branch]);
    await openOrchestrator(fx);
    expect(fx.cli(["start", "feat-a"]).code).toBe(0);
    const { pane } = (await fx.workers(1))[0]!;
    await fx.fire(pane, "SessionStart", { source: "startup" });
    await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
    pass("plan");
    await fx.fire(pane, "Stop");
    await until("it is done", () => fx.option(pane, "@soyer_state") === "done");
    expect(runs()).toEqual(["plan"]);
    expect(readCheck(fx.repo, "feat-a", "plan")).toEqual({
      check: item.legs[0]!.check,
      commit: fx.git(["rev-parse", "HEAD"], worktree),
      result: "pass",
      at: expect.any(Number),
    });
    await refresh(fx);
    expect(runs()).toEqual([]);
  });

  const stop = (fx: Fixture, pane: string, checkMs?: number) =>
    settle(
      { root: fx.repo, effort: "feat-a", leg: "plan", pane, attempt: "1", turn: "t" },
      { checkMs },
    );
  const working = { state: "working", attempt: "1", turn: "t" };

  test("counts also if it fails to save, or takes too long", async () => {
    const { fx, item, pass } = setUp();
    pass("plan");
    const pane = addCook(fx, working);
    writeFileSync(join(fx.repo, ".soyer", "progress"), "in the way");
    await stop(fx, pane);
    expect(fx.option(pane, "@soyer_state")).toBe("done");
    expect(readCheck(fx.repo, "feat-a", "plan")).toBeUndefined();

    rmSync(join(fx.repo, ".soyer", "progress"));
    fx.writeContract({ efforts: [{ ...item, legs: [leg("plan", "sleep 60")] }] });
    fx.tag(pane, working);
    await stop(fx, pane, 200);
    expect(fx.option(pane, "@soyer_state")).toBe("attention");
    expect(readCheck(fx.repo, "feat-a", "plan")!.result).toBe("timeout");
  });

  test("saves nothing if it could not run", async () => {
    const { fx } = setUp({ start: false });
    const pane = addCook(fx, working);
    await stop(fx, pane);
    expect(fx.option(pane, "@soyer_need")).toBe("check-broken");
    expect(existsSync(join(fx.repo, ".soyer", "progress"))).toBe(false);
  });

  test("wins over a check that the popup started before it", async () => {
    const { fx, item } = setUp();
    const began = join(fx.root, "began");
    const go = join(fx.root, "go");
    const check = `touch "${began}"; while [ ! -f "${go}" ]; do sleep 0.05; done; false`;
    fx.writeContract({ efforts: [{ ...item, legs: [leg("plan", check)] }] });
    const refreshed = refresh(fx);
    await until("the check runs", () => existsSync(began));
    const newer = saved({ check, at: Date.now() });
    saveCheck(fx.repo, "feat-a", "plan", newer);
    await Bun.sleep(5);
    writeFileSync(go, "");
    expect((await refreshed).results.get("feat-a")!.checks.get("plan")).toEqual(newer);
    expect(readCheck(fx.repo, "feat-a", "plan")).toEqual(newer);
  });
});

test("closing stops the check, all that it started, and gh, and saves nothing", async () => {
  const { fx, item } = setUp();
  const other = effort("feat/b");
  const pidFile = join(fx.root, "pid");
  const check = `sleep 60 & echo $! > "${pidFile}.tmp"; mv "${pidFile}.tmp" "${pidFile}"; wait`;
  fx.writeContract({ efforts: [{ ...item, legs: [leg("plan", check), leg("build")] }, other] });
  fx.hangGh(other.branch);
  const closing = new AbortController();
  const refreshed = refresh(fx, { signal: closing.signal });
  await until("the check runs", () => existsSync(pidFile));
  const closed = Date.now();
  closing.abort();
  const { results } = await refreshed;
  expect(Date.now() - closed).toBeLessThan(1000);
  const pid = Number(readFileSync(pidFile, "utf8"));
  await until("its child is dead", () => !alive(pid), 2000);
  expect(results.get("feat-a")!.checks.size).toBe(0);
  expect(readCheck(fx.repo, "feat-a", "plan")).toBeUndefined();
  expect(readPr(fx.repo, "feat-b")).toBeUndefined();

  // One that has closed already starts nothing.
  rmSync(pidFile);
  await refresh(fx, { signal: closing.signal });
  expect(existsSync(pidFile)).toBe(false);
});

test("a check that is stopped can clean up, and is killed if it does not end", async () => {
  const { fx, item } = setUp();
  const file = (name: string) => join(fx.root, name);
  const began = `echo $$ > "${file("pid")}.tmp"; mv "${file("pid")}.tmp" "${file("pid")}"`;
  const loop = "while :; do sleep 0.05; done";
  // Its own shell ends at once, and what it prints may have nobody left to read it.
  const tidy = `trap 'sleep 0.3; echo bye; echo bye; touch "${file("clean")}"; exit' TERM; ${began}; ${loop}`;
  const stubborn = `trap '' TERM; ${began}; ${loop}`;
  const stop = async (script: string) => {
    rmSync(file("pid"), { force: true });
    writeFileSync(file("check.sh"), script);
    const check = `sh "${file("check.sh")}"; true`;
    fx.writeContract({ efforts: [{ ...item, legs: [leg("plan", check)] }] });
    const closing = new AbortController();
    const refreshed = refresh(fx, { signal: closing.signal });
    await until("the check runs", () => existsSync(file("pid")));
    const closed = Date.now();
    closing.abort();
    await refreshed;
    expect(Date.now() - closed).toBeLessThan(250);
    return Number(readFileSync(file("pid"), "utf8"));
  };
  const first = await stop(tidy);
  await until("it has cleaned up", () => existsSync(file("clean")), 3000);
  await until("it has ended", () => !alive(first), 3000);
  const second = await stop(stubborn);
  expect(alive(second)).toBe(true);
  await until("it was killed", () => !alive(second), 8000);
  expect(readCheck(fx.repo, "feat-a", "plan")).toBeUndefined();
});

test("a check that runs out of time never replaces a pass of the same command", async () => {
  const { fx, item } = setUp();
  const [slow, next] = [leg("plan", "sleep 60"), leg("build", "true")];
  fx.writeContract({ efforts: [{ ...item, legs: [slow, next] }] });
  const passes = { plan: saved({ check: slow.check }), build: saved({ check: next.check }) };
  for (const [id, pass] of Object.entries(passes)) saveCheck(fx.repo, "feat-a", id, pass);
  for (const options of [{}, again]) {
    const { results, problems } = await refresh(fx, { ...options, budgetMs: 200 });
    expect(Object.fromEntries(results.get("feat-a")!.checks)).toEqual(passes);
    expect(readCheck(fx.repo, "feat-a", "plan")).toEqual(passes.plan);
    expect([...problems]).toEqual([expect.stringMatching(/^feat-a: .*plan.*last result/)]);
  }
  // A pass of another command says nothing about this one.
  saveCheck(fx.repo, "feat-a", "plan", saved({ check: "before" }));
  const { results } = await refresh(fx, { budgetMs: 200 });
  expect(results.get("feat-a")!.checks.get("plan")!.result).toBe("timeout");
});

test("all checks share one budget, and one that never started has no result", async () => {
  const { fx } = setUp();
  const slow = effort("feat/b", [leg("plan", "sleep 0.4"), leg("build", "sleep 60")]);
  const late = effort("feat/c", [leg("plan", "sleep 0.9; true"), leg("build", "true")]);
  for (const item of [slow, late]) fx.addWorktree(item);
  fx.writeContract({ efforts: [slow, late] });
  const started = Date.now();
  const { results } = await refresh(fx, { budgetMs: 800 });
  expect(Date.now() - started).toBeLessThan(5000);
  const kinds = (id: string) =>
    [...results.get(id)!.checks].map(([name, { result }]) => [name, result]);
  expect(kinds("feat-b")).toEqual([
    ["plan", "pass"],
    ["build", "timeout"],
  ]);
  expect(kinds("feat-c")).toEqual([["plan", "timeout"]]);

  const none = await refresh(fx, { again: true, budgetMs: 0 });
  expect(none.results.get("feat-c")!.checks.get("plan")!.result).toBe("timeout");
});

describe("pull requests", () => {
  test("are looked up on opening and on r", async () => {
    const { fx } = setUp({ start: false });
    await refresh(fx);
    expect(fx.prLookups("feat/a")).toBe(1);
    expect(readPr(fx.repo, "feat-a")!.pr).toBe("none");
    fx.setPr("feat/a", "OPEN");
    await refresh(fx, again);
    expect(fx.prLookups("feat/a")).toBe(2);
    expect(readPr(fx.repo, "feat-a")!.pr).toMatchObject({ number: 7, state: "OPEN" });
  });

  test("keep their saved state if gh fails or is missing, with the reason", async () => {
    const { fx } = setUp({ start: false });
    fx.setPr("feat/a", "OPEN");
    await refresh(fx);
    const before = readPr(fx.repo, "feat-a");
    fx.failGh("HTTP 502");
    const failed = await refresh(fx, again);
    expect([...failed.problems]).toEqual(["GitHub could not be reached: HTTP 502"]);
    fx.restrictPath(["tmux"]);
    const missing = await refresh(fx);
    expect([...missing.problems]).toEqual([expect.stringMatching(/GitHub.*gh/)]);
    expect(missing.results.get("feat-a")!.pr).toEqual(before!);
    expect(readPr(fx.repo, "feat-a")).toEqual(before!);
  });
});

describe("the files", () => {
  const file = (fx: Fixture) =>
    join(fx.repo, ".soyer", "progress", "checks", "feat-a", "plan.json");

  test("lose nothing but time when they are deleted", async () => {
    const { fx, pass, runs } = setUp({ legs: ["plan", "build"] });
    pass("plan");
    const view = ({ results }: Awaited<ReturnType<typeof refresh>>) => {
      const { pr, checks } = results.get("feat-a")!;
      return { pr: pr!.pr, checks: [...checks].map(([id, check]) => [id, { ...check, at: 0 }]) };
    };
    const before = view(await refresh(fx));
    runs();
    rmSync(join(fx.repo, ".soyer", "progress"), { recursive: true });
    expect(view(await refresh(fx))).toEqual(before);
    expect(runs()).toEqual(["plan", "build"]);
  });

  test("count as no result if they are missing or damaged", () => {
    const { fx } = setUp({ start: false });
    saveCheck(fx.repo, "feat-a", "plan", saved());
    savePr(fx.repo, "feat-a", { pr: "none", at: 1 });
    expect(readCheck(fx.repo, "feat-a", "plan")).toEqual(saved());
    const good = readFileSync(file(fx), "utf8");
    const pr = join(fx.repo, ".soyer", "progress", "prs", "feat-a.json");
    for (const text of [
      ...["", good.slice(0, -5), "null", "3", "[]", "{}"],
      ...[{ result: "maybe" }, { at: "1" }, { at: null }, { check: 1 }, { commit: null }].map(
        (values) => JSON.stringify({ ...saved(), ...values }),
      ),
    ]) {
      writeFileSync(file(fx), text);
      writeFileSync(pr, text);
      expect(readCheck(fx.repo, "feat-a", "plan")).toBeUndefined();
      expect(readPr(fx.repo, "feat-a")).toBeUndefined();
    }
  });

  test("are not written if .soyer is gone, or the disk cannot be written to", async () => {
    const { fx, runs } = setUp();
    const soyer = join(fx.repo, ".soyer");
    chmodSync(soyer, 0o555);
    try {
      const { results } = await refresh(fx);
      // What was found now is there all the same.
      expect(results.get("feat-a")!.checks.get("plan")!.result).toBe("fail");
      expect(results.get("feat-a")!.pr!.pr).toBe("none");
      expect(runs()).toEqual(["plan"]);
    } finally {
      chmodSync(soyer, 0o755);
    }
    expect(readdirSync(soyer)).toEqual(["contract.json"]);
    rmSync(soyer, { recursive: true });
    saveCheck(fx.repo, "feat-a", "plan", saved());
    expect(existsSync(soyer)).toBe(false);
  });

  test("keep the results of processes that save at the same time", async () => {
    const { fx } = setUp({ start: false });
    const module = join(dirname(import.meta.dir), "src", "progress.ts");
    const writer = (name: string) => `
      const { saveCheck } = await import(${JSON.stringify(module)});
      for (let i = 1; i <= 200; i++)
        for (const leg of ["shared", ${JSON.stringify(name)}])
          saveCheck(${JSON.stringify(fx.repo)}, "feat-a", leg,
            { check: ${JSON.stringify(name)}.repeat(500), commit: "c", result: "pass", at: i });`;
    const codes = ["one", "two"].map(
      (name) => Bun.spawn([process.execPath, "-e", writer(name)]).exited,
    );
    expect(await Promise.all(codes)).toEqual([0, 0]);
    for (const name of ["one", "two", "shared"])
      expect(readCheck(fx.repo, "feat-a", name)!.at).toBe(200);
    expect(readdirSync(dirname(file(fx))).sort()).toEqual(["one.json", "shared.json", "two.json"]);
  });

  test("of efforts that left the plan are ignored, and newer results in memory stay", () => {
    const { fx, item } = setUp({ start: false });
    saveCheck(fx.repo, "gone", "plan", saved());
    saveCheck(fx.repo, "feat-a", "plan", saved({ at: 5 }));
    const known = (at: number) =>
      new Map([["feat-a", { checks: new Map([["plan", saved({ at })]]) }]]);
    expect([...readResults(fx.repo, [item]).keys()]).toEqual(["feat-a"]);
    const at = (results: ReturnType<typeof readResults>) =>
      results.get("feat-a")!.checks.get("plan")!.at;
    expect(at(readResults(fx.repo, [item], known(9)))).toBe(9);
    expect(at(readResults(fx.repo, [item], known(1)))).toBe(5);
    mkdirSync(join(fx.repo, ".soyer", "progress", "prs"));
    expect(readResults(fx.repo, [item]).get("feat-a")!.pr).toBeUndefined();
  });
});
