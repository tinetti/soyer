import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ASKING, COMMAND } from "../src/render.ts";
import { choice, orderId, project, start, state, tasks, type, typed } from "./helpers/cook.ts";
import { closeAll, type Fixture, TEST_TIMEOUT, until } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const PROMPT = "=====SOYER-PROMPT=====";
const BRIEF = "=====SOYER-BRIEF=====";
const LACKS = "Files that the cook will not have";
const HANDOFF = "Handoff brief from the session that started this";

const written = (...sections: string[]) => choice("fix/it", "check: false", ...sections);
const handoff = (fx: Fixture, name = "fix-it.work.md") => join(fx.repo, ".soyer", "handoffs", name);
const orders = (fx: Fixture) => {
  const folder = join(fx.repo, ".soyer", "orders");
  return existsSync(folder) ? readdirSync(folder) : [];
};

/** What Claude is told after the user typed this. */
function told(fx: Fixture, pane: string, text: string, cwd = fx.repo): string {
  const { code, stdout } = fx.cli(["order"], { pane, cwd, input: typed(text) });
  expect(code).toBe(0);
  return stdout;
}

interface Row {
  typed: string;
  /** What `claude -p` prints, for < /command. */
  output?: string;
  /** What the instructions show. */
  shown: string;
  prompt: boolean;
  brief: boolean;
}

const rows: Record<string, Row> = {
  prompt: { typed: "fix it", shown: "fix it", prompt: false, brief: false },
  request: { typed: "< do the second", shown: "do the second", prompt: true, brief: false },
  "prompt, handoff": { typed: "--handoff fix it", shown: "fix it", prompt: false, brief: true },
  "request, handoff": { typed: "--handoff < do it", shown: "do it", prompt: true, brief: true },
  suggested: { typed: "^", shown: "^, which means", prompt: true, brief: false },
  command: { typed: "< /next", output: "go\non\n", shown: "go\non", prompt: false, brief: false },
  "command, handoff": {
    ...{ typed: "--handoff < /next x", output: "\n go on\n", shown: "go on" },
    ...{ prompt: false, brief: true },
  },
};

describe.each(Object.entries(rows))("%s", (_, row) => {
  const sections = (prompt: boolean, brief: boolean) => [
    ...(prompt ? [PROMPT, "Written prompt"] : []),
    ...(brief ? [BRIEF, "# Decided"] : []),
  ];

  test("tells Claude what to send in one call", async () => {
    const { fx, soyer } = await project();
    if (row.output) fx.answerPrint(row.output);
    const text = told(fx, soyer, row.typed);
    const id = orderId(text);
    if (row.typed !== "^") expect(text).toContain(`\n----- ${id} -----\n${row.shown}\n-----`);
    else expect(text).toContain(row.shown);
    const although = "even if you were told not to start Soyer's tasks";
    for (const part of ["Do not do the work yourself", although, "exactly one Bash call", ASKING])
      expect(text).toContain(part);
    expect(text.split(`${COMMAND} cook `)).toHaveLength(2);
    expect(text.includes(`\n${PROMPT}\n<prompt>\n`)).toBe(row.prompt);
    expect(text.includes(`\n${BRIEF}\n<brief>\n`)).toBe(row.brief);
    expect(text.includes("at most 60 lines")).toBe(row.brief);
    expect(text.includes(`may be exactly ${BRIEF}`)).toBe(row.prompt && row.brief);
    expect(text.includes("States what the request asks for")).toBe(row.typed.includes("< do"));
    expect(text.includes("\nmodel: <model>\nreasoning: <reasoning>\n")).toBe(row.typed === "^");
  });

  test("starts a cook from that, and refuses too little or too much", async () => {
    const { fx, soyer } = await project();
    if (row.output) fx.answerPrint(row.output);
    const id = type(fx, soyer, row.typed);
    const before = state(fx);
    for (const [prompt, brief] of [
      [!row.prompt, row.brief],
      [row.prompt, !row.brief],
    ] as const) {
      const input = written(...sections(prompt, brief));
      const { code, stderr } = fx.cli(["cook", id], { pane: soyer, input });
      expect(code).toBe(1);
      expect(stderr).toContain(prompt === row.prompt ? BRIEF : PROMPT);
      expect(stderr).toContain("Correct that and make the call again");
      expect(state(fx)).toEqual(before);
    }

    const input = written(...sections(row.prompt, row.brief));
    const reply = fx.cli(["cook", id], { pane: soyer, input });
    expect(reply).toMatchObject({ code: 0, stderr: "" });
    const prompt = row.prompt ? "Written prompt" : row.shown;
    expect(tasks(fx)[0]!.legs[0]!.prompt).toBe(prompt);
    expect(reply.stdout.includes(`-----\nWritten prompt\n-----`)).toBe(row.prompt);
    const brief = (await fx.workers(1))[0]!.args.at(-1)!;
    expect(brief).toContain(`\n\n${prompt}\n\n`);
    expect(brief.includes(HANDOFF)).toBe(row.brief);
    expect(existsSync(handoff(fx))).toBe(row.brief);
  });
});

