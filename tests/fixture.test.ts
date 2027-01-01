import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  alive,
  closeAll,
  createFixture,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const serverPid = () => Number(process.env.TMUX!.split(",")[1]);

async function expectGone(pid: number): Promise<void> {
  expect(pid).toBeGreaterThan(0);
  for (let i = 0; i < 80 && alive(pid); i++) await Bun.sleep(25);
  expect(alive(pid)).toBe(false);
}

test("a suite that runs inside a cook's session does not inherit its settings", () => {
  const script =
    `await import(${JSON.stringify(join(PLUGIN_ROOT, "tests/helpers/fixture.ts"))});` +
    `console.log(Object.keys(process.env).filter((key) => /^(SOYER_|TMUX)/.test(key)).join());`;
  const cook = { SOYER_ROOT: "/x", SOYER_EFFORT: "a", SOYER_LEG: "b", SOYER_LEAD: "", TMUX: "x" };
  const { stdout, exitCode } = Bun.spawnSync([process.execPath, "-e", script], {
    env: { ...process.env, ...cook },
  });
  expect(exitCode).toBe(0);
  expect(stdout.toString().trim()).toBe("");
});

test("closing two open fixtures kills both servers and restores the environment", async () => {
  const before = { ...process.env };
  const first = createFixture();
  const firstPid = serverPid();
  const second = createFixture();
  const secondPid = serverPid();
  expect(firstPid).not.toBe(secondPid);
  expect(first.tmux("display-message", "-p", "#{pid}")).toBe(String(firstPid));
  closeAll();
  await expectGone(firstPid);
  await expectGone(secondPid);
  expect({ ...process.env }).toEqual(before);
  expect(existsSync(first.root) || existsSync(second.root)).toBe(false);
});

test("a server is killed even when tmux is no longer on PATH", async () => {
  const fx = createFixture();
  const pid = serverPid();
  fx.restrictPath(["bun"]);
  expect(Bun.which("tmux", { PATH: process.env.PATH! })).toBeNull();
  closeAll();
  await expectGone(pid);
});

test("a failed kill is an error, and the environment is still restored", () => {
  const before = { ...process.env };
  const first = createFixture();
  createFixture().tmux("kill-server");
  expect(closeAll).toThrow("kill-server");
  expect({ ...process.env }).toEqual(before);
  expect(existsSync(first.root)).toBe(false);
});

test("clients draw the session, take keys, and go with their fixture", async () => {
  const fx = createFixture();
  const wide = fx.attachClient();
  fx.newSession("two");
  const small = fx.attachClient({ session: "two", width: 80, height: 24 });
  const sizes = () =>
    fx.tmux("list-clients", "-F", "#{client_name} #{client_width}x#{client_height}").split("\n");
  expect(sizes().sort()).toEqual([`${wide.name} 100x30`, `${small.name} 80x24`].sort());
  small.keys("echo typed-$((40 + 2))", "Enter");
  await until("the small client shows it", () => small.screen().includes("typed-42"));
  expect(wide.screen()).not.toContain("typed-42");
  expect(wide.statusLine()).toContain("[0]");
  expect(small.statusLine()).toContain("[two]");

  const pids = [
    ...fx.tmux("list-clients", "-F", "#{client_pid}").split("\n"),
    fx.exec(["tmux", "-L", "terminals", "display-message", "-p", "#{pid}"]).stdout,
  ].map(Number);
  expect(pids).toHaveLength(3);
  small.close();
  expect(sizes()).toEqual([`${wide.name} 100x30`]);
  closeAll();
  for (const pid of pids) await expectGone(pid);
});
