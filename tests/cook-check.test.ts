import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents } from "../src/events.ts";
import { prCheck } from "../src/github.ts";
import { readProgress, refreshProgress } from "../src/progress.ts";
import { choice, efforts, launchedPane, project, start, state, type } from "./helpers/cook.ts";
import { closeAll, type Fixture, until } from "./helpers/fixture.ts";

// One of the checks takes longer than the 20 seconds that it gets.
setDefaultTimeout(60_000);
afterEach(closeAll);

const OPEN_A_PR = "So open a pull request from this branch when the work is ready.";
const check = (...lines: string[]) => choice("fix/it", ...lines);
const savedCheck = (fx: Fixture) => efforts(fx)[0]!.legs[0]!.check;
const brief = async (fx: Fixture) => (await fx.workers(1))[0]!.args.at(-1)!;
const PASSES = "passes already";

describe("with GitHub, the leg's check is", () => {
  test("the PR, if Claude gave none", async () => {
    const { fx, soyer } = await project();
    const { code, stdout } = start(fx, soyer, "fix it", check());
    expect(code).toBe(0);
    expect(stdout).toContain("Check: the branch has a pull request, because");
    expect(savedCheck(fx)).toBe(prCheck("fix/it"));
    expect(await brief(fx)).toContain(OPEN_A_PR);
  });

  test.each(["false", "sleep 30"])("Claude's, if that does not pass yet: %s", async (given) => {
    const { fx, soyer } = await project();
    const { code, stdout } = start(fx, soyer, "fix it", check(`check: ${given}`));
    expect(code).toBe(0);
    expect(stdout).toContain(`Check, which you gave: ${given}\n`);
    expect(stdout).not.toContain(PASSES);
    expect(savedCheck(fx)).toBe(given);
    const text = await brief(fx);
    expect(text).toContain(`exits 0:\n\n${given}\n`);
    expect(text).not.toContain(OPEN_A_PR);
  });

  test("the PR, if Claude's passes already", async () => {
    const { fx, soyer } = await project();
    const { code, stdout } = start(fx, soyer, "fix it", check("check: true"));
    expect(code).toBe(0);
    expect(stdout).toContain(PASSES);
    expect(savedCheck(fx)).toBe(prCheck("fix/it"));
    expect(await brief(fx)).toContain(OPEN_A_PR);
  });
});

const MEANWHILE = "Check, which the plan was given meanwhile: test -f theirs\n";
test.each([
  ["its check", "false", true, "test -f theirs", MEANWHILE],
  ["the rest", "false", true, null, "Check, which you gave: "],
  ["its check, if Claude's passes already", "true", true, "test -f theirs", MEANWHILE],
  ["the rest, if Claude's passes already", "true", true, null, PASSES],
  ["the rest, without GitHub", "false", false, null, "Check, which you gave: "],
])("what Soyer changes during the trial is kept: %s", async (_, ends, gitHub, theirs, note) => {
  const { fx, soyer } = await project();
  if (!gitHub) fx.failGh("not logged in");
  const go = join(fx.root, "go");
  const given = `until test -f '${go}'; do sleep 0.1; done; ${ends}`;
  const id = type(fx, soyer, "fix it");
  const input = check(`check: ${given}`);
  const running = fx.background(["cook", id], { pane: soyer, input });
  await until("the worktree is there", () => existsSync(join(fx.repo, ".worktrees", "fix-it")));

  const [saved] = efforts(fx);
  const [work] = saved!.legs;
  const changed = {
    ...{ ...saved!, goal: "Changed", files: ["new/"] },
    legs: [{ ...work!, prompt: "changed too", check: theirs ?? work!.check }],
  };
  const change = JSON.stringify({ efforts: [changed] });
  expect(fx.cli(["apply"], { pane: soyer, input: change }).code).toBe(0);
  writeFileSync(go, "");

  const { code, stdout } = await running.done;
  expect(code).toBe(0);
  expect(stdout).toContain(note);
  const ours = ends === "true" ? prCheck("fix/it") : given;
  const legs = [{ ...changed.legs[0]!, check: theirs ?? ours }];
  expect(efforts(fx)).toEqual([{ ...changed, legs }]);
  expect(await brief(fx)).toContain("changed too");
});

