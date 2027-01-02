import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  alive,
  becomeSoyer,
  closeAll,
  createFixture,
  type Fixture,
  openOrchestrator,
  PLUGIN_ROOT,
  task,
  TEST_TIMEOUT,
  told,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** What a session has been told by the time it answers: a compacted one goes on without a prompt. */
const starts = async (fx: Fixture, pane: string, source = "startup") => {
  const start = told(await fx.fire(pane, "SessionStart", { source }));
  return start ?? (source === "compact" ? null : prompted(fx, pane));
};
const prompted = async (fx: Fixture, pane: string, prompt = "hi") =>
  told(await fx.fire(pane, "UserPromptSubmit", { prompt, session_title: "Mine" }));
const usedTool = async (fx: Fixture, pane: string, input = {}) =>
  told(await fx.fire(pane, "PostToolUse", { tool_name: "Bash", ...input }));

test("the hook is registered for every start, every prompt and every tool call", () => {
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks/hooks.json"), "utf8")) as {
    hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
  };
  for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse"]) {
    const entries = hooks[event]!.filter((entry) =>
      entry.hooks.some(({ command }) => command.endsWith(`cook.sh" ${event}`)),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]!.matcher).toBeUndefined();
  }
});

test("a cook opened after the orchestrator hears its place at its first prompt, and once", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const cook = await fx.openCook();
  const text = (await starts(fx, cook.pane))!;
  expect(text).toContain(`the Claude session in pane ${soyer.pane} (window Soyer)`);
  expect(text).toContain("You are a cook: Soyer > opened by hand.");
  // Only "tasks" could mean any work at all.
  expect(text).toContain("Do not start, launch or finish Soyer's tasks");
  expect(text).toContain("no longer applies");
  expect(text).toEndWith('src/cli.ts "from=$PWD" status');
  expect(text.length).toBeLessThan(1000);
  expect(fx.option(cook.pane, "@soyer_cook")).toBe(String(cook.pid));
  expect(await prompted(fx, cook.pane)).toBeNull();
  expect(await usedTool(fx, cook.pane)).toBeNull();
  // Cleared and compacted sessions may have forgotten.
  for (const source of ["clear", "compact", "resume"])
    expect(await starts(fx, cook.pane, source)).toContain(soyer.pane);
});

test("cooks opened before it hear at the next prompt or tool call, once per change", async () => {
  const fx = createFixture();
  const [idle, busy] = [await fx.openCook(), await fx.openCook()];
  for (const { pane } of [idle, busy]) {
    expect(await starts(fx, pane)).toBeNull();
    expect(await prompted(fx, pane)).toBeNull();
  }
  const first = await openOrchestrator(fx);
  expect(await prompted(fx, idle.pane)).toContain(`in pane ${first.pane} `);
  expect(await usedTool(fx, busy.pane)).toContain(`in pane ${first.pane} `);
  for (const { pane } of [idle, busy]) expect(await usedTool(fx, pane)).toBeNull();

  const second = await openOrchestrator(fx);
  expect(await usedTool(fx, busy.pane)).toContain(`in pane ${second.pane} `);
  expect(await prompted(fx, busy.pane)).toBeNull();
  // The idle one missed a takeover, and hears only about the latest.
  const third = await openOrchestrator(fx);
  expect(await prompted(fx, idle.pane)).toContain(`in pane ${third.pane} `);
  expect(await prompted(fx, idle.pane)).toBeNull();
});

test("a role that came back to the same pane before the cook noticed is no news", async () => {
  const fx = createFixture();
  const first = await openOrchestrator(fx, { shell: true });
  const cook = await fx.openCook();
  await starts(fx, cook.pane);
  await openOrchestrator(fx);
  const again = await openOrchestrator(fx, { pane: first.pane });
  expect(again.pane).toBe(first.pane);
  expect(await prompted(fx, cook.pane)).toBeNull();
  const news = fx.tmux("show-options", "-s", "-v", "@soyer_news");
  expect(news).toBe("3");
  expect(fx.option(cook.pane, "@soyer_told")).toBe(news);
});

test("the orchestrator is registered but never told, also as it takes over", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const own = await fx.openCook();
  expect(await prompted(fx, own.pane, "/soyer:soyer")).toBeNull();
  expect(fx.option(own.pane, "@soyer_cook")).toBe(String(own.pid));
  expect(becomeSoyer(fx, { pane: own.pane }).code).toBe(0);
  expect(await usedTool(fx, own.pane)).toBeNull();
  expect(await prompted(fx, own.pane)).toBeNull();
  expect(await starts(fx, own.pane, "clear")).toStartWith("You are Soyer");
});