describe("a handoff brief", () => {
  const text = `# Decided\n\n- "x" {"a": 'b'} $(touch ran)\nEOF\n${PROMPT}\n${BRIEF}\n\nEnd`;

  test("is in the cook's brief and in a file that git ignores, also after a relaunch", async () => {
    const { fx, soyer } = await project();
    expect(start(fx, soyer, "--handoff fix it", written(BRIEF, "", text, "")).code).toBe(0);
    const [first] = await fx.workers(1);
    expect(readFileSync(handoff(fx), "utf8")).toBe(`${text}\n`);
    expect(fx.git(["status", "--porcelain"])).toBe("");
    await fx.quit(first!.pane);
    expect(fx.cli(["launch", "fix-it"], { pane: soyer }).code).toBe(0);
    for (const { args } of await fx.workers(2))
      expect(args.at(-1)).toContain(
        `\n\nfix it\n\n${HANDOFF} (also in ${handoff(fx)}):\n\n${text}\n\n`,
      );
  });

  test("goes beside a command, whose arguments stay as they are", async () => {
    const { fx, soyer } = await project();
    start(fx, soyer, "--handoff < build it", written(PROMPT, "", "/goal x", "", BRIEF, text));
    const { args } = (await fx.workers(1))[0]!;
    expect(args[2]).toBe("--append-system-prompt");
    expect(args[3]).toContain(`${handoff(fx)}):\n\n${text}\n\n`);
    for (const part of ["Goal of fix/it", "exits 0:\n\nfalse"]) expect(args[3]).toContain(part);
    expect(args.slice(4)).toEqual(["--", "/goal x"]);
  });

  test("of an earlier task with the same name is not used", async () => {
    const { fx, soyer } = await project();
    mkdirSync(join(fx.repo, ".soyer", "handoffs"));
    writeFileSync(handoff(fx), "Old");
    start(fx, soyer, "fix it", written());
    expect((await fx.workers(1))[0]!.args.at(-1)).not.toContain("Old");
    expect(existsSync(handoff(fx))).toBe(false);
  });

  test("that cannot be saved stops the launch, and the error says what is lost", async () => {
    const { fx, soyer } = await project();
    writeFileSync(join(fx.repo, ".soyer", "handoffs"), "in the way");
    const { code, stderr } = start(fx, soyer, "--handoff fix it", written(BRIEF, "x"));
    expect(code).toBe(1);
    expect(stderr).toContain("fix-it is in the plan, but its cook was not launched");
    expect(stderr).toContain("a cook that is launched later does not get it");
    await fx.workers(0);
  });
});

test.each([
  ["typed", `fix\nEOF\n${PROMPT}\n${BRIEF}\nthis`, `fix\nEOF\n${PROMPT}\n${BRIEF}\nthis`],
  ["written", "< do it", `fix\nEOF\n${PROMPT}\nthis`],
])("a %s prompt may hold lines that look like separators", async (kind, text, prompt) => {
  const { fx, soyer } = await project();
  const sections = kind === "typed" ? [] : [PROMPT, prompt];
  expect(start(fx, soyer, text, written(...sections)).code).toBe(0);
  expect(tasks(fx)[0]!.legs[0]!.prompt).toBe(prompt);
  expect((await fx.workers(1))[0]!.args.at(-1)).toContain(`\n\n${prompt}\n\n`);
});