test("a cook that Soyer launches during the trial is reported, and its check stays", async () => {
  const { fx, soyer } = await project();
  const { pane } = await fx.openCook();
  const go = join(fx.root, "go");
  const given = `until test -f '${go}'; do sleep 0.1; done; false`;
  const id = type(fx, pane, "fix it");
  const running = fx.background(["cook", id], { pane, input: check(`check: ${given}`) });
  await until("the worktree is there", () =>
    existsSync(join(fx.repo, ".worktrees", "fix-it", ".git")),
  );
  const launched = launchedPane(fx.cli(["launch", "fix-it"], { pane: soyer }).stdout);
  writeFileSync(go, "");

  const { code, stdout } = await running.done;
  expect(code).toBe(0);
  expect(stdout).toContain(`launched it already, in pane ${launched}`);
  expect(stdout).toContain("is not used");
  expect(savedCheck(fx)).toBe(prCheck("fix/it"));
  expect(await fx.workers(1)).toHaveLength(1);
  const [event] = readEvents(fx.repo).map(({ event }) => event);
  expect(event).toMatchObject({ kind: "started", effort: "fix-it", pane: launched });
  expect(event).not.toHaveProperty("retry");
});

describe("without GitHub", () => {
  test("a check is needed", async () => {
    const { fx, soyer } = await project();
    fx.failGh("not logged in");
    const id = type(fx, soyer, "fix it");
    const before = state(fx);
    const { code, stderr } = fx.cli(["cook", id], { pane: soyer, input: check() });
    expect(code).toBe(1);
    expect(stderr).toContain("needs a specific check");
    expect(stderr).toContain("not logged in");
    expect(state(fx)).toEqual(before);
  });

  test.each([
    ["false", false],
    ["sleep 30", false],
    ["true", true],
  ])("Claude's check is used: %s", async (given, warns) => {
    const { fx, soyer } = await project();
    fx.failGh("not logged in");
    const { code, stdout } = start(fx, soyer, "fix it", check(`check: ${given}`));
    expect(code).toBe(0);
    expect(savedCheck(fx)).toBe(given);
    expect(stdout.includes("will count as done as soon as the cook stops")).toBe(warns);
    expect(await brief(fx)).not.toContain(OPEN_A_PR);
  });
});

test("the PR check passes once there is a PR that is open or merged", async () => {
  const { fx, soyer } = await project();
  start(fx, soyer, "fix it", check());
  const status = () => fx.cli(["status"], { pane: soyer }).stdout;
  expect(status()).toContain("check does not pass");
  fx.setPr("fix/it", "CLOSED");
  expect(status()).toContain("check does not pass");
  fx.setPr("fix/it", "OPEN");
  expect(status()).toContain("every leg is done; ask the user to review PR #7");
  fx.setPr("fix/it", "MERGED");
  expect(status()).toContain("fix-it: finished");
  const run = () => fx.exec(["sh", "-c", prCheck("fix/it")]).code;
  expect(run()).toBe(0);
  fx.setPr("fix/it", "CLOSED");
  expect(run()).toBe(1);
});

test("the board sees a PR that was opened without a new commit", async () => {
  const { fx, soyer } = await project();
  const { stdout } = start(fx, soyer, "fix it", check());
  await fx.workers(1);
  await fx.quit(launchedPane(stdout));
  const result = async () => {
    const progress = await readProgress(fx.repo);
    const { signal } = new AbortController();
    await refreshProgress(fx.repo, progress, { again: false, signal });
    return progress.results.get("fix-it")!.checks.get("work")!.result;
  };
  expect(await result()).toBe("fail");
  fx.setPr("fix/it", "OPEN");
  expect(await result()).toBe("pass");
});

test("a branch name that a shell would read is safe in the check", async () => {
  const { fx, soyer } = await project();
  const branch = "fix/$(touch${IFS}ran)'s;";
  expect(start(fx, soyer, "fix it", choice(branch))).toMatchObject({ code: 0 });
  fx.setPr(branch, "OPEN");
  expect(fx.exec(["sh", "-c", savedCheck(fx)]).code).toBe(0);
  expect(fx.ghCalls()).toContain(`pr list --head ${branch} --state all --json state`);
  expect(fx.git(["status", "--porcelain"])).toBe("");
});
