import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const SETTING = "auto-close-finished";
const FINISH = `${COMMAND} finish feat-a`;
const settingsPath = (fx: Fixture) => join(fx.root, "config", "soyer", "settings.json");

/** A project whose effort was merged as it is in its worktree. */
function merged(setting: "on" | "off" = "on"): { fx: Fixture; worktree: string } {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const worktree = fx.addWorktree(effort("feat/a"));
  fx.git(["commit", "-q", "--allow-empty", "-m", "work"], worktree);
  fx.setPr("feat/a", "MERGED", fx.git(["rev-parse", "HEAD"], worktree));
  expect(fx.cli(["config", SETTING, setting]).code).toBe(0);
  return { fx, worktree };
}

function decide(fx: Fixture, command: string, mode = "auto", options?: ExecOptions) {
  const input = { tool_name: "Bash", tool_input: { command }, permission_mode: mode };
  const result = fx.hook("PreToolUse", input, options);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  return result.stdout === "" ? null : JSON.parse(result.stdout).hookSpecificOutput;
}

test("config shows and changes the setting, in any folder", () => {
  const fx = createFixture();
  const options = { cwd: fx.root, pane: null };
  expect(fx.cli(["config"], options).stdout).toContain(`${SETTING}: off`);
  expect(existsSync(settingsPath(fx))).toBe(false);

  const on = fx.cli(["config", SETTING, "on"], options);
  expect(on.stdout).toContain(`${SETTING}: on`);
  expect(on.stdout).toContain("git ignores");
  expect(JSON.parse(readFileSync(settingsPath(fx), "utf8"))).toEqual({ [SETTING]: true });
  expect(fx.cli(["config"], options).stdout).toContain(`${SETTING}: on`);

  expect(fx.cli(["config", SETTING, "off"], options).stdout).toContain(`${SETTING}: off`);
  expect(fx.cli(["config"], options).stdout).toContain(`${SETTING}: off`);
});

test("config refuses what it does not know, and changes nothing", () => {
  const fx = createFixture();
  for (const args of [["other", "on"], [SETTING], [SETTING, "yes"], [SETTING, "on", "x"]]) {
    const { code, stderr } = fx.cli(["config", ...args]);
    expect([args, code]).toEqual([args, 1]);
    expect(stderr).toContain(SETTING);
  }
  expect(existsSync(settingsPath(fx))).toBe(false);
});

test("a settings file that cannot be read is named, and counts as off", () => {
  const { fx } = merged();
  for (const text of ["{", "[]", "null", `{"${SETTING}": "yes"}`]) {
    writeFileSync(settingsPath(fx), text);
    const { code, stderr } = fx.cli(["config", SETTING, "on"]);
    expect([text, code]).toEqual([text, 1]);
    expect(stderr).toContain(settingsPath(fx));
    expect(readFileSync(settingsPath(fx), "utf8")).toBe(text);
    expect(decide(fx, FINISH).permissionDecision).toBe("ask");
    expect(fx.cli(["status"]).stdout).toContain("propose cleaning up");
  }
});

test("finish of a merged effort goes ahead, in every mode", () => {
  const { fx, worktree } = merged();
  for (const mode of ["default", "auto", "bypassPermissions", "dontAsk"])
    expect([mode, decide(fx, FINISH, mode)]).toEqual([mode, null]);
  expect(decide(fx, `${FINISH} 2>&1`)).toBeNull();
  expect(decide(fx, FINISH, "auto", { cwd: worktree })).toBeNull();
  // Ignored files do not count.
  writeFileSync(join(fx.repo, ".git", "info", "exclude"), ".env.local\n");
  writeFileSync(join(worktree, ".env.local"), "");
  expect(decide(fx, FINISH)).toBeNull();
});

test("while it is off, finish asks and names the setting", () => {
  const { fx } = merged("off");
  const { permissionDecision, permissionDecisionReason } = decide(fx, FINISH);
  expect(permissionDecision).toBe("ask");
  expect(permissionDecisionReason).toContain(`/soyer:config ${SETTING} on`);
  // It would not help here.
  fx.setPr("feat/a", "OPEN");
  expect(decide(fx, FINISH).permissionDecisionReason).not.toContain("/soyer:config");
});

