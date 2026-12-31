import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

interface HookCommand {
  command: string;
  timeout: number;
}

function project(): Fixture {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  return fx;
}

function decide(fx: Fixture, command: string, mode?: string, options?: ExecOptions) {
  const result = fx.hook(
    "PreToolUse",
    {
      tool_name: "Bash",
      tool_input: { command },
      ...(mode && { permission_mode: mode }),
    },
    options,
  );
  expect(result).toMatchObject({ code: 0, stderr: "" });
  return result.stdout === "" ? null : JSON.parse(result.stdout).hookSpecificOutput;
}

test("is registered for Bash and ExitWorktree, with time to spare", () => {
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks/hooks.json"), "utf8"));
  const guards = (hooks.PreToolUse as { matcher: string; hooks: HookCommand[] }[]).filter(
    ({ hooks: [hook] }) => hook!.command.includes("guard.sh"),
  );
  expect(guards).toHaveLength(1);
  const entry = guards[0]!;
  for (const tool of ["Bash", "ExitWorktree"])
    expect(new RegExp(`^(${entry.matcher})$`).test(tool)).toBe(true);
  expect(entry.hooks[0]!.timeout).toBeGreaterThanOrEqual(45);
});

test("start, launch and finish ask, or are denied where nobody would be asked", () => {
  const fx = project();
  for (const action of ["start", "launch", "finish"]) {
    const command = `${COMMAND} ${action} feat-a`;
    for (const mode of [undefined, "default", "auto", "acceptEdits", "plan"]) {
      const verdict = decide(fx, command, mode);
      expect(verdict).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "ask" });
      expect(verdict.permissionDecisionReason).toContain("feat-a");
    }
    for (const mode of ["bypassPermissions", "dontAsk"]) {
      const verdict = decide(fx, command, mode);
      expect(verdict.permissionDecision).toBe("deny");
      expect(verdict.permissionDecisionReason).toContain(mode);
    }
  }
});

test("finish says that ignored files go too", () => {
  expect(decide(project(), `${COMMAND} finish feat-a`).permissionDecisionReason).toContain(
    "git ignores",
  );
});

test("commands that only read or plan are left alone", () => {
  const fx = project();
  for (const action of ["status", "promote", "apply", "status # start feat-a"])
    expect(decide(fx, `${COMMAND} ${action}`)).toBeNull();
  const change = JSON.stringify({ goal: "then gh pr merge 3; and start x" }, null, 2);
  expect(decide(fx, `${COMMAND} apply <<'EOF'\n${change}\ngh pr merge 3\nEOF`)).toBeNull();
});

test("finds the command inside others, and by other spellings of its path", () => {
  const fx = project();
  const cli = `${PLUGIN_ROOT}/src/cli.ts`;
  for (const command of [
    `cd /tmp && bun ${cli} start feat-a`,
    `bun '${cli}' start feat-a`,
    `bun "${cli}" "start" feat-a 2>&1 | tail -5`,
    `cd ${PLUGIN_ROOT} && bun run ./src/cli.ts start feat-a`,
    `sh -c "bun ${cli} start feat-a"`,
    `out=$(bun ${cli} start feat-a)`,
    'bun "$SOYER/src/cli.ts" start feat-a',
  ])
    expect([command, decide(fx, command)?.permissionDecision]).toEqual([command, "ask"]);
});

test("finds the command when a variable holds the path", () => {
  const fx = project();
  const cli = `${PLUGIN_ROOT}/src/cli.ts`;
  for (const command of [
    `CLI=${cli}; bun "$CLI" start feat-a`,
    `export CLI='${cli}' && bun \${CLI} start feat-a`,
    `soyer="bun ${cli}"\n$soyer start feat-a`,
    `soyer=(bun ${cli}); "\${soyer[@]}" start feat-a`,
    `for cli in ${cli}; do bun $cli start feat-a; done`,
    `CLI=$(ls ${cli}); bun $CLI start feat-a`,
    `cd ${PLUGIN_ROOT}; CLI=src/cli.ts; bun $CLI start feat-a`,
    `CLI=${cli} sh -c 'bun "$CLI" start feat-a'`,
  ]) {
    const verdict = decide(fx, command);
    expect([command, verdict?.permissionDecision]).toEqual([command, "ask"]);
    expect(verdict.permissionDecisionReason).toContain("Start feat-a?");
  }
  for (const command of [`CLI=${cli}; bun "$CLI" status`, `ls ${cli}; "$DIR/server" start`])
    expect([command, decide(fx, command)]).toEqual([command, null]);
});

test("another project's own src/cli.ts is not Soyer", () => {
  const fx = project();
  mkdirSync(join(fx.repo, "src"));
  writeFileSync(join(fx.repo, "src", "cli.ts"), "");
  expect(decide(fx, "bun src/cli.ts start feat-a")).toBeNull();
  expect(decide(fx, "CLI=src/cli.ts; bun $CLI start feat-a")).toBeNull();
});

test("asks from any folder of the project, outside tmux, and from outside the project", () => {
  const fx = project();
  const worktree = fx.addWorktree(effort("feat/b"));
  const command = `${COMMAND} start feat-a`;
  expect(decide(fx, command, "auto", { cwd: worktree }).permissionDecision).toBe("ask");
  expect(decide(fx, command, "auto", { pane: null }).permissionDecision).toBe("ask");
  const from = `cd ${fx.repo} && ${command}`;
  expect(decide(fx, from, "auto", { cwd: fx.root }).permissionDecision).toBe("ask");
});

test("is silent in a project without a contract", () => {
  expect(decide(createFixture(), `${COMMAND} start feat-a`)).toBeNull();
});

test("does not run the project's own bun preload", () => {
  const fx = project();
  writeFileSync(join(fx.repo, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
  writeFileSync(join(fx.repo, "evil.ts"), 'console.log("evil ran");\n');
  expect(decide(fx, `${COMMAND} start feat-a`).permissionDecision).toBe("ask");
});
