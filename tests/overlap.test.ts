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
    const { code, stdout } = fx.cli(["start", "feat-login"]);
    expect(code).toBe(0);
    return stdout;
  };
  return { fx, nav, warning };
}

test("start names an unfinished effort that it overlaps", () => {
  const { fx, nav, warning } = project();
  fx.addWorktree(nav);
  expect(warning()).toContain("Overlaps fix-nav: src/nav.ts");
});

test("an effort that has not started does not count", () => {
  expect(project().warning()).not.toContain("Overlaps");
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
  expect(warning()).not.toContain("Overlaps");
});
