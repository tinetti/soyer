import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents } from "../src/events.ts";
import { ASKING, COMMAND } from "../src/render.ts";
import {
  choice,
  efforts,
  launchedPane,
  project,
  start,
  state,
  orderId,
  type,
  typed,
} from "./helpers/cook.ts";
import {
  closeAll,
  effort,
  type Fixture,
  leg,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const AWKWARD = `it's "quoted" $(touch ran) \`x\` $1 \${HOME} #{pane_id} --opus\n\n  two: é;\n\\end`;

/** Each kind of session that the command can be typed in. */
const sessions: Record<string, (fx: Fixture, soyer: string) => Promise<string>> = {
  "Soyer's pane": async (_, soyer) => soyer,
  "a lead": async (fx, soyer) => {
    fx.cli(["start", "feat-a", "--lead"], { pane: soyer });
    return (await fx.workers(1))[0]!.pane;
  },
  "a launched cook": async (fx, soyer) => {
    fx.cli(["start", "feat-a"], { pane: soyer });
    return (await fx.workers(1))[0]!.pane;
  },
  "a session opened by hand": async (fx) => (await fx.openCook()).pane,
  "another tmux session": async (fx) => {
    fx.newSession("other");
    return (await fx.openCook({ session: "other" })).pane;
  },
};

describe("a cook is started", () => {
  test.each(Object.keys(sessions))("from %s", async (kind) => {
    const { fx, soyer } = await project(effort("feat/a"));
    const pane = await sessions[kind]!(fx, soyer);
    const before = fx.option(pane, "@soyer_effort") ? 1 : 0;

    // With the session's own environment, where a launched cook has Soyer's variables.
    const asked = await fx.inside(pane, ["order"], typed(`--sonnet --high ${AWKWARD}`));
    expect(asked).toMatchObject({ code: 0, stderr: "" });
    const reply = await fx.inside(
      pane,
      ["cook", orderId(asked.stdout)],
      choice("fix/login", "file: src/login.ts", "file: tests/", "check: test -f ok"),
    );
    expect(reply).toMatchObject({ code: 0, stderr: "" });

    const worker = (await fx.workers(before + 1)).find((cook) => cook.effort === "fix-login")!;
    expect(worker).toMatchObject({
      ...{ cwd: join(fx.repo, ".worktrees", "fix-login"), root: fx.repo, leg: "work", lead: "" },
    });
    expect(worker.args.slice(0, -1)).toEqual([
      ...["--name", "fix-login/1-work", "--model", "sonnet", "--effort", "high", "--"],
    ]);
    expect(worker.args.at(-1)).toContain(`\n\n${AWKWARD}\n\n`);
    expect(efforts(fx).at(-1)).toEqual({
      ...{ id: "fix-login", branch: "fix/login", goal: "Goal of fix/login" },
      files: ["src/login.ts", "tests/"],
      legs: [
        {
          ...{ id: "work", title: "Goal of fix/login", prompt: AWKWARD, check: "test -f ok" },
          ...{ model: "sonnet", reasoning: "high" },
        },
      ],
    });
    expect(reply.stdout).toContain(`Launched fix-login/1-work in pane ${worker.pane}\n`);
    for (const part of [
      "Branch: fix/login",
      `Worktree: ${worker.cwd}`,
      "Check, which you gave: test -f ok",
    ])
      expect(reply.stdout).toContain(part);
    const events = readEvents(fx.repo).map(({ event }) => event);
    expect(events).toEqual(
      pane === soyer
        ? []
        : [
            {
              ...{ kind: "started", effort: "fix-login", leg: "work", pane: worker.pane },
              detail: `in pane ${pane}`,
            },
          ],
    );
  });

  test("and then goes on like any other effort", async () => {
    const { fx, soyer } = await project();
    const run = (...args: string[]) => {
      const output = fx.cli(args, { pane: soyer });
      expect(output).toMatchObject({ code: 0, stderr: "" });
      return output.stdout;
    };
    const reply = start(fx, soyer, "--haiku fix it", choice("fix/it", "check: test -f ok"));
    const pane = launchedPane(reply.stdout);
    await fx.workers(1);
    expect(run("status")).toContain(`leg 1 of 1, work (Goal of fix/it)`);
    run("organize");

    await fx.quit(pane);
    run("launch", "fix-it");
    const again = (await fx.workers(2)).find(({ args }) => args[1] === "fix-it/1-work.2")!;
    expect(again.args.slice(2, 5)).toEqual(["--model", "haiku", "--"]);

    writeFileSync(join(fx.repo, ".git", "info", "exclude"), "ok\n", { flag: "a" });
    writeFileSync(join(again.cwd, "ok"), "");
    expect(run("status")).toContain("every leg is done");
    await fx.quit(again.pane);
    run("finish", "fix-it");
    expect(existsSync(again.cwd)).toBe(false);
  });

  test("without flags, claude gets no options", async () => {
    const { fx, soyer } = await project();
    start(fx, soyer, "fix it", choice("fix/it", "check: false"));
    const [worker] = await fx.workers(1);
    expect(worker!.args.slice(0, -1)).toEqual(["--name", "fix-it/1-work", "--"]);
    expect(Object.keys(efforts(fx)[0]!.legs[0]!)).toEqual(["id", "title", "prompt", "check"]);
  });

  test("on the branch that --name gives, whatever Claude says", async () => {
    const { fx, soyer } = await project();
    for (const [name, text] of [
      ["fix/mine", choice("fix/other")],
      ["fix/more", "goal: More\n"],
    ] as const)
      expect(start(fx, soyer, `--name ${name} fix it`, text)).toMatchObject({ code: 0 });
    expect(efforts(fx).map(({ branch }) => branch)).toEqual(["fix/mine", "fix/more"]);
  });
});

describe("--focus", () => {
  const shown = (fx: Fixture) =>
    fx.tmux("list-clients", "-F", "#{client_name} #{pane_id}").split("\n").filter(Boolean);

  test("moves the terminal that shows the pane, and no other", async () => {
    const { fx, soyer } = await project();
    const here = fx.attachClient();
    fx.newSession("other");
    const there = fx.attachClient({ session: "other" });
    fx.tmux("switch-client", "-c", here.name, "-t", soyer);
    const other = shown(fx).find((line) => line.startsWith(there.name))!;

    start(fx, soyer, "one", choice("fix/one"));
    expect(shown(fx)).toContain(`${here.name} ${soyer}`);
    const { stdout } = start(fx, soyer, "--focus two", choice("fix/two"));
    expect(shown(fx).sort()).toEqual([`${here.name} ${launchedPane(stdout)}`, other].sort());
    expect(stdout).not.toContain("focus");
  });

  test("without a terminal, the cook still runs and the reply says so", async () => {
    const { fx, soyer } = await project();
    const reply = start(fx, soyer, "--focus it", choice("fix/it"));
    expect(reply.code).toBe(0);
    expect(reply.stdout).toContain(`no terminal shows pane ${soyer}`);
    await fx.workers(1);
  });
});

describe("the command file", () => {
  const file = readFileSync(join(PLUGIN_ROOT, "commands", "cook.md"), "utf8");
  const block = /^```!\n([\s\S]*?)^```$/m.exec(file)![1]!;

  test("has the shapes that Claude Code runs without asking", () => {
    expect(file).toContain("allowed-tools: Bash(bun:*)");
    expect(block.split("\n")[0]).toMatch(/^bun .* order 2>&1 <<'SOYER_COOK_ARGS_END_\w+'$/);
  });

  test("passes the text on as it was typed, and so does what Claude is told to run", async () => {
    const { fx, soyer } = await project();
    const text = `${AWKWARD} "$ARGS" 'x'`;
    const script = block.replace("$ARGUMENTS", () => text);
    const { code, stdout } = fx.exec(["sh", "-c", script], { pane: soyer });
    expect(code).toBe(0);
    expect(stdout).toContain(`\n${text}\n`);
    for (const part of [ASKING, "Do not do the work yourself", "timeout of 600000", COMMAND])
      expect(stdout).toContain(part);

    const call = /^bun .* cook [\s\S]*?^SOYER_COOK_CHOICE_END_\w+$/m.exec(stdout)![0];
    expect(call.split("\n")[0]).toMatch(/ 2>&1 <<'SOYER_COOK_CHOICE_END_\w+'$/);
    const filled = call
      .replace("<branch>", "fix/it")
      .replace("<goal>", () => `It's "done" $(x)`)
      .replace("<path>", "src/a b.ts")
      .replace("<command>", () => `test "$(echo a)" = 'b'`);
    expect(fx.exec(["sh", "-c", filled], { pane: soyer })).toMatchObject({ code: 0 });
    expect(efforts(fx)[0]).toMatchObject({
      ...{ goal: `It's "done" $(x)`, files: ["src/a b.ts"] },
      legs: [{ prompt: text, check: `test "$(echo a)" = 'b'` }],
    });
    expect(existsSync(join(fx.repo, "ran"))).toBe(false);
  });

  test("an error ends up in the block, which does not fail", async () => {
    const { fx, soyer } = await project();
    const cut = block.slice(0, block.indexOf("$ARGUMENTS")) + "text that is cut at ";
    for (const [script, message] of [
      [block.replace("$ARGUMENTS", ""), "there is no prompt"],
      [cut, "Put the text in a file"],
    ] as const) {
      const { code, stdout } = fx.exec(["sh", "-c", script], { pane: soyer });
      expect(code).toBe(0);
      expect(stdout).toStartWith("No cook was started: ");
      expect(stdout).toContain(message);
    }
  });
});

test("the instructions ask for a branch only without --name", async () => {
  const { fx, soyer } = await project();
  const told = (text: string) => fx.cli(["order"], { pane: soyer, input: typed(text) }).stdout;
  expect(told("fix it")).toContain("branch: <branch>");
  const named = told("--name fix/it fix it");
  expect(named).not.toContain("branch: <branch>");
  expect(named).toContain("The user named the branch: fix/it");
  expect(named).not.toContain("Soyer starts the cook with");
  const flags = told("--haiku --low fix it");
  expect(flags).toContain("Soyer starts the cook with --haiku --low, as the user asked");
  for (const text of [told("fix it"), named])
    expect(text).toContain(
      "If it tells you to make the call again, do so. After any other failure",
    );
});

test.each([
  ["branch: fix/it", "no goal:"],
  ["goal: x", "no branch:"],
  ["goal: x\ngoal: y\nbranch: z", "goal: is there twice"],
  ["goal: x\nbranch: z\nmodel: opus", "does not begin with"],
  ["goal: x\nbranch: z\nand more", "does not begin with"],
  ["goal: x\nbranch: z\ncheck:", "check: needs a value"],
  ["goal: x\nbranch: fix/it\nfile: ../other", "must be a path inside the project"],
])("refuses the choice %p", async (text, message) => {
  const { fx, soyer } = await project();
  const before = state(fx);
  const id = type(fx, soyer, "fix it");
  const refused = fx.cli(["cook", id], { pane: soyer, input: text });
  expect(refused).toMatchObject({ code: 1, stdout: "" });
  expect(refused.stderr).toContain(message);
  expect(refused.stderr).toContain("Correct that and make the call again");
  expect(state(fx)).toEqual(before);
  // The order is still there for a better one.
  expect(fx.cli(["cook", id], { pane: soyer, input: choice("fix/it") }).code).toBe(0);
});

test("a plan may say which model and reasoning a leg gets, but not another one", async () => {
  const { fx, soyer } = await project();
  const apply = (more: object) => {
    const item = effort("feat/a", [{ ...leg("plan"), ...more }]);
    return fx.cli(["apply"], { pane: soyer, input: JSON.stringify({ efforts: [item] }) });
  };
  expect(apply({ model: "gpt" }).stderr).toContain("model must be one of opus, sonnet");
  expect(apply({ reasoning: "huge" }).stderr).toContain("reasoning must be one of low, medium");
  expect(apply({ model: "opus", reasoning: "max" }).code).toBe(0);
  expect(efforts(fx)[0]!.legs[0]).toMatchObject({ model: "opus", reasoning: "max" });
});

test("the reply shows a prompt that is not all of what was typed", async () => {
  const { fx, soyer } = await project();
  const { stdout } = start(fx, soyer, "claude crashes on resume", choice("fix/it"));
  expect(stdout).toContain("without the word claude");
  expect(stdout).toContain("\ncrashes on resume\n");
});