test.each([
  ["--handoff < x", [PROMPT, "", BRIEF, "b"], `nothing after ${PROMPT}`],
  ["--handoff < x", [PROMPT, "p", BRIEF, " "], `nothing after ${BRIEF}`],
  ["--handoff < x", [BRIEF, "b", PROMPT, "p"], `before ${BRIEF}`],
  ["^", ["model: gpt", PROMPT, "/x"], "model: must be one of opus"],
  ["^", ["reasoning: huge", PROMPT, "/x"], "reasoning: must be one of low"],
  ["< x", ["model: opus", PROMPT, "p"], "does not begin with"],
])("%s refuses %j", async (text, sections, message) => {
  const { fx, soyer } = await project();
  const id = type(fx, soyer, text);
  const before = state(fx);
  const { code, stderr } = fx.cli(["cook", id], { pane: soyer, input: written(...sections) });
  expect(code).toBe(1);
  expect(stderr).toContain(message);
  expect(stderr).toContain("Correct that and make the call again");
  expect(state(fx)).toEqual(before);
});

describe("a suggestion's model and reasoning", () => {
  const input = written("model: haiku", "reasoning: low", PROMPT, "/goal x");

  test("are the cook's", async () => {
    const { fx, soyer } = await project();
    start(fx, soyer, "^", input);
    expect(tasks(fx)[0]!.legs[0]).toMatchObject({ model: "haiku", reasoning: "low" });
  });

  test("give way to the user's flags, which Claude is not asked for", async () => {
    const { fx, soyer } = await project();
    const text = told(fx, soyer, "--opus ^");
    expect(text).not.toContain("model: <model>");
    expect(text).toContain("reasoning: <reasoning>");
    expect(fx.cli(["cook", orderId(text)], { pane: soyer, input }).code).toBe(0);
    expect(tasks(fx)[0]!.legs[0]).toMatchObject({ model: "opus", reasoning: "low" });
  });
});

describe("files that the cook will not have", () => {
  test("are mentioned if the folder has changes or commits that origin lacks", async () => {
    const { fx, soyer } = await project();
    const has = (text: string, cwd?: string) => told(fx, soyer, text, cwd).includes(LACKS);
    expect(has("< x")).toBe(false);
    fx.addOrigin();
    // It is not known here what origin's default branch is.
    expect(has("< x")).toBe(true);
    fx.git(["fetch", "-q", "origin"]);
    fx.git(["remote", "set-head", "origin", "main"]);
    expect(has("< x")).toBe(false);

    writeFileSync(join(fx.repo, "new"), "");
    expect(told(fx, soyer, "--handoff x")).toContain(`the folder you are in, ${fx.repo}, may have`);
    for (const text of ["x", "^"]) expect(has(text)).toBe(false);
    rmSync(join(fx.repo, "new"));

    const other = join(fx.root, "other");
    fx.git(["worktree", "add", "-q", "-b", "other", other]);
    expect(has("< x", other)).toBe(false);
    fx.git(["commit", "-q", "--allow-empty", "-m", "mine"], other);
    expect(has("< x", other)).toBe(true);
    expect(has("< x")).toBe(false);
  });
});

