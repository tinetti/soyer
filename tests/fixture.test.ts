import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { alive, closeAll, createFixture, TEST_TIMEOUT } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const serverPid = () => Number(process.env.TMUX!.split(",")[1]);

async function expectGone(pid: number): Promise<void> {
  expect(pid).toBeGreaterThan(0);
  for (let i = 0; i < 80 && alive(pid); i++) await Bun.sleep(25);
  expect(alive(pid)).toBe(false);
}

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
