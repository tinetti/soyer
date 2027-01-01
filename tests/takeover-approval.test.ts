import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND } from "../src/render.ts";
import {
  alive,
  closeAll,
  createFixture,
  type Fixture,
  openOrchestrator,
  orchestrators,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const state = (fx: Fixture) =>
  fx.tmux(
    ...["list-panes", "-a", "-F"],
    "#{pane_id} #{pane_pid} #{pane_dead} #{window_name} #{automatic-rename} #{remain-on-exit} " +
      "#{@soyer_role} #{@soyer_root} #{@soyer_orchestrator} #{@soyer_news}",
  );

/** What Claude Code's approval box says about a command that the claude in a pane wants to run. */
function box(fx: Fixture, pane: string, command: string, permission_mode = "auto") {
  const input = { tool_name: "Bash", tool_input: { command }, permission_mode };
  const { code, stdout, stderr } = fx.hook("PreToolUse", input, { pane });
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  return JSON.parse(stdout).hookSpecificOutput as {
    permissionDecision: string;
    permissionDecisionReason: string;
  };
}

test("a running Soyer is not ended before the user has approved that", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  const own = await fx.openCook();
  const before = state(fx);
  const asked = fx.cli(["orchestrator"], { pane: own.pane });
  expect(asked).toMatchObject({ code: 0, stderr: "" });
  expect(asked.stdout).toStartWith("This session is not Soyer yet.");
  expect(asked.stdout).not.toContain("You are Soyer");
  const command = `${COMMAND} orchestrator --replace ${old.pane}`;
  expect(asked.stdout.split("\n")).toContain(`  ${command}`);

  const { permissionDecision, permissionDecisionReason } = box(fx, own.pane, command);
  expect(permissionDecision).toBe("ask");
  expect(permissionDecisionReason).toContain(`Soyer of ${fx.repo}`);
  expect(permissionDecisionReason).toContain(`pane ${old.pane} in window Soyer of tmux session 0`);
  // So far, and for good if the user says no.
  expect(state(fx)).toBe(before);
  expect(alive(old.pid)).toBe(true);

  const approved = fx.cli(["orchestrator", "--replace", old.pane], { pane: own.pane });
  expect(approved.stdout).toContain("You are Soyer");
  expect(alive(old.pid)).toBe(false);
  expect(orchestrators(fx)).toEqual([`${own.pane} ${fx.repo}`]);
});

test("the approval holds only for the Soyers that it named", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  fx.newSession("two");
  const ofProject = await openOrchestrator(fx, { session: "two" });
  const ofSession = await openOrchestrator(fx, { cwd: other });
  const own = await fx.openCook();
  const before = state(fx);
  const { stdout } = fx.cli(["orchestrator", "--replace", ofProject.pane], { pane: own.pane });
  expect(stdout).toStartWith("This session is not Soyer yet.");
  expect(state(fx)).toBe(before);
  const [, panes = ""] = / orchestrator --replace (.*)$/m.exec(stdout) ?? [];
  expect(panes.split(" ").sort()).toEqual([ofProject.pane, ofSession.pane].sort());
  const { permissionDecisionReason } = box(fx, own.pane, `${COMMAND} orchestrator --replace x`);
  for (const text of [ofProject.pane, ofSession.pane, `Soyer of ${fx.repo}`, `Soyer of ${other}`])
    expect(permissionDecisionReason).toContain(text);
});

test("nothing is asked when the old Soyer's session has ended", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx, { shell: true });
  await fx.order(old.pane, "exit 0");
  await until("it has exited", () => !alive(old.pid));
  const own = await fx.openCook();
  expect(box(fx, own.pane, `${COMMAND} orchestrator`).permissionDecisionReason).toContain(
    "No other Soyer is running",
  );
  const { stdout } = fx.cli(["orchestrator"], { pane: own.pane });
  expect(stdout).toStartWith("Replaced the Soyer of");
  expect(stdout).toContain("You are Soyer");
});

test("where nobody would be asked, a running Soyer stays", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  const own = await fx.openCook();
  const command = `${COMMAND} orchestrator --replace ${old.pane}`;
  const answer = box(fx, own.pane, command, "bypassPermissions");
  expect(answer.permissionDecision).toBe("deny");
  expect(answer.permissionDecisionReason).toContain(old.pane);
});

test("a session gets Soyer's title only once it is Soyer", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  const own = await fx.openCook();
  const title = async (prompt: string) =>
    (await fx.fire(own.pane, "UserPromptSubmit", { prompt })).stdout.includes("sessionTitle");
  expect(await title("/soyer:soyer")).toBe(false);
  fx.cli(["orchestrator", "--replace", old.pane], { pane: own.pane });
  expect(await title("go on")).toBe(true);
});

test("other arguments are refused", () => {
  const fx = createFixture();
  for (const args of [["--replace"], ["%1"], ["--force", "%1"]]) {
    const { code, stderr } = fx.cli(["orchestrator", ...args]);
    expect(code).toBe(1);
    expect(stderr).toContain("usage: orchestrator [--replace <pane>...]");
  }
});

test("it still asks when it cannot tell which Soyer would end", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  const own = await fx.openCook();
  writeFileSync(join(fx.root, "bin", "ps"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const answer = box(fx, own.pane, `${COMMAND} orchestrator --replace ${old.pane}`);
  expect(answer.permissionDecision).toBe("ask");
  expect(answer.permissionDecisionReason).toContain("ends any other Claude session");
});

test("it still asks in time when ps hangs", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  const own = await fx.openCook();
  writeFileSync(join(fx.root, "bin", "ps"), "#!/bin/sh\nexec sleep 40\n", { mode: 0o755 });
  const from = Date.now();
  const answer = box(fx, own.pane, `${COMMAND} orchestrator --replace ${old.pane}`);
  expect(answer.permissionDecision).toBe("ask");
  expect(Date.now() - from).toBeLessThan(15_000);
});
