import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recognise } from "../src/guard.ts";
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

function project(): Fixture {
  const fx = createFixture();
  fx.writeContract({});
  return fx;
}

type Input = Record<string, unknown>;
const bash = (command: string): Input => ({ tool_name: "Bash", tool_input: { command } });

function decide(fx: Fixture, input: Input, options?: ExecOptions) {
  const result = fx.hook("PreToolUse", input, options);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  return result.stdout === "" ? null : JSON.parse(result.stdout).hookSpecificOutput;
}

const STOPS: [string, Input][] = [
  ["merge", bash("gh pr merge 3 --squash")],
  ["merge through the API", bash("gh api -X PUT repos/o/r/pulls/3/merge")],
  ["git worktree remove", bash("git worktree remove .worktrees/feat-a")],
  ["git -C", bash("git -C .worktrees/feat-b worktree remove ../feat-a")],
  ["rm", bash("rm -rf .worktrees/feat-a")],
  ["ExitWorktree", { tool_name: "ExitWorktree", tool_input: { action: "remove" } }],
];

for (const [name, input] of STOPS)
  test(`${name}: asks, or is denied where nobody would be asked`, () => {
    const fx = project();
    const worktree = fx.addWorktree(effort("feat/b"));
    for (const permission_mode of ["default", "auto", "acceptEdits"])
      expect(decide(fx, { ...input, permission_mode })).toMatchObject({
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: expect.any(String),
      });
    for (const permission_mode of ["bypassPermissions", "dontAsk"])
      expect(decide(fx, { ...input, permission_mode }).permissionDecision).toBe("deny");
    expect(decide(fx, input, { cwd: worktree, pane: null }).permissionDecision).toBe("ask");
  });

test("is silent in projects without a contract, outside git and in a submodule", () => {
  const fx = createFixture();
  for (const [, input] of STOPS) expect(decide(fx, input)).toBeNull();
  expect(decide(fx, STOPS[0]![1], { cwd: fx.root })).toBeNull();
  fx.git(["init", "-q", "--bare", join(fx.root, "bare.git")]);
  expect(decide(fx, STOPS[0]![1], { cwd: join(fx.root, "bare.git") })).toBeNull();
});

test("unrelated commands do not prompt", () => {
  const fx = project();
  for (const command of ["git status", "git worktree list", "git merge-base a b", "gh pr view 3"])
    expect(decide(fx, bash(command))).toBeNull();
  expect(decide(fx, { tool_name: "ExitWorktree", tool_input: { action: "keep" } })).toBeNull();
});

test("git -C is judged by the project it names", () => {
  const fx = project();
  const command = `git -C ${fx.repo} worktree remove .worktrees/feat-a`;
  expect(decide(fx, bash(command), { cwd: fx.root }).permissionDecision).toBe("ask");
});

test("a session whose own folder was deleted is still covered", () => {
  const fx = project();
  const input = { ...bash("gh pr merge 3"), cwd: join(fx.repo, ".worktrees", "gone") };
  expect(decide(fx, input).permissionDecision).toBe("ask");
});

