import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeAll, createFixture, effort, leg, TEST_TIMEOUT, until } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** A worker on the third leg, which has just been launched. */
async function launched(check?: string) {
  const fx = createFixture();
  const legs = [leg("plan", "true"), leg("tests", "true"), leg("build", check)];
  fx.writeContract({ efforts: [effort("feat/a", legs)] });
  fx.addWorktree(effort("feat/a"));
  fx.cli(["orchestrator"]);
  expect(fx.cli(["launch", "feat-a"])).toMatchObject({ code: 0, stderr: "" });
  const { pane, cwd } = (await fx.workers(1))[0]!;
  const format = fx.tmux("show-options", "-w", "-v", "-t", pane, "pane-border-format");
  const rendered = () => fx.tmux("display-message", "-p", "-t", pane, format);
  const label = () =>
    rendered()
      .replaceAll(/#\[[^\]]*\]/g, "")
      .trim();
  const reaches = (text: string) => until(`the label is "${text}"`, () => label() === text);
  const begin = async () => {
    await fx.fire(pane, "SessionStart", { source: "startup" });
    await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  };
  const pass = () => writeFileSync(join(cwd, "build.done"), "");
  return { fx, pane, cwd, rendered, label, reaches, begin, pass };
}

const STARTING = "leg 3 build · starting";
const WORKING = "leg 3 build · working";
const ATTENTION = "! leg 3 build · needs attention";
const DONE = "✓ leg 3 build · done, safe to close";
const EXITED = "✗ leg 3 build · exited";

test("starting, then working, then done", async () => {
  const { fx, pane, label, reaches, begin, pass } = await launched();
  expect(label()).toBe(STARTING);
  await fx.fire(pane, "SessionStart", { source: "startup" });
  expect(label()).toBe(WORKING);
  await begin();
  pass();
  await fx.fire(pane, "Stop");
  await reaches(DONE);
});

test("a failing check needs attention, until the next prompt", async () => {
  const { fx, pane, label, reaches, begin } = await launched();
  await begin();
  await fx.fire(pane, "StopFailure", { error: "rate_limit" });
  await reaches(ATTENTION);
  await fx.fire(pane, "UserPromptSubmit", { prompt: "try again" });
  expect(label()).toBe(WORKING);
});

test("a permission prompt needs attention, until the tool has run", async () => {
  const { fx, pane, label, begin } = await launched();
  const prompts: [string, Record<string, unknown>][] = [
    ["PermissionRequest", { tool_name: "Bash" }],
    ["Notification", { notification_type: "permission_prompt", message: "?" }],
    ["Notification", { notification_type: "elicitation_dialog", message: "?" }],
    ["PreToolUse", { tool_name: "AskUserQuestion" }],
  ];
  await begin();
  for (const [event, input] of prompts)
    for (const after of ["PostToolUse", "PostToolUseFailure"]) {
      await fx.fire(pane, event, input);
      expect(label()).toBe(ATTENTION);
      await fx.fire(pane, after, { tool_name: "Bash" });
      expect(label()).toBe(WORKING);
    }
});

test("done is withdrawn at once by a new prompt, or by a tool in a turn that went on", async () => {
  const { fx, pane, label, reaches, begin, pass } = await launched();
  await begin();
  pass();
  for (const again of ["UserPromptSubmit", "PostToolUse"]) {
    await fx.fire(pane, "Stop");
    await reaches(DONE);
    await fx.fire(pane, again, { tool_name: "Bash" });
    expect(label()).toBe(WORKING);
  }
});

test("a dead pane is exited, unless its leg was done", async () => {
  const { fx, pane, label, reaches, begin, pass } = await launched();
  await begin();
  await fx.quit(pane);
  expect(label()).toBe(EXITED);
  fx.cli(["launch", "feat-a"]);
  await fx.workers(2);
  expect(label()).toBe(STARTING);
  await begin();
  pass();
  await fx.fire(pane, "Stop");
  await reaches(DONE);
  await fx.quit(pane);
  expect(label()).toBe(DONE);
});

for (const [name, again] of [
  ["a prompt", ["UserPromptSubmit", { prompt: "one more thing" }]],
  ["another tool call", ["PostToolUse", { tool_name: "Bash" }]],
] as const)
  test(`a check that passes after ${name} is not shown as done`, async () => {
    const { fx, pane, cwd, label, begin, pass } = await launched(
      "test -f build.done || exit 1; sleep 1; touch checked",
    );
    await begin();
    pass();
    await fx.fire(pane, "Stop");
    await fx.fire(pane, again[0], again[1]);
    await until("the check has run", () => existsSync(join(cwd, "checked")));
    await Bun.sleep(1000);
    expect(label()).toBe(WORKING);
  });

test("a check from before a relaunch does not mark the new worker", async () => {
  const { fx, pane, cwd, label, begin } = await launched(
    "test -f slow || exit 1; touch checking; sleep 3; touch checked",
  );
  await begin();
  writeFileSync(join(cwd, "slow"), "");
  await fx.fire(pane, "Stop");
  await until("the check runs", () => existsSync(join(cwd, "checking")));
  await fx.quit(pane);
  fx.exec(["rm", join(cwd, "slow")]);
  expect(fx.cli(["launch", "feat-a"]).stdout).toContain("feat-a/3-build.2");
  await until("the check has run", () => existsSync(join(cwd, "checked")));
  await Bun.sleep(1000);
  expect(label()).toBe(STARTING);
});

test("clear, resume and compact leave the state alone", async () => {
  const { fx, pane, label, reaches, begin, pass } = await launched();
  await begin();
  pass();
  await fx.fire(pane, "Stop");
  await reaches(DONE);
  for (const source of ["clear", "resume", "compact"]) {
    await fx.fire(pane, "SessionStart", { source });
    expect(label()).toBe(DONE);
  }
});

test("colour marks attention, done and exited, and never replaces the words", async () => {
  const { fx, pane, rendered } = await launched();
  expect(rendered()).not.toContain("#[fg=");
  for (const [state, colour] of [
    ["attention", "yellow"],
    ["done", "green"],
  ]) {
    fx.tag(pane, { state: state! });
    expect(rendered()).toContain(`#[fg=${colour}]`);
  }
  fx.tag(pane, { state: "working" });
  await fx.quit(pane);
  expect(rendered()).toContain("#[fg=red]");
});