test("finish asks, and says why, unless the merged commit is all there is", () => {
  const { fx, worktree } = merged();
  const head = fx.git(["rev-parse", "HEAD"], worktree);
  const why = () => {
    const verdict = decide(fx, FINISH);
    expect(verdict?.permissionDecision).toBe("ask");
    return verdict.permissionDecisionReason as string;
  };
  for (const state of ["OPEN", "CLOSED"] as const) {
    fx.setPr("feat/a", state, head);
    expect(why()).toContain("its PR is not merged");
  }
  fx.setPr("feat/a", "MERGED");
  expect(why()).toContain("not at the commit that was merged");
  fx.setPr("feat/a", "MERGED", head);
  fx.failGh("no network");
  expect(why()).toContain("GitHub could not say");
  fx.failGh(null);

  writeFileSync(join(worktree, "new"), "");
  expect(why()).toContain("uncommitted");
  // The project's own settings must not hide them.
  fx.git(["config", "status.showUntrackedFiles", "no"]);
  expect(why()).toContain("uncommitted");
  fx.git(["add", "new"], worktree);
  expect(why()).toContain("uncommitted");
  fx.git(["commit", "-q", "-m", "after the merge"], worktree);
  expect(why()).toContain("not at the commit that was merged");

  fx.git(["checkout", "-q", "--detach", head], worktree);
  expect(why()).toContain("not on its branch");
  fx.git(["worktree", "remove", worktree]);
  expect(why()).toContain("no worktree");
});

test("only a finish by itself goes ahead", () => {
  const { fx } = merged();
  const cli = `${PLUGIN_ROOT}/src/cli.ts`;
  mkdirSync(join(fx.root, "elsewhere"));
  for (const command of [
    `cd ../elsewhere && ${FINISH}`,
    `cd "$DIR"; ${FINISH}`,
    `bun --cwd=../elsewhere ${cli} finish feat-a`,
    `env -C ../elsewhere ${FINISH}`,
    `GIT_DIR=x ${FINISH}`,
    `${FINISH}; ${COMMAND} finish feat-b`,
    `${FINISH} && git worktree remove .worktrees/feat-b`,
    `${FINISH} $(gh pr merge 3)`,
    `${COMMAND} finish "$EFFORT"`,
    `${COMMAND} finish other`,
    `sh -c '${FINISH}'`,
  ])
    expect([command, decide(fx, command)?.permissionDecision]).toEqual([command, "ask"]);
  expect(decide(fx, `cd ../elsewhere && ${FINISH}`).permissionDecisionReason).toContain(
    "only command",
  );
  expect(decide(fx, "git worktree remove .worktrees/feat-a").permissionDecision).toBe("ask");
});

test("a session that turns the setting on needs approval, in any project", () => {
  const cli = `${PLUGIN_ROOT}/src/cli.ts`;
  const planned = createFixture();
  planned.writeContract({ efforts: [] });
  for (const fx of [planned, createFixture()]) {
    for (const command of [
      `${COMMAND} config ${SETTING} on`,
      `CLI=${cli}; bun "$CLI" config ${SETTING} on`,
      `CMD="bun ${cli} config"; $CMD ${SETTING} on`,
      `${COMMAND} config "$KEY" "$VALUE"`,
    ]) {
      const verdict = decide(fx, command);
      expect([command, verdict?.permissionDecision]).toEqual([command, "ask"]);
      expect(verdict.permissionDecisionReason).toContain("Soyer's settings");
      expect(decide(fx, command, "bypassPermissions").permissionDecision).toBe("deny");
    }
    for (const command of [
      `${COMMAND} config`,
      `${COMMAND} config 2>&1`,
      `${COMMAND} config ${SETTING} off`,
      `CLI=${cli}; git -C "$DIR" config user.name`,
      `CLI=${cli}; $GIT config user.name x`,
    ])
      expect([command, decide(fx, command)]).toEqual([command, null]);
  }
});

test("Soyer is told to finish merged efforts itself only while the setting is on", () => {
  const { fx } = merged();
  const next = () => fx.cli(["status"]).stdout;
  expect(next()).toContain("run finish feat-a without asking");
  fx.cli(["config", SETTING, "off"]);
  expect(next()).toContain("propose cleaning up with finish feat-a");
});

test("only the user can use /soyer:config", () => {
  const text = readFileSync(join(PLUGIN_ROOT, "commands", "config.md"), "utf8");
  expect(text).toContain("disable-model-invocation: true");
  expect(text).toContain("config $ARGUMENTS 2>&1");
});
