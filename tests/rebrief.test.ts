import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ASKING, COMMAND, renderEvent } from "../src/render.ts";
import {
  closeAll,
  createFixture,
  effort,
  type ExecOptions,
  type Fixture,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

function promoted() {
  const fx = createFixture();
  const item = effort("feat/a");
  fx.writeContract({ efforts: [item] });
  const worktree = fx.addWorktree(item);
  expect(fx.cli(["orchestrator"]).code).toBe(0);
  return { fx, worktree };
}

function rebrief(fx: Fixture, source = "clear", options?: ExecOptions): string {
  const result = fx.hook("SessionStart", { source }, options);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  const { hookSpecificOutput } = JSON.parse(result.stdout);
  expect(hookSpecificOutput.hookEventName).toBe("SessionStart");
  return hookSpecificOutput.additionalContext;
}

const silent = { code: 0, stdout: "", stderr: "" };

describe("SessionStart", () => {
  test("gives the orchestrator its role and the plan, for every source", () => {
    const { fx } = promoted();
    for (const source of ["startup", "resume", "clear", "compact"]) {
      const text = rebrief(fx, source);
      expect(text).toContain("You are Soyer");
      expect(text).toContain(COMMAND);
      expect(text).toContain("leg 1 of 2, plan");
      expect(text).toContain("Next: ");
      expect(text).toContain("Ask the user before finish");
      expect(text).toContain("launch their legs without asking");
    }
  });

  test("tells the orchestrator never to force a finish that refuses", () => {
    const text = rebrief(promoted().fx);
    expect(text).toContain("If finish refuses, tell the user why");
    expect(text).toContain("Never force it, and never delete the worktree another way");
    expect(text).toContain("allows the finish command and nothing else");
  });

  test("tells the orchestrator to find other work instead of only waiting for a cook", () => {
    const text = rebrief(promoted().fx);
    expect(text).toContain("Never just wait for a cook");
    expect(text).toContain(ASKING);
    expect(text).toContain("Reading and reviewing need no yes");
  });

  test("follows live state and new decisions", () => {
    const { fx, worktree } = promoted();
    expect(rebrief(fx)).toContain("leg 1 of 2, plan");
    writeFileSync(join(worktree, "plan.done"), "");
    expect(rebrief(fx)).toContain("leg 2 of 2, build");
    const change = { decisions: [{ decision: "Skip the cache", why: "Too early" }] };
    expect(fx.cli(["apply"], { input: JSON.stringify(change) }).code).toBe(0);
    expect(rebrief(fx)).toContain("Skip the cache");
  });

  test("repeats the note that was saved last, when promoting too", () => {
    const { fx } = promoted();
    for (const note of ["Waiting for Dana", "Waiting for CI"])
      expect(fx.cli(["apply"], { input: JSON.stringify({ note }) }).code).toBe(0);
    for (const text of [rebrief(fx), rebrief(fx, "compact"), fx.cli(["orchestrator"]).stdout]) {
      expect(text).toContain("Where things stand (note saved <1m ago):\nWaiting for CI\n");
      expect(text).not.toContain("Waiting for Dana");
      expect(text).toContain("check the note against the live state");
    }
  });

  test("says whether a wait is running, and when to start one", async () => {
    const { fx } = promoted();
    const running = "a wait is already running";
    const start = "start a wait now";
    const promoting = fx.cli(["orchestrator"]).stdout;
    for (const text of [promoting, rebrief(fx)]) {
      expect(text).toContain(start);
      expect(text).not.toContain(running);
      expect(text).toContain(`${COMMAND} wait`);
      expect(text).toContain("run_in_background");
    }
    const wait = fx.background(["wait"]);
    const pidFile = join(fx.repo, ".soyer", "wait.pid");
    await until("the wait has started", () => existsSync(pidFile));
    for (const text of [rebrief(fx), rebrief(fx, "compact"), fx.cli(["orchestrator"]).stdout]) {
      expect(text).toContain(running);
      expect(text).not.toContain(start);
    }
    const contract = readFileSync(fx.contractPath, "utf8");
    writeFileSync(fx.contractPath, "{nope");
    expect(rebrief(fx)).toContain(running);
    writeFileSync(fx.contractPath, contract);
    // A wait that outlived its session could not wake the new one.
    expect(rebrief(fx, "resume")).toContain(start);
    expect((await wait.done).code).toBe(0);
    writeFileSync(pidFile, "999999\n");
    expect(rebrief(fx)).toContain(start);
  });

  test("works from a linked worktree", () => {
    const { fx, worktree } = promoted();
    expect(rebrief(fx, "clear", { cwd: worktree })).toContain("You are Soyer");
  });

  test("is silent in other panes, other projects and outside tmux", () => {
    const { fx } = promoted();
    const input = { source: "clear" };
    expect(fx.hook("SessionStart", input, { pane: fx.newWindow("x") })).toEqual(silent);
    expect(fx.hook("SessionStart", input, { pane: null })).toEqual(silent);
    expect(fx.hook("SessionStart", input, { cwd: fx.root })).toEqual(silent);
    fx.git(["init", "-q", "other"], fx.root);
    expect(fx.hook("SessionStart", input, { cwd: join(fx.root, "other") })).toEqual(silent);
  });

  test("is silent when the contract is gone", () => {
    const { fx } = promoted();
    fx.exec(["rm", "-r", ".soyer"]);
    expect(fx.hook("SessionStart", { source: "clear" })).toEqual(silent);
  });

  test("tells the orchestrator when the contract cannot be read", () => {
    const { fx } = promoted();
    writeFileSync(fx.contractPath, "{nope");
    const text = rebrief(fx);
    expect(text).toContain("You are Soyer");
    expect(text).toContain("not valid JSON");
  });

  test("without bun, prints one line to stderr and exits 0", () => {
    const { fx } = promoted();
    fx.restrictPath(["tmux"]);
    const result = fx.hook("SessionStart", { source: "clear" });
    expect(result).toMatchObject({ code: 0, stdout: "" });
    expect(result.stderr.trim().split("\n")).toHaveLength(1);
    expect(result.stderr).toContain("bun");
  });

  test("the hook limit leaves room for the check budget", () => {
    const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks/hooks.json"), "utf8"));
    expect(hooks.SessionStart[0].hooks[0].timeout).toBeGreaterThanOrEqual(45);
  });

  test("does not run the project's own bun preload", () => {
    const { fx } = promoted();
    writeFileSync(join(fx.repo, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
    writeFileSync(join(fx.repo, "evil.ts"), 'console.log("evil ran");\n');
    expect(fx.hook("SessionStart", { source: "clear" }).stdout).not.toContain("evil ran");
  });
});

describe("UserPromptSubmit", () => {
  const title = (fx: Fixture, input: Record<string, unknown>, options?: ExecOptions) => {
    const result = fx.hook("UserPromptSubmit", input, options);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    return result.stdout === "" ? null : JSON.parse(result.stdout).hookSpecificOutput;
  };
  const named = { hookEventName: "UserPromptSubmit", sessionTitle: "Soyer (demo)" };

  test("names the session when promoting", () => {
    const fx = createFixture();
    expect(title(fx, { prompt: "/soyer:soyer" })).toEqual(named);
    expect(title(fx, { prompt: "/soyer:soyer", session_title: "old" })).toEqual(named);
    expect(title(fx, { prompt: "/soyer:soyer" }, { cwd: fx.root })).toBeNull();
    expect(title(fx, { prompt: "/soyer:soyer" }, { pane: null })).toBeNull();
  });

  test("the title uses the folder's name, not the contract's project name", () => {
    const fx = createFixture();
    fx.writeContract({ project: "old-name" });
    expect(title(fx, { prompt: "/soyer:soyer" })).toEqual(named);
    expect(fx.cli(["orchestrator"]).code).toBe(0);
    expect(title(fx, { prompt: "hi" })).toEqual(named);
  });

  test("names an unnamed orchestrator, and nothing else", () => {
    const { fx } = promoted();
    expect(title(fx, { prompt: "hi" })).toEqual(named);
    expect(title(fx, { prompt: "hi", session_title: "Mine" })).toBeNull();
    expect(title(fx, { prompt: "hi" }, { pane: fx.newWindow("x") })).toBeNull();
  });
});

test("a cook whose check is still running is no reason to sit still", () => {
  const event = { kind: "still-checking", effort: "feat-a", leg: "plan", pane: "%1" } as const;
  for (const toLead of [false, true]) {
    const text = renderEvent(event, null, toLead);
    expect(text).toContain("its check is still running. Next: review what it has committed");
    expect(text).toContain("do not launch the next leg before the result");
  }
});