for (const source of ["startup", "resume", "clear"])
  test(`a session that takes over right after its ${source} is never told it is a cook`, async () => {
    const fx = createFixture();
    await openOrchestrator(fx);
    const own = await fx.openCook();
    if (source === "clear") await starts(fx, own.pane);
    // Claude Code puts what this hook says after the first prompt, so it would contradict the brief.
    expect(told(await fx.fire(own.pane, "SessionStart", { source }))).toBeNull();
    expect(await prompted(fx, own.pane, "/soyer:soyer")).toBeNull();
    expect(becomeSoyer(fx, { pane: own.pane }).stdout).toContain("You are Soyer");
    expect(await usedTool(fx, own.pane)).toBeNull();
    expect(await prompted(fx, own.pane)).toBeNull();
  });

/** Runs only the hook that notes a session's state, which may get ahead of the one that tells it. */
const stateHookFirst = async (fx: Fixture, pane: string, event: string, input: object) => {
  const done = join(fx.root, `state-hook-${pane.slice(1)}-${event}`);
  const stdin = JSON.stringify({
    hook_event_name: event,
    session_id: "test",
    cwd: fx.repo,
    ...input,
  });
  const hook = `sh '${join(PLUGIN_ROOT, "hooks/hand.sh")}' ${event}`;
  await fx.order(pane, `printf '%s' '${stdin}' | ${hook}; touch '${done}'`);
  await until("the state hook has run", () => existsSync(done));
};

for (const source of ["startup", "resume", "clear"])
  for (const prompt of ["hi", "/soyer:soyer"])
    test(`after ${source}, "${prompt}" is the first to tell, also if the state hook is first`, async () => {
      const fx = createFixture();
      const soyer = await openOrchestrator(fx);
      const own = await fx.openCook();
      if (source === "clear") await starts(fx, own.pane);
      await stateHookFirst(fx, own.pane, "SessionStart", { source });
      expect(told(await fx.fire(own.pane, "SessionStart", { source }))).toBeNull();
      await stateHookFirst(fx, own.pane, "UserPromptSubmit", { prompt });
      const text = await prompted(fx, own.pane, prompt);
      if (prompt === "hi") expect(text).toContain(`in pane ${soyer.pane} `);
      else expect(text).toBeNull();
      expect(fx.option(own.pane, "@soyer_cook")).toBe(String(own.pid));
      expect(fx.option(own.pane, "@soyer_state")).toBe("working");
    });

test("a resumed session hears that its Soyer is gone, also if the state hook is first", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx, { shell: true });
  const cook = await fx.openCook({ shell: true });
  expect(await starts(fx, cook.pane)).toContain(soyer.pane);
  for (const { pane, pid } of [soyer, cook]) {
    await fx.order(pane, "exit 0");
    await until("it has exited", () => !alive(pid));
  }
  const resumed = await fx.openCook({ pane: cook.pane });
  // Where a project has a contract, a resumed session follows it and is told in any case.
  const input = { source: "resume", cwd: fx.root };
  await stateHookFirst(fx, resumed.pane, "SessionStart", input);
  expect(told(await fx.fire(resumed.pane, "SessionStart", input))).toBeNull();
  expect(await prompted(fx, resumed.pane)).toContain("there is no Soyer");
  expect(fx.option(resumed.pane, "@soyer_cook")).toBe(String(resumed.pid));
});

test("a replaced orchestrator that is resumed hears that it is a cook now", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx, { shell: true });
  const own = await openOrchestrator(fx);
  const resumed = await fx.openCook({ pane: old.pane });
  const text = await starts(fx, resumed.pane, "resume");
  expect(text).toContain(`in pane ${own.pane} `);
  expect(text).toContain("made you Soyer");
});

