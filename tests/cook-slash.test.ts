import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ASKING } from "../src/render.ts";
import { isSlashCommand } from "../src/syntax.ts";
import { choice, project, start } from "./helpers/cook.ts";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const RUNS_IT = "Your first prompt is this leg's work, or a command that does it.";

/** A project with a planned effort whose first leg has this prompt. */
async function planned(prompt: string) {
  const { fx, soyer } = await project();
  const item = effort("feat/a", [{ ...leg("plan"), prompt, model: "opus" }]);
  const plan = { efforts: [item], decisions: [{ decision: "Use tabs", why: "They fit" }] };
  const applied = fx.cli(["apply"], { pane: soyer, input: JSON.stringify(plan) });
  expect(applied).toMatchObject({ code: 0 });
  return { fx, soyer };
}

const launched = async (fx: Fixture, count = 1) => {
  const name = `feat-a/1-plan${count > 1 ? `.${count}` : ""}`;
  return (await fx.workers(count)).find(({ args }) => args[1] === name)!.args;
};

describe("a prompt that is a command", () => {
  test.each([
    "/goal x",
    "/a:b",
    "/dev start",
    "/tmp is full",
    "/goal\nwith 'more' \"text\" $(touch ran) `y`\n\n- and -p",
  ])("is passed alone: %p", async (prompt) => {
    const { fx, soyer } = await planned(prompt);
    expect(fx.cli(["start", "feat-a"], { pane: soyer }).code).toBe(0);
    const args = await launched(fx);
    expect(args.slice(0, 5)).toEqual([
      ...["--name", "feat-a/1-plan", "--model", "opus", "--append-system-prompt"],
    ]);
    expect(args.slice(6)).toEqual(["--", prompt]);
    const brief = args[5]!;
    for (const part of [
      ...["Effort: Goal of feat/a", "Leg 1 of 1: The plan leg", RUNS_IT, ASKING],
      ...["- Use tabs. Why: They fit", "exits 0:\n\ntest -f plan.done"],
    ])
      expect(brief).toContain(part);
    expect(brief).not.toContain(prompt);
  });

  test("from /soyer:cook too, and again when it is relaunched", async () => {
    const { fx, soyer } = await project();
    const typed = "--high /ideation:execute-spec docs/a b.md";
    expect(start(fx, soyer, typed, choice("fix/it", "check: false")).code).toBe(0);
    const [first] = await fx.workers(1);
    await fx.quit(first!.pane);
    expect(fx.cli(["launch", "fix-it"], { pane: soyer }).code).toBe(0);
    for (const { args } of await fx.workers(2)) {
      expect(args.slice(2, 5)).toEqual(["--effort", "high", "--append-system-prompt"]);
      expect(args.slice(6)).toEqual(["--", "/ideation:execute-spec docs/a b.md"]);
    }
  });

  test("is no longer used once the plan has another prompt", async () => {
    const { fx, soyer } = await planned("/goal x");
    fx.cli(["start", "feat-a"], { pane: soyer });
    await launched(fx);
    await fx.quit((await fx.workers(1))[0]!.pane);
    const item = effort("feat/a", [leg("plan")]);
    fx.cli(["apply"], { pane: soyer, input: JSON.stringify({ efforts: [item] }) });
    expect(fx.cli(["launch", "feat-a"], { pane: soyer }).code).toBe(0);
    const args = await launched(fx, 2);
    expect(args.slice(0, -1)).toEqual(["--name", "feat-a/1-plan.2", "--"]);
    expect(args.at(-1)).toContain("\n\nDo plan\n\n");
  });
});

test.each(["/etc/hosts is wrong", " /goal x", "do /goal x"])(
  "another prompt stays in the brief: %p",
  async (prompt) => {
    const { fx, soyer } = await planned(prompt);
    fx.cli(["start", "feat-a"], { pane: soyer });
    const args = await launched(fx);
    expect(args.slice(0, -1)).toEqual(["--name", "feat-a/1-plan", "--model", "opus", "--"]);
    expect(args.at(-1)).toContain(`\n\n${prompt}\n\n`);
    expect(args.at(-1)).not.toContain(RUNS_IT);
  },
);

test("a second slash in the first word means a path", () => {
  for (const command of [
    "/goal",
    "/goal x",
    "/a:b-c_d",
    "/goal\nmore",
    "/dev start",
    "/tmp is full",
  ])
    expect(isSlashCommand(command)).toBe(true);
  for (const other of ["/etc/hosts", "/", "/ x", "goal", " /goal", "/goal, then", ""])
    expect(isSlashCommand(other)).toBe(false);
});

test.each(["missing", "empty"])(
  "a prompt file that is %s is an error in the pane",
  async (kind) => {
    const fx = createFixture();
    const folder = join(fx.root, "briefs");
    mkdirSync(folder);
    const [brief, prompt] = [join(folder, "brief.md"), join(folder, "the.prompt.md")];
    writeFileSync(brief, "A brief");
    if (kind === "empty") writeFileSync(prompt, "");
    else rmSync(prompt, { force: true });
    const pane = fx.tmux(
      ...["new-window", "-d", "-P", "-F", "#{pane_id}"],
      ...["sh", join(PLUGIN_ROOT, "bin", "worker.sh"), "x/1-plan", brief, prompt],
    );
    const dead = () => fx.tmux("display-message", "-p", "-t", pane, "#{pane_dead}") === "1";
    await until("the pane is dead", dead);
    expect(fx.tmux("capture-pane", "-p", "-J", "-S", "-", "-t", pane)).toContain("the.prompt.md");
    await fx.workers(0);
  },
);