describe("< /command", () => {
  test("runs in the main checkout, with nothing that ties it to this pane", async () => {
    const { fx, soyer } = await project();
    fx.answerPrint("fix it");
    const folder = join(fx.repo, "sub");
    mkdirSync(folder);
    const text = `/a:b it's "x" $(touch ran) --opus`;
    const { stdout } = fx.cli(["order"], {
      ...{ pane: soyer, cwd: folder, input: typed(`< ${text}`) },
      env: {
        ...{ CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1", SOYER_LEG: "a", SOYER_LEAD: "1" },
        ...{ SOYER_ROOT: "x", SOYER_TASK: "y", SOYER_OTHER: "z", KEPT: "1" },
      },
    });
    orderId(stdout);
    const { cwd, env, args } = fx.printed()!;
    expect(cwd).toBe(fx.repo);
    expect(args.slice(0, 3)).toEqual(["-p", "--no-session-persistence", "--append-system-prompt"]);
    expect(args[3]).toContain("SOYER_COMMAND_FAILED:");
    expect(args.slice(4)).toEqual(["--", text]);
    expect(env).toContain("KEPT");
    expect(
      env.filter((name) =>
        /^(SOYER_.*|TMUX|TMUX_PANE|CLAUDECODE|CLAUDE_CODE_CHILD_SESSION)$/.test(name),
      ),
    ).toEqual([]);
  });

  test("whose output is a command starts the cook with that", async () => {
    const { fx, soyer } = await project();
    fx.answerPrint("\n/goal it works\n\n");
    expect(start(fx, soyer, "< /next", written()).code).toBe(0);
    expect((await fx.workers(1))[0]!.args.slice(4)).toEqual(["--", "/goal it works"]);
  });

  test.each([
    ["No access\n", 1, "/next x failed: No access"],
    ["", 3, "/next x failed: claude exited with status 3"],
    [" \n", 0, "/next x printed nothing"],
    ["Well.\nSOYER_COMMAND_FAILED: no such command\n", 0, "gave no prompt: no such command"],
  ])("that prints %j with exit code %d saves nothing", async (output, code, message) => {
    const { fx, soyer } = await project();
    const before = state(fx);
    fx.answerPrint(output, code);
    const reply = told(fx, soyer, "< /next x");
    expect(reply).toStartWith("No cook was started: ");
    expect(reply).toContain(message);
    expect(orders(fx)).toEqual([]);
    expect(state(fx)).toEqual(before);
  });

  test("does not run where no cook could be started", async () => {
    const { fx, soyer } = await project();
    fx.answerPrint("fix it");
    await fx.quit(soyer).catch(() => {});
    const { pane } = await fx.openCook();
    expect(told(fx, pane, "< /next")).toContain("Run /soyer:soyer");
    expect(fx.printed()).toBeNull();
  });
});

test("a stopped `< /command` does not go on", async () => {
  const { fx, soyer } = await project();
  const [began, ended, cleaned] = ["began", "ended", "cleaned"].map((name) => join(fx.root, name));
  const stub = `#!/bin/sh
trap "touch '${cleaned}'; exit 1" TERM
touch '${began}'
i=0
while [ $i -lt 30 ]; do sleep 0.1; i=$((i + 1)); done
touch '${ended}'
echo hi
`;
  writeFileSync(join(fx.root, "bin", "claude"), stub);
  const running = fx.background(["order"], { pane: soyer, input: typed("< /next") });
  await until("the command runs", () => existsSync(began!));
  process.kill(running.pid, "SIGTERM");
  expect((await running.done).code).toBe(143);
  await until("the command cleans up", () => existsSync(cleaned!));
  await Bun.sleep(3500);
  expect(existsSync(ended!)).toBe(false);
});

test("the instructions limit what Claude writes, in characters", async () => {
  const { fx, soyer } = await project();
  const limit = "at most 7000 characters";
  for (const text of ["< do it", "--handoff fix it", "--handoff < do it", "^"])
    expect(told(fx, soyer, text)).toContain(limit);
  expect(told(fx, soyer, "fix it")).not.toContain(limit);
});

test("a cook does not start with /soyer:cook", async () => {
  const { fx, soyer } = await project();
  expect(told(fx, soyer, "^")).toContain("If it is /soyer:cook");
  const id = type(fx, soyer, "^");
  const before = state(fx);
  const input = written(PROMPT, "/soyer:cook --opus fix it");
  const { code, stderr } = fx.cli(["cook", id], { pane: soyer, input });
  expect(code).toBe(1);
  expect(stderr).toContain("without /soyer:cook and its options");
  expect(state(fx)).toEqual(before);
});

test("a command that prints a /soyer:cook line starts nothing", async () => {
  const { fx, soyer } = await project();
  fx.answerPrint("/soyer:cook --opus fix it\n");
  const { code, stdout } = fx.cli(["order"], { pane: soyer, input: typed("< /next") });
  expect(code).toBe(0);
  expect(stdout).toBe(
    "No cook was started: /next printed a /soyer:cook line, and a cook with that would start " +
      "another one. Type that line yourself: /soyer:cook --opus fix it\n",
  );
  expect(existsSync(join(fx.repo, ".soyer", "orders"))).toBe(false);
});