test("one that is resumed in another tmux session hears it too, and follows its project", async () => {
  const fx = createFixture();
  fx.writeContract({});
  fx.newSession("two");
  const old = await openOrchestrator(fx, { shell: true });
  const second = await openOrchestrator(fx, { session: "two" });
  // In its old pane, or in any other.
  const resumed = [await fx.openCook({ pane: old.pane }), await fx.openCook()];
  for (const { pane } of resumed) {
    const text = await starts(fx, pane, "resume");
    expect(text).toContain(`in pane ${second.pane} `);
    expect(text).toContain("made you Soyer");
    expect(await prompted(fx, pane)).toBeNull();
  }
  const third = await openOrchestrator(fx, { session: "two" });
  for (const { pane } of resumed) {
    expect(await usedTool(fx, pane)).toContain(`in pane ${third.pane} `);
    expect(await usedTool(fx, pane)).toBeNull();
  }
  // With nobody left, it must still not think that it is Soyer.
  fx.tmux("kill-pane", "-t", third.pane);
  const late = await fx.openCook();
  expect(await starts(fx, late.pane, "resume")).toContain("there is no Soyer");
  expect(await prompted(fx, late.pane)).toBeNull();
});

test("a replaced orchestrator's session says so in its name, until it is Soyer again", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx, { shell: true });
  const title = async (pane: string, session_title: string) => {
    const input = { prompt: "hi", session_title };
    const { stdout } = await fx.fire(pane, "UserPromptSubmit", input);
    return /"sessionTitle":"([^"]*)"/.exec(stdout)?.[1];
  };
  expect(await title(old.pane, "Soyer (demo)")).toBeUndefined();
  await openOrchestrator(fx);
  const resumed = await fx.openCook({ pane: old.pane });
  expect(await title(resumed.pane, "Soyer (demo)")).toBe("Previous Soyer (demo)");
  expect(await title(resumed.pane, "Previous Soyer (demo)")).toBeUndefined();
  expect(await title(resumed.pane, "Mine")).toBeUndefined();
  // As after an approved takeover, which cannot name the session itself.
  expect(becomeSoyer(fx, { pane: resumed.pane }).code).toBe(0);
  expect(await title(resumed.pane, "Previous Soyer (demo)")).toBe("Soyer (demo)");
  expect(await title(resumed.pane, "Mine")).toBeUndefined();
});

test("a session resumed outside Soyer's projects hears nothing", async () => {
  const fx = createFixture();
  const cook = await fx.openCook();
  expect(await starts(fx, cook.pane, "resume")).toBeNull();
});

test("a cook opened by hand follows its tmux session, and hears when nobody is left", async () => {
  const fx = createFixture();
  fx.newSession("two");
  const soyer = await openOrchestrator(fx, { shell: true });
  const far = await fx.openCook({ session: "two" });
  expect(await starts(fx, far.pane)).toBeNull();
  const near = await fx.openCook({ shell: true });
  expect(await starts(fx, near.pane)).toContain(soyer.pane);

  await fx.order(soyer.pane, "exit 0");
  await until("the orchestrator has exited", () => !alive(soyer.pid));
  expect(await starts(fx, near.pane, "clear")).toContain("there is no Soyer");
  expect(await starts(fx, far.pane, "clear")).toBeNull();
  // A new conversation in that pane was never told of one.
  await fx.order(near.pane, "exit 0");
  await until("the cook has exited", () => !alive(near.pid));
  const other = await fx.openCook({ pane: near.pane });
  expect(await starts(fx, other.pane)).toBeNull();
});

test("a cook hears of an orchestrator that quit and was started again in its pane", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx, { shell: true });
  const [cleared, unaware] = [await fx.openCook(), await fx.openCook()];
  for (const { pane } of [cleared, unaware]) expect(await starts(fx, pane)).toContain(soyer.pane);

  await fx.order(soyer.pane, "exit 0");
  await until("the orchestrator has exited", () => !alive(soyer.pid));
  expect(await starts(fx, cleared.pane, "clear")).toContain("there is no Soyer");
  const again = await fx.openCook({ pane: soyer.pane });
  expect(await starts(fx, again.pane)).toStartWith("You are Soyer");

  expect(await prompted(fx, cleared.pane)).toContain(`in pane ${soyer.pane} `);
  expect(await prompted(fx, cleared.pane)).toBeNull();
  // This one never noticed that it was gone.
  expect(await usedTool(fx, unaware.pane)).toBeNull();
});

