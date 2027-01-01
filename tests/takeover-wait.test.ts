import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents, writeEvent } from "../src/events.ts";
import { releaseWait } from "../src/wait.ts";
import {
  closeAll,
  createFixture,
  effort,
  type Fixture,
  openOrchestrator,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const pidFile = (root: string) => join(root, ".soyer", "wait.pid");
const waiting = (root: string, pid: number) =>
  until("the wait has started", () => {
    return existsSync(pidFile(root)) && readFileSync(pidFile(root), "utf8").trim() === String(pid);
  });
const ids = ["feat-before", "feat-during", "feat-after"];

function project(): Fixture {
  const fx = createFixture();
  fx.writeContract({ efforts: ids.map((id) => effort(id.replace("-", "/"))) });
  return fx;
}
const done = (fx: Fixture, id: string) =>
  writeEvent(fx.repo, { kind: "done", effort: id, leg: "plan", pane: "%99" });

test("the old wait ends, a new one starts, and every event is reported once", async () => {
  const fx = project();
  const soyer = await openOrchestrator(fx);
  const old = fx.background(["wait"], { pane: soyer.pane });
  await waiting(fx.repo, old.pid);
  const own = await fx.openCook();
  done(fx, "feat-before");
  const takeover = fx.background(["orchestrator", "--replace", soyer.pane], { pane: own.pane });
  await until("the old wait is released", () => !existsSync(pidFile(fx.repo)));
  done(fx, "feat-during");
  const { code, stdout } = await takeover.done;
  expect(code).toBe(0);
  expect(stdout).toContain("start a wait now");
  const first = await old.done;
  expect(first.code).toBe(0);

  done(fx, "feat-after");
  const next = await fx.background(["wait"], { pane: own.pane }).done;
  const reports = `${first.stdout}${next.stdout}`;
  for (const id of ids) expect(reports.split(`${id}/1-plan is done`)).toHaveLength(2);
  for (const id of ids.slice(1)) expect(next.stdout).toContain(`${id}/1-plan is done`);
  expect(readEvents(fx.repo)).toEqual([]);
});

test("a wait that is replaced while it collects events leaves them", async () => {
  const fx = project();
  const soyer = await openOrchestrator(fx);
  done(fx, "feat-before");
  // With an event there already, it collects as soon as it has started.
  const old = fx.background(["wait"], { pane: soyer.pane });
  await waiting(fx.repo, old.pid);
  releaseWait(fx.repo);
  const { stdout } = await old.done;
  expect(stdout).toContain("newer wait or session");
  expect(stdout).not.toContain("is done");
  expect(readEvents(fx.repo)).toHaveLength(1);
});

test("a wait that is replaced just before it reports leaves the events", async () => {
  const fx = project();
  const soyer = await openOrchestrator(fx);
  done(fx, "feat-before");
  // While it runs, the wait calls git only to load the plan for its report.
  const git = Bun.which("git", { PATH: process.env.PATH! })!;
  const stub = join(fx.root, "bin", "git");
  writeFileSync(stub, `#!/bin/sh\nrm -f '${pidFile(fx.repo)}'\nexec '${git}' "$@"\n`);
  chmodSync(stub, 0o755);
  const { stdout } = await fx.background(["wait"], { pane: soyer.pane }).done;
  expect(stdout).toContain("newer wait or session");
  expect(stdout).not.toContain("is done");
  expect(readEvents(fx.repo)).toHaveLength(1);
});

test("the wait of another project that loses its orchestrator ends too", async () => {
  const fx = project();
  const other = fx.addRepo("other");
  const old = await openOrchestrator(fx, { cwd: other });
  const wait = fx.background(["wait"], { cwd: other, pane: old.pane });
  await waiting(other, wait.pid);
  await openOrchestrator(fx);
  expect((await wait.done).stdout).toContain("This wait has ended");
  expect(existsSync(pidFile(other))).toBe(false);
});

test("replacing another project's orchestrator leaves this pane's own wait running", async () => {
  const fx = project();
  const own = await openOrchestrator(fx);
  const wait = fx.background(["wait"], { pane: own.pane });
  await waiting(fx.repo, wait.pid);
  fx.tag(fx.newWindow("left"), { role: "orchestrator", root: "/somewhere/else" });
  const again = fx.cli(["orchestrator"], { pane: own.pane });
  expect(again.stdout).toStartWith("Replaced the Soyer of /somewhere/else");
  expect(again.stdout).toContain("a wait is already running");
  expect(readFileSync(pidFile(fx.repo), "utf8").trim()).toBe(String(wait.pid));
});

test("only the orchestrator and leads can wait, since a wait wakes the session that runs it", async () => {
  const fx = project();
  const soyer = await openOrchestrator(fx);
  const cook = await fx.openCook();
  const before = fx.cli(["wait"], { pane: cook.pane });
  expect(before).toMatchObject({ code: 1, stdout: "" });
  expect(before.stderr).toContain(`Soyer is in pane ${soyer.pane}`);
  expect(existsSync(pidFile(fx.repo))).toBe(false);
  const wait = fx.background(["wait"], { pane: soyer.pane });
  await waiting(fx.repo, wait.pid);
  for (const pane of [cook.pane, null]) expect(fx.cli(["wait"], { pane }).code).toBe(1);
  expect(readFileSync(pidFile(fx.repo), "utf8").trim()).toBe(String(wait.pid));
});
