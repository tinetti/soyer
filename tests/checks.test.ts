import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runCheck } from "../src/checks.ts";
import { alive, closeAll, createFixture, leg, TEST_TIMEOUT } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const check = (command: string, timeoutMs = 10_000, cwd = createFixture().repo) =>
  runCheck(leg("x", command), cwd, timeoutMs);

async function expectDead(pidFile: string): Promise<void> {
  const pid = Number(readFileSync(pidFile, "utf8"));
  expect(pid).toBeGreaterThan(0);
  for (let i = 0; i < 40 && alive(pid); i++) await Bun.sleep(25);
  expect(alive(pid)).toBe(false);
}

test("exit 0 passes, and the check runs in the worktree", async () => {
  const fx = createFixture();
  expect(await check("touch here", 10_000, fx.repo)).toEqual({ kind: "pass" });
  expect(existsSync(join(fx.repo, "here"))).toBe(true);
});

test("a failure gives the exit code and output from both streams, in order", async () => {
  expect(await check("echo one; echo two >&2; echo three; exit 3")).toEqual({
    kind: "fail",
    exitCode: 3,
    tail: "one\ntwo\nthree",
  });
});

test("a missing command fails with 127", async () => {
  expect(await check("no-such-command-here")).toMatchObject({ kind: "fail", exitCode: 127 });
});

test("a missing worktree fails instead of throwing", async () => {
  expect(await check("true", 1000, "/no/such/folder")).toMatchObject({ kind: "fail" });
});

test("stdin is closed", async () => {
  expect(await check("cat")).toEqual({ kind: "pass" });
});

test("only the last 10 lines of long output are kept", async () => {
  const result = await check("seq 1 5000; exit 1");
  expect(result).toEqual({
    kind: "fail",
    exitCode: 1,
    tail: Array.from({ length: 10 }, (_, i) => String(4991 + i)).join("\n"),
  });
});

test("a timeout kills the whole process group", async () => {
  const fx = createFixture();
  const started = Date.now();
  const result = await check("sleep 60 & echo $! > pid; wait", 200, fx.repo);
  expect(result).toEqual({ kind: "timeout" });
  expect(Date.now() - started).toBeLessThan(3000);
  await expectDead(join(fx.repo, "pid"));
});

test("a background process left by a passing check neither blocks it nor survives", async () => {
  const fx = createFixture();
  expect(await check("sleep 60 & echo $! > pid", 5000, fx.repo)).toEqual({ kind: "pass" });
  await expectDead(join(fx.repo, "pid"));
});

test("no time left is a timeout", async () => {
  expect(await check("true", 0)).toEqual({ kind: "timeout" });
});
