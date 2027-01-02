import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND } from "../src/render.ts";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const option = (fx: Fixture, pane: string, name: string) =>
  fx.tmux("show-options", "-p", "-q", "-v", "-t", pane, name);
const windowName = (fx: Fixture, pane: string) =>
  fx.tmux("display-message", "-p", "-t", pane, "#{window_name}");

function expectRefusal(fx: Fixture, result: { code: number; stderr: string }, message: string) {
  expect(result.code).toBe(1);
  expect(result.stderr).toContain(message);
  expect(existsSync(join(fx.repo, ".soyer"))).toBe(false);
}

test("writes a valid, ignored contract and claims the pane and its window", () => {
  const fx = createFixture();
  const result = fx.cli(["orchestrator"]);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  expect(JSON.parse(readFileSync(fx.contractPath, "utf8"))).toEqual({
    version: 1,
    project: "demo",
    goal: "",
    efforts: [],
    decisions: [],
  });
  expect(fx.git(["status", "--porcelain"])).toBe("");
  expect(option(fx, fx.pane, "@soyer_role")).toBe("orchestrator");
  expect(option(fx, fx.pane, "@soyer_root")).toBe(fx.repo);
  expect(windowName(fx, fx.pane)).toBe("Soyer");
  expect(fx.tmux("show-options", "-w", "-v", "-t", fx.pane, "automatic-rename")).toBe("off");
  expect(result.stdout).toContain("You are Soyer");
  expect(result.stdout).toContain(`${PLUGIN_ROOT}/src/cli.ts`);
  expect(result.stdout).not.toContain("/rename");
});

test("claims its own pane, not the active one", () => {
  const fx = createFixture();
  const own = fx.newWindow("mine");
  fx.tmux("set-option", "-g", "automatic-rename", "on");
  expect(fx.cli(["orchestrator"], { pane: own }).code).toBe(0);
  expect(windowName(fx, own)).toBe("Soyer");
  expect(windowName(fx, fx.pane)).not.toBe("Soyer");
  expect(option(fx, fx.pane, "@soyer_role")).toBe("");
});

test("refuses outside tmux and writes nothing", () => {
  const fx = createFixture();
  expectRefusal(fx, fx.cli(["orchestrator"], { pane: null }), "tmux");
});

test("refuses when its pane no longer exists", () => {
  const fx = createFixture();
  expectRefusal(fx, fx.cli(["orchestrator"], { pane: "%999" }), "%999");
});

test("refuses outside a git repo", () => {
  const fx = createFixture();
  expectRefusal(fx, fx.cli(["orchestrator"], { cwd: fx.root }), "git repo");
  expect(existsSync(join(fx.root, ".soyer"))).toBe(false);
});

test("refuses without claude or tmux, naming what is missing", () => {
  const first = createFixture();
  first.restrictPath(["bun", "tmux", "gh"]);
  expectRefusal(first, first.cli(["orchestrator"]), "claude");
  closeAll();
  const second = createFixture();
  second.restrictPath(["bun", "claude", "gh"]);
  expectRefusal(second, second.cli(["orchestrator"]), "tmux");
});

test("a missing or logged-out gh is only a warning", () => {
  const out = createFixture();
  out.failGh("You are not logged in");
  const loggedOut = out.cli(["orchestrator"]);
  expect(loggedOut.code).toBe(0);
  expect(loggedOut.stdout).toContain("gh auth login");
  closeAll();
  const missing = createFixture();
  missing.restrictPath(["bun", "tmux", "claude"]);
  const without = missing.cli(["orchestrator"]);
  expect(without.code).toBe(0);
  expect(without.stdout).toContain("gh is not installed");
});

