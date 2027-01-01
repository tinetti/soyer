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

test("says when a lead is meant", () => {
  const fx = project();
  const cli = `${PLUGIN_ROOT}/src/cli.ts`;
  for (const [command, reason] of [
    [`${COMMAND} start feat-a --lead`, "Start feat-a with a lead cook?"],
    [`${COMMAND} launch feat-a --lead 2>&1 | tail -5`, "Launch a lead cook for feat-a?"],
    [`CMD="bun ${cli} launch"; $CMD feat-a --lead`, "Launch a lead cook for feat-a?"],
    [`${COMMAND} launch feat-a; echo --lead`, "Launch a cook on the current leg of feat-a?"],
  ] as const) {
    const verdict = decide(fx, command);
    expect([command, verdict?.permissionDecision]).toEqual([command, "ask"]);
    expect(verdict.permissionDecisionReason).toBe(reason);
  }
  // The CLI refuses this order, but it is asked about all the same.
  expect(decide(fx, `${COMMAND} start --lead feat-a`).permissionDecision).toBe("ask");
});

test("a takeover is asked about in every project, since it can end another one's orchestrator", () => {
  const cli = `${PLUGIN_ROOT}/src/cli.ts`;
  for (const fx of [project(), createFixture()])
    for (const command of [
      `${COMMAND} orchestrator`,
      `cd ${PLUGIN_ROOT} && bun run ./src/cli.ts orchestrator`,
      `CMD="bun ${cli} orchestrator"; $CMD`,
      `CLI=${cli}; bun "$CLI" orchestrator 2>&1`,
    ]) {
      const verdict = decide(fx, command);
      expect([command, verdict?.permissionDecision]).toEqual([command, "ask"]);
      expect(verdict.permissionDecisionReason).toContain("Make this session Soyer?");
      expect(decide(fx, command, "bypassPermissions").permissionDecision).toBe("deny");
    }
  // Only the takeover counts there.
  expect(
    decide(createFixture(), `${COMMAND} start x; ${COMMAND} orchestrator`).permissionDecisionReason,
  ).not.toContain("Start x");
});

test("finish says that ignored files go too", () => {
  expect(decide(project(), `${COMMAND} finish feat-a`).permissionDecisionReason).toContain(
    "git ignores",
  );
});

test("finish says what the effort was for and what its cooks reported last", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  fx.cli(["orchestrator"]);
  fx.cli(["start", "feat-a"]);
  const { pane } = (await fx.workers(1))[0]!;
  const reason = () => decide(fx, `${COMMAND} finish feat-a`).permissionDecisionReason as string;
  expect(reason()).toContain("Goal: Goal of feat/a");
  expect(reason()).toContain("no PR");
  expect(reason()).not.toContain("last said");

  const last_assistant_message = `The plan\nis ready. ${"x".repeat(400)}\n\n- A detail`;
  await fx.fire(pane, "Stop", { last_assistant_message });
  expect(reason()).toContain("Leg 1 (plan) last said: The plan is ready. x");
  expect(reason()).toContain("x…");
  expect(reason()).not.toContain("A detail");
  // Here it is the text of an API error.
  await fx.fire(pane, "StopFailure", { last_assistant_message: "API Error" });
  expect(reason()).toContain("The plan is ready");
});

test("finish still asks when there is nothing to tell", () => {
  const fx = project();
  expect(decide(fx, `${COMMAND} finish other`).permissionDecisionReason).toStartWith(
    "Finish other? This deletes",
  );
  writeFileSync(fx.contractPath, "{");
  expect(decide(fx, `${COMMAND} finish feat-a`).permissionDecision).toBe("ask");
});

test("commands that only read or plan are left alone", () => {
  const fx = project();
  for (const action of ["status", "organize", "apply", "status # start feat-a"])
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

test("finds the command when a variable holds the action too", () => {
  const fx = project();
  const cli = `${PLUGIN_ROOT}/src/cli.ts`;
  for (const command of [
    `CMD="bun ${cli} start"; $CMD feat-a`,
    `CMD="bun ${cli} start feat-a"\n$CMD`,
    `export CMD='bun "${cli}" start feat-a' && eval "$CMD"`,
    `CMD="bun ${cli} start"; sh -c "\${CMD} feat-a"`,
    `export CMD="bun ${cli} start"; bash <<'EOF'\n$CMD feat-a\nEOF`,
    `CMD="bun ${cli}"; CMD="$CMD start"; $CMD feat-a`,
    `CMD="bun ${cli}"; CMD+=" start"; $CMD feat-a`,
    `ACTION=start; EFFORT=feat-a; bun ${cli} $ACTION $EFFORT`,
    `CLI=${cli}; EFFORT=feat-a; bun "$CLI" start "$EFFORT"`,
  ]) {
    const verdict = decide(fx, command);
    expect([command, verdict?.permissionDecision]).toEqual([command, "ask"]);
    expect(verdict.permissionDecisionReason).toBe("Start feat-a?");
  }
  for (const command of [
    `CMD="bun ${cli} status"; $CMD`,
    `CMD="bun ${cli} start"; CMD="bun ${cli} status"; $CMD`,
    `A='$B ${cli}' B='$A x' eval '$A'; $B`,
  ])
    expect([command, decide(fx, command)]).toEqual([command, null]);
});

test("variables that keep doubling do not stall the guard", () => {
  const doubling = 'A="$A$A"; '.repeat(60);
  const command = `A=xxxxxxxx; ${doubling} bun ${PLUGIN_ROOT}/src/cli.ts start feat-a $A`;
  expect(decide(project(), command).permissionDecision).toBe("ask");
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
