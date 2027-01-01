import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { saveReport } from "../src/reports.ts";
import { closeAll, createFixture, effort, type Fixture, TEST_TIMEOUT } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const run = (conclusion: string, status = "COMPLETED") => ({ status, conclusion });

function project(pr: Record<string, unknown> = {}, ref = "47"): Fixture {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  fx.setPrView(ref, {
    ...{ number: 47, title: "Show the\nquickest drivers", state: "OPEN", isDraft: false },
    ...{ headRefName: "feat/a", baseRefName: "main", isCrossRepository: false },
    ...{ changedFiles: 37, additions: 750, deletions: 140 },
    ...{ url: "https://example.test/pull/47", statusCheckRollup: [run("SUCCESS"), run("SKIPPED")] },
    ...pr,
  });
  return fx;
}

function reason(fx: Fixture, command: string): string {
  const result = fx.hook("PreToolUse", { tool_name: "Bash", tool_input: { command } });
  expect(result).toMatchObject({ code: 0, stderr: "" });
  const { hookSpecificOutput } = JSON.parse(result.stdout);
  expect(hookSpecificOutput.permissionDecision).toBe("ask");
  return hookSpecificOutput.permissionDecisionReason;
}

test("a merge says which PR, how its checks stand, and what its cook said", () => {
  const fx = project();
  saveReport(fx.repo, "feat-a", "build", "The list shows who is quickest.\n\nDetails");
  expect(reason(fx, "gh pr merge 47 --squash").split("\n")).toEqual([
    "Merge PR #47 into main: Show the quickest drivers?",
    "Checks: 2 passed. Size: 37 files, +750 -140.",
    "Goal: Goal of feat/a",
    "Leg 2 (build) last said: The list shows who is quickest.",
    "https://example.test/pull/47",
  ]);
});

test("warns about a PR that is not ready", () => {
  const checks = [
    ...[run("SUCCESS"), run("FAILURE"), run("", "IN_PROGRESS")],
    ...[{ state: "PENDING" }, { state: "ERROR" }, { state: "SUCCESS" }],
  ];
  const text = reason(
    project({ isDraft: true, statusCheckRollup: checks, headRefName: "other" }),
    "gh pr merge 47",
  );
  expect(text).toContain("It is a draft. Checks: 2 failed, 2 running, 2 passed.");
  expect(text).not.toContain("Goal:");
  expect(reason(project({ statusCheckRollup: [] }), "gh pr merge 47")).toContain("Checks: none.");
  expect(reason(project({ state: "MERGED" }), "gh pr merge 47")).toContain("It is already merged.");
});

test("a fork's branch is not taken for an effort's", () => {
  const text = reason(project({ isCrossRepository: true }), "gh pr merge 47");
  expect(text).not.toContain("Goal:");
});

test("finds the PR however the command names it", () => {
  const fx = project();
  for (const command of [
    "gh pr merge --squash --match-head-commit abc123 47",
    "gh pr merge -b 'a body' 47",
    "N=47; gh pr merge $N --squash",
    'PR=47; gh pr merge "${PR}"',
    "gh api -X PUT repos/o/r/pulls/47/merge",
    "gh pr merge 47 -R o/r",
  ])
    expect([command, reason(fx, command)]).toEqual([command, expect.stringContaining("PR #47")]);
  expect(reason(project({}, "current"), "gh pr merge --squash")).toContain("PR #47");
  expect(reason(project({}, "feat-a"), "gh pr merge feat/a")).toContain("PR #47");
});

test("asks GitHub about the repo that the command names", () => {
  const fx = project();
  reason(fx, "gh pr merge 47 -R o/r");
  expect(fx.ghCalls().at(-1)).toContain("--repo o/r");
  reason(fx, "gh api -X PUT repos/o/two/pulls/47/merge");
  expect(fx.ghCalls().at(-1)).toContain("--repo o/two");
});

test("says so when it cannot tell which PR is meant, and still asks", () => {
  const fx = project();
  fx.setPrView("current", { number: 47, title: "Of this branch" });
  for (const command of [
    "gh pr merge $(cat number)",
    "gh pr merge $UNKNOWN",
    "GH_REPO=o/r gh pr merge 47",
    "export GH_REPO=o/r; gh pr merge 47",
    "gh pr merge 99",
  ]) {
    const text = reason(fx, command);
    expect([command, text]).toEqual([command, expect.stringContaining("cannot tell which")]);
    expect(text).not.toContain("PR #47");
  }
  writeFileSync(fx.contractPath, "{");
  expect(reason(fx, "gh pr merge 47")).toContain("PR #47");
});

test("many slow lookups do not add up, because a guard that runs out of time blocks nothing", () => {
  const fx = project();
  fx.slowGh(1);
  const started = Date.now();
  reason(fx, [1, 2, 3, 4, 5, 6].map((number) => `gh pr merge ${number}`).join("; "));
  expect(Date.now() - started).toBeLessThan(4000);
});