describe("recognise", () => {
  const cwd = "/p/.worktrees/feat-a";
  const kinds = (command: string, from = cwd) =>
    recognise({ ...bash(command), cwd: from }).map((action) => action.kind);

  for (const command of [
    "a && gh pr merge 3",
    "a; gh pr merge 3",
    "a\ngh pr merge 3",
    "a \\\n && gh \\\n pr merge 3",
    "(cd x && gh pr merge 3)",
    "if true; then gh pr merge 3; fi",
    "gh -R o/r pr merge 3",
    "gh pr -R o/r merge 3",
    "gh pr --repo=o/r merge 3",
    "GH_REPO=o/r gh pr merge",
    "env GH_REPO=o/r /opt/bin/gh pr merge",
    'bash -c "gh pr merge 3"',
    "bash -lc 'cd x; gh pr merge 3'",
    'eval "gh pr merge 3"',
    'echo "$(gh pr merge 3)"',
    "echo `gh pr merge 3`",
    "bash <<EOF\ngh pr merge 3\nEOF",
    "cat <<EOF\n$(gh pr merge 3)\nEOF",
    "cat <<'EOF' && gh pr merge 3\nit's\nEOF",
    "cat <<'EOF'\nit's\nEOF\ngh pr merge 3",
    'bash <<< "gh pr merge 3"',
    "gh pr 'merge' 3 > /dev/null 2>&1",
    "2>/dev/null gh pr merge 3",
    "gh api repos/o/r/pulls/$N/merge -X PUT",
    'gh api "/repos/o/r/pulls/3/merge" --method PUT',
    "echo $((1 << 2))\ngh pr merge 3",
    'echo "$((1<<2))"\ngh pr merge 3',
    "((x = 1 << 2))\ngh pr merge 3",
    "((x = (1 << 2) + 1))\ngh pr merge 3",
    "((x <<= 2)) && gh pr merge 3",
    "echo $(( $(gh pr merge 3) << 2 ))",
    "((cat <<'EOF'\nit's\nEOF\n) && gh pr merge 3)",
  ])
    test(`merge: ${JSON.stringify(command)}`, () => expect(kinds(command)).toEqual(["merge"]));

  for (const command of [
    "git worktree remove ../feat-b",
    "git -C /p worktree remove x",
    "git -c a.b=c --git-dir /p/.git worktree remove --force x",
    "rm -r ../feat-b",
    "rm -rf ../feat-b/",
    "rm -fr /p/.worktrees/feat-b",
    "rm -r -f /p/.worktrees/feat-b",
    "rm --recursive --force '/p/.worktrees/feat-b'",
    "/bin/rm -R /p/.worktrees",
    "rm -rf /p/.worktrees/*",
    "rm -rf ../*",
    "rm -rf /p/.worktrees/feat-b/src",
    'rm -rf "$ROOT/.worktrees/feat-b"',
    "cd .. && rm -rf feat-b",
    "find . -exec rm -r /p/.worktrees/feat-b \\;",
  ])
    test(`worktree: ${JSON.stringify(command)}`, () =>
      expect(kinds(command)).toEqual(["worktree"]));

  for (const command of [
    'git commit -m "gh pr merge"',
    "git commit -m \"$(cat <<'EOF'\nStop gh pr merge\n\ngh pr merge 3 isn't run\nEOF\n)\"",
    "cat > notes <<'EOF'\ngh pr merge 3\n$(gh pr merge 3)\nEOF",
    "# gh pr merge 3",
    "echo $((1 << 2)); cat <<'EOF'\ngh pr merge 3\nEOF",
    "((cat <<'EOF'\ngh pr merge 3\nEOF\n) | wc -l)",
    "gh pr view merge",
    "gh pr list --search merge",
    "gh api repos/o/r/pulls/3/merge-status",
    "git merge main",
    "git merge-base a b",
    "git worktree list",
    "git worktree add ../x",
    "git log --grep 'worktree remove'",
    "rm -r build",
    "rm -rf ./node_modules",
    "rm ../feat-b/file",
    "rm -rf ../../other",
    "echo 'unterminated gh pr merge",
    "",
  ])
    test(`nothing: ${JSON.stringify(command)}`, () => expect(kinds(command)).toEqual([]));

  test("a relative path is judged from the session's folder", () => {
    expect(kinds("rm -rf feat-b", "/p/.worktrees")).toEqual(["worktree"]);
    expect(kinds("rm -rf feat-b", "/p")).toEqual([]);
  });
});

describe("the shell filter", () => {
  /** Replaces bun with one that records its start and fails. */
  function broken(): { fx: Fixture; started: () => boolean } {
    const fx = project();
    const log = join(fx.root, "bun-started");
    const bun = join(fx.root, "bin", "bun");
    writeFileSync(bun, `#!/bin/sh\ntouch "${log}"\nexit 1\n`);
    chmodSync(bun, 0o755);
    return { fx, started: () => existsSync(log) };
  }

  test("lets ordinary calls through without starting bun, even from a worktree", () => {
    const { fx, started } = broken();
    const worktree = fx.addWorktree(effort("feat/b"));
    const transcript_path = `${fx.root}/.claude/x--worktrees-feat-b/1.jsonl`;
    for (const cwd of [fx.repo, worktree])
      for (const command of ["git status", "bun test"])
        expect(fx.hook("PreToolUse", { transcript_path, ...bash(command) }, { cwd })).toEqual({
          code: 0,
          stdout: "",
          stderr: "",
        });
    expect(started()).toBe(false);
  });

  test("passes on a relative rm from inside a worktree", () => {
    const fx = project();
    const cwd = fx.addWorktree(effort("feat/b"));
    fx.addWorktree(effort("feat/c"));
    expect(decide(fx, bash("rm -rf ../feat-c"), { cwd }).permissionDecision).toBe("ask");
    expect(decide(fx, bash("rm -rf build"), { cwd })).toBeNull();
  });

  test("a crash blocks the call", () => {
    const { fx, started } = broken();
    for (const [, input] of STOPS) expect(fx.hook("PreToolUse", input).code).toBe(2);
    expect(started()).toBe(true);
  });

  test("a missing bun blocks the call, and says why", () => {
    const fx = project();
    fx.restrictPath([]);
    const result = fx.hook("PreToolUse", bash("gh pr merge 3"));
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("bun");
    expect(fx.hook("PreToolUse", bash("git status")).code).toBe(0);
  });

  test("broken source or unreadable input blocks the call", () => {
    const fx = project();
    const plugin = join(fx.root, "plugin");
    mkdirSync(plugin);
    for (const folder of ["hooks", "src"])
      cpSync(join(PLUGIN_ROOT, folder), join(plugin, folder), { recursive: true });
    const guard = ["sh", join(plugin, "hooks", "guard.sh")];
    expect(fx.exec(guard, { input: "merge, but not JSON" }).code).toBe(2);
    writeFileSync(join(plugin, "src", "guard.ts"), "syntax error(");
    const input = JSON.stringify({ cwd: fx.repo, ...bash("gh pr merge 3") });
    expect(fx.exec(guard, { input }).code).toBe(2);
  });
});