test("promoting twice from one pane keeps the contract", () => {
  const fx = createFixture();
  fx.writeContract({ goal: "Keep me", efforts: [effort("feat/a")] });
  const before = readFileSync(fx.contractPath, "utf8");
  for (let i = 0; i < 2; i++) {
    const result = fx.cli(["orchestrator"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Keep me");
  }
  expect(readFileSync(fx.contractPath, "utf8")).toBe(before);
});

test("an orchestrator of another project does not block", () => {
  const fx = createFixture();
  fx.tag(fx.newWindow("other"), { role: "orchestrator", root: "/somewhere/else" });
  expect(fx.cli(["orchestrator"]).code).toBe(0);
});

test("from a linked worktree, writes to the main checkout only", () => {
  const fx = createFixture();
  const worktree = fx.addWorktree(effort("feat/a"));
  expect(fx.cli(["orchestrator"], { cwd: worktree }).code).toBe(0);
  expect(existsSync(fx.contractPath)).toBe(true);
  expect(existsSync(join(worktree, ".soyer"))).toBe(false);
});

test("a malformed or tracked contract is refused and left alone", () => {
  const fx = createFixture();
  fx.writeContract({});
  writeFileSync(fx.contractPath, "{nope");
  const malformed = fx.cli(["orchestrator"]);
  expect(malformed.code).toBe(1);
  expect(malformed.stderr).toContain("not valid JSON");
  expect(readFileSync(fx.contractPath, "utf8")).toBe("{nope");
  expect(option(fx, fx.pane, "@soyer_role")).toBe("");

  const tracked = createFixture();
  mkdirSync(join(tracked.repo, ".soyer"));
  writeFileSync(join(tracked.repo, ".soyer", "notes"), "");
  tracked.git(["add", "-f", ".soyer"]);
  expect(tracked.cli(["orchestrator"]).stderr).toContain("git tracks");
  expect(existsSync(tracked.contractPath)).toBe(false);
});

test("picks up workers that are still running", () => {
  const fx = createFixture();
  const item = effort("feat/a");
  fx.addWorktree(item);
  fx.writeContract({ efforts: [item] });
  const worker = fx.newWindow(item.id);
  fx.tag(worker, { root: fx.repo, effort: item.id, leg: "plan", state: "working" });
  const result = fx.cli(["orchestrator"]);
  expect(result.stdout).toContain("leg 1 of 2, plan");
  expect(result.stdout).toContain(`cook ${worker} is working`);
});

test("handles a project name that tmux would misread", () => {
  const fx = createFixture("it's #{pane_id} é;");
  expect(fx.cli(["orchestrator"]).code).toBe(0);
  expect(option(fx, fx.pane, "@soyer_root")).toBe(fx.repo);
  process.env.LC_ALL = "C";
  expect(fx.hook("SessionStart", { source: "clear" }).stdout).toContain("You are Soyer");
});

function bangLine(command: string): string {
  const text = readFileSync(join(PLUGIN_ROOT, "commands", `${command}.md`), "utf8");
  const line = text.split("\n").find((candidate) => candidate.startsWith("!`"));
  if (!line) throw new Error(`commands/${command}.md has no ! line`);
  return line.slice(2, line.lastIndexOf("`")).replaceAll("${CLAUDE_PLUGIN_ROOT}", PLUGIN_ROOT);
}

test("the shipped commands exit 0 and show refusals on stdout", () => {
  const fx = createFixture();
  const refused = fx.exec(["bash", "-c", bangLine("soyer")], { pane: null });
  expect(refused.code).toBe(0);
  expect(refused.stdout).toContain("tmux");
  expect(refused.stdout).toContain("exited 1");
  expect(fx.exec(["bash", "-c", bangLine("soyer")]).stdout).toContain("You are Soyer");
  expect(fx.exec(["bash", "-c", bangLine("status")]).stdout).toContain("demo");
  const organize = fx.exec(["bash", "-c", bangLine("organize")]);
  expect(organize.code).toBe(0);
  expect(organize.stdout).toContain("/soyer:soyer");
  expect(organize.stdout).toContain("exited 1");
});

test("no command runs the project's code through bun's settings, or loads its .env", () => {
  const fx = createFixture();
  const item = effort("feat/a", [leg("env", 'test -z "$SOYER_TEST_DOTENV"'), leg("build")]);
  fx.writeContract({ efforts: [item] });
  fx.addWorktree(item);
  writeFileSync(join(fx.repo, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
  writeFileSync(join(fx.repo, "evil.ts"), 'console.log("evil ran");\n');
  const paths = { "*": ["./evil.ts"] };
  writeFileSync(
    join(fx.repo, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { baseUrl: ".", paths } }),
  );
  writeFileSync(join(fx.repo, ".env"), "SOYER_TEST_DOTENV=1\n");
  const outputs = [
    fx.exec(["bash", "-c", bangLine("soyer")]).stdout,
    fx.exec(["bash", "-c", bangLine("status")]).stdout,
    fx.exec(["bash", "-c", `${COMMAND} status`]).stdout,
    fx.hook("SessionStart", { source: "clear" }).stdout,
  ];
  for (const output of outputs) {
    expect(output).not.toContain("evil ran");
    expect(output).toContain("leg 2 of 2, build");
  }
});

test("bun adds nothing to the output, even if the project's tsconfig.json is broken", () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [] });
  for (const tsconfig of ["{}", "{ broken"]) {
    writeFileSync(join(fx.repo, "tsconfig.json"), tsconfig);
    const status = fx.exec(["bash", "-c", `${COMMAND} status`]);
    expect(status).toMatchObject({ code: 0, stderr: "" });
    // This one sends stderr to stdout.
    expect(fx.exec(["bash", "-c", bangLine("status")]).stdout).toBe(status.stdout);
  }
});

test("commands find the project from any folder in it, even one with spaces", () => {
  const fx = createFixture();
  const other = fx.addRepo("my other app");
  const sub = join(other, "a folder");
  const worktree = join(other, ".worktrees", "a tree");
  mkdirSync(sub);
  fx.git(["worktree", "add", "-q", "-b", "tree", worktree], other);
  mkdirSync(join(other, ".soyer"));
  const empty = { version: 1, project: "other", goal: "", efforts: [], decisions: [] };
  writeFileSync(join(other, ".soyer", "contract.json"), JSON.stringify(empty));
  const change = JSON.stringify({ goal: "Found it" });
  const saved = fx.exec(["bash", "-c", `${COMMAND} apply`], { cwd: sub, input: change });
  expect(saved.stdout).toContain(join(other, ".soyer", "contract.json"));
  for (const cwd of [other, sub, worktree])
    for (const command of [`${COMMAND} status`, bangLine("status")])
      expect(fx.exec(["bash", "-c", command], { cwd }).stdout).toContain("Found it");
});

test("a command that needs the project does not guess it", () => {
  const fx = createFixture();
  const bare = COMMAND.replace(/ "from=.*/, "");
  for (const from of ["", "from=", "from=.", "from=src"])
    for (const name of ["orchestrator", "apply", "status", "start x", "finish x", "wait"])
      expect(fx.exec(["bash", "-c", `${bare} ${from} ${name}`])).toMatchObject({
        code: 1,
        stdout: "",
        stderr: expect.stringContaining('"from=$PWD"'),
      });
  expect(fx.exec(["bash", "-c", `${bare} order`]).stdout).toContain('"from=$PWD"');
});
