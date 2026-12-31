import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND } from "../src/render.ts";
import {
  closeAll,
  createFixture,
  effort,
  type ExecOptions,
  type Fixture,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

function promoted() {
  const fx = createFixture();
  const item = effort("feat/a");
  fx.writeContract({ efforts: [item] });
  const worktree = fx.addWorktree(item);
  expect(fx.cli(["promote"]).code).toBe(0);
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
    }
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
    expect(title(fx, { prompt: "/soyer:promote" })).toEqual(named);
    expect(title(fx, { prompt: "/soyer:promote", session_title: "old" })).toEqual(named);
    expect(title(fx, { prompt: "/soyer:promote" }, { cwd: fx.root })).toBeNull();
    expect(title(fx, { prompt: "/soyer:promote" }, { pane: null })).toBeNull();
  });

  test("names an unnamed orchestrator, and nothing else", () => {
    const { fx } = promoted();
    expect(title(fx, { prompt: "hi" })).toEqual(named);
    expect(title(fx, { prompt: "hi", session_title: "Mine" })).toBeNull();
    expect(title(fx, { prompt: "hi" }, { pane: fx.newWindow("x") })).toBeNull();
  });
});
