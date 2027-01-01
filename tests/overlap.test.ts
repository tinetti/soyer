import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Effort } from "../src/contract.ts";
import { sharedFiles } from "../src/overlap.ts";
import { closeAll, createFixture, effort, TEST_TIMEOUT } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

describe("sharedFiles", () => {
  const cases: [string[], string[], string[]][] = [
    [["src/nav.ts"], ["src/nav.ts", "README.md"], ["src/nav.ts"]],
    [["src/"], ["src/nav.ts"], ["src/nav.ts"]],
    [["src/a/b.ts"], ["src/"], ["src/a/b.ts"]],
    [["src/"], ["src/a/"], ["src/a/"]],
    [["src/a/"], ["src/ab.ts"], []],
    [["src/a.ts"], ["src/b.ts"], []],
    [["./src//a.ts"], ["src/a.ts"], ["src/a.ts"]],
    [["./"], ["src/a.ts"], ["src/a.ts"]],
    [["src"], ["src/"], ["src"]],
    [["src/", "src/a.ts"], ["src/a.ts"], ["src/a.ts"]],
    [[], ["src/a.ts"], []],
    [[], [], []],
  ];
  for (const [mine, theirs, shared] of cases)
    test(`${JSON.stringify(mine)} and ${JSON.stringify(theirs)}`, () => {
      expect(sharedFiles(mine, theirs)).toEqual(shared);
    });
});

const touching = (branch: string, ...files: string[]): Effort => ({ ...effort(branch), files });

function project() {
  const fx = createFixture();
  const nav = touching("fix/nav", "src/nav.ts");
  fx.writeContract({ efforts: [touching("feat/login", "src/"), nav] });
  fx.cli(["orchestrator"]);
  const warning = () => {
    const input = {
      tool_name: "Bash",
      tool_input: { command: "bun src/cli.ts start feat-login" },
    };
    const inPlugin = input.tool_input.command.replace(
      "src/cli.ts",
      `${import.meta.dir}/../src/cli.ts`,
    );
    const { stdout } = fx.hook("PreToolUse", { ...input, tool_input: { command: inPlugin } });
    return JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason as string;
  };
  return { fx, nav, warning };
}

test("an unfinished effort is named in the prompt and by start", () => {
  const { fx, nav, warning } = project();
  expect(warning()).toBe("Start feat-login?");
  fx.addWorktree(nav);
  expect(warning()).toBe("Start feat-login? Overlaps fix-nav: src/nav.ts");
  const { stdout } = fx.cli(["start", "feat-login"]);
  expect(stdout).toContain("Overlaps fix-nav: src/nav.ts");
});

test("a branch whose worktree is gone still counts", () => {
  const { fx, warning } = project();
  fx.git(["branch", "fix/nav"]);
  expect(warning()).toContain("Overlaps fix-nav");
});

test("a finished effort does not count", () => {
  const { fx, nav, warning } = project();
  fx.addWorktree(nav);
  fx.setPr("fix/nav", "MERGED");
  expect(warning()).toBe("Start feat-login?");
  expect(fx.cli(["start", "feat-login"]).stdout).not.toContain("Overlaps");
});

test("if overlaps cannot be worked out, the prompt says so", () => {
  const { fx, warning } = project();
  fx.git(["add", "-f", ".soyer/contract.json"]);
  expect(warning()).toContain("Start feat-login? Overlaps are unknown");
});
