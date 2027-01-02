import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const SETTING = "auto-finish-merged";
const settingsPath = (fx: Fixture) => join(fx.root, "config", "soyer", "settings.json");

/** A project whose effort was merged as it is in its worktree. */
function merged(): Fixture {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const worktree = fx.addWorktree(effort("feat/a"));
  fx.git(["commit", "-q", "--allow-empty", "-m", "work"], worktree);
  fx.setPr("feat/a", "MERGED");
  expect(fx.cli(["config", SETTING, "on"]).code).toBe(0);
  return fx;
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
  const fx = merged();
  for (const text of ["{", "[]", "null", `{"${SETTING}": "yes"}`]) {
    writeFileSync(settingsPath(fx), text);
    const { code, stderr } = fx.cli(["config", SETTING, "on"]);
    expect([text, code]).toEqual([text, 1]);
    expect(stderr).toContain(settingsPath(fx));
    expect(readFileSync(settingsPath(fx), "utf8")).toBe(text);
    expect(fx.cli(["status"]).stdout).toContain("propose cleaning up");
  }
});

test("Soyer is told to finish merged efforts itself only while the setting is on", () => {
  const fx = merged();
  const next = () => fx.cli(["status"]).stdout;
  expect(next()).toContain("run finish feat-a without asking");
  fx.cli(["config", SETTING, "off"]);
  expect(next()).toContain("propose cleaning up with finish feat-a");
});

test("with uncommitted work, Soyer is told to ask instead, as finish would refuse", () => {
  const fx = merged();
  const draft = join(fx.repo, ".worktrees", "feat-a", "draft");
  writeFileSync(draft, "");
  const { stdout } = fx.cli(["status"]);
  expect(stdout).not.toContain("without asking");
  expect(stdout).toContain("may have uncommitted work");
  rmSync(draft);
  expect(fx.cli(["status"]).stdout).toContain("run finish feat-a without asking");
});

test("only the user can use /soyer:config", () => {
  const text = readFileSync(join(PLUGIN_ROOT, "commands", "config.md"), "utf8");
  expect(text).toContain("disable-model-invocation: true");
  expect(text).toContain("config $ARGUMENTS 2>&1");
});