test("a launched cook follows its project, in any tmux session", async () => {
  const fx = createFixture();
  fx.writeContract({ tasks: [task("feat/a")] });
  const soyer = await openOrchestrator(fx);
  fx.cli(["start", "feat-a"], { pane: soyer.pane });
  const cook = (await fx.workers(1))[0]!.pane;
  const text = (await starts(fx, cook))!;
  expect(text).toContain(`in pane ${soyer.pane} `);
  expect(text).toContain("You are a cook: Soyer > feat-a > leg 1, plan.");
  // Only "tasks" could mean any work at all.
  expect(text).toContain("Do not start, launch or finish Soyer's tasks");
  expect(text.length).toBeLessThan(1000);
  expect(fx.option(cook, "@soyer_state")).toBe("working");

  // Another project takes this tmux session.
  const other = fx.addRepo("other");
  await openOrchestrator(fx, { cwd: other });
  expect(await usedTool(fx, cook)).toContain("your project has no Soyer now");
  expect(await usedTool(fx, cook)).toBeNull();
  // And its own project gets one elsewhere.
  fx.newSession("two");
  const elsewhere = await openOrchestrator(fx, { session: "two" });
  expect(await usedTool(fx, cook)).toContain(`in pane ${elsewhere.pane} `);
});

test("subagents and claudes inside a cook's are neither registered nor told", async () => {
  const fx = createFixture();
  const cook = await fx.openCook();
  await starts(fx, cook.pane);
  const soyer = await openOrchestrator(fx);
  const inner = await fx.nest(cook.pane, "inner");
  expect(await usedTool(fx, cook.pane, { agent_id: "a1" })).toBeNull();
  expect(await starts(fx, inner.pane)).toBeNull();
  expect(await usedTool(fx, inner.pane)).toBeNull();
  expect(fx.option(cook.pane, "@soyer_cook")).toBe(String(cook.pid));
  // The news is still there for the cook itself.
  expect(await usedTool(fx, cook.pane)).toContain(soyer.pane);
  // Nor is one inside the orchestrator's taken for the orchestrator.
  const nested = await fx.nest(soyer.pane, "deep");
  expect(await starts(fx, nested.pane)).toBeNull();
  expect(
    told(await fx.fire(soyer.pane, "SessionStart", { source: "clear", agent_id: "a2" })),
  ).toBeNull();
  expect(await starts(fx, soyer.pane, "clear")).toStartWith("You are Soyer");
});

test("of hooks that run at once, one tells the cook", async () => {
  const fx = createFixture();
  const cook = await fx.openCook();
  await starts(fx, cook.pane);
  await openOrchestrator(fx);
  const { stdout, stderr } = await fx.fire(cook.pane, "PostToolUse", { tool_name: "Bash" }, 4);
  expect(stderr).toBe("");
  expect(stdout.trim().split("\n")).toHaveLength(1);
});

test("a later claude in the same pane is registered at its next prompt, and told", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const first = await fx.openCook({ shell: true });
  await starts(fx, first.pane);
  await fx.order(first.pane, "exit 0");
  await until("the first one has exited", () => !alive(first.pid));
  // It started without the plugin, so nothing ran at its start.
  const second = await fx.openCook({ pane: first.pane });
  expect(await prompted(fx, second.pane)).toContain(soyer.pane);
  expect(fx.option(first.pane, "@soyer_cook")).toBe(String(second.pid));
});

test("a project path that tmux would misread is handled", async () => {
  const fx = createFixture("it's #{pane_id}, é};");
  const cook = await fx.openCook();
  await starts(fx, cook.pane);
  const soyer = await openOrchestrator(fx);
  expect(await prompted(fx, cook.pane)).toContain(`in pane ${soyer.pane} `);
  expect(await prompted(fx, cook.pane)).toBeNull();
});

test("the hook is silent outside tmux, outside claude, and without bun", () => {
  const fx = createFixture();
  const input = { tool_name: "Bash" };
  const silent = { code: 0, stdout: "", stderr: "" };
  expect(fx.hook("PostToolUse", input, { pane: null })).toEqual(silent);
  expect(fx.hook("PostToolUse", input)).toEqual(silent);
  expect(fx.option(fx.pane, "@soyer_cook")).toBe("");
  fx.restrictPath(["tmux"]);
  expect(fx.hook("PostToolUse", input)).toEqual(silent);
});

test("a cook with nothing to hear costs no bun", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const cook = await fx.openCook();
  await starts(fx, cook.pane);
  await prompted(fx, cook.pane);
  fx.restrictPath(["tmux"]);
  const bun = join(fx.root, "only", "bun");
  await Bun.write(bun, `#!/bin/sh\necho started >&2\n`);
  fx.exec(["/bin/chmod", "+x", bun]);
  const input = { tool_name: "Bash" };
  expect(fx.hook("PostToolUse", input, { pane: cook.pane }).stderr).toBe("");
  fx.tmux("set-option", "-s", "@soyer_news", "99");
  expect(fx.hook("PostToolUse", input, { pane: cook.pane }).stderr).toContain("started");
});
