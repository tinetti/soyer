import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { effortId, leadName, sessionName } from "../src/names.ts";
import { closeAll, createFixture, effort, leg, TEST_TIMEOUT } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

test("an effort's id is its branch with dashes for slashes", () => {
  expect(effortId("feat/login")).toBe("feat-login");
  expect(effortId("fix/a/b")).toBe("fix-a-b");
});

test("a session name has the effort, the leg's place and id, and later attempts", () => {
  const item = effort("feat/login", [leg("plan"), leg("test"), leg("build")]);
  expect(sessionName(item, 3, 1)).toBe("feat-login/3-build");
  expect(sessionName(item, 3, 2)).toBe("feat-login/3-build.2");
  expect(leadName("feat-login", 1)).toBe("feat-login/lead");
  expect(leadName("feat-login", 2)).toBe("feat-login/lead.2");
});

test("workers get those names, and the window has the effort part", async () => {
  const fx = createFixture();
  const efforts = [effort("feat/login"), effort("fix/a/b")];
  fx.writeContract({ efforts });
  fx.cli(["orchestrator"]);
  for (const item of efforts) expect(fx.cli(["start", item.id])).toMatchObject({ code: 0 });
  const started = await fx.workers(2);
  expect(started.map((worker) => worker.args.slice(0, 2)).sort()).toEqual([
    ["--name", "feat-login/1-plan"],
    ["--name", "fix-a-b/1-plan"],
  ]);
  for (const worker of started) {
    const window = fx.tmux("display-message", "-p", "-t", worker.pane, "#{window_name}");
    expect(worker.args[1]!.split("/")[0]).toBe(window);
  }
});

test("a relaunch counts up, and starts again once the pane is closed", async () => {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/login")] });
  fx.cli(["orchestrator"]);
  fx.claudeExits(true);
  fx.cli(["start", "feat-login"]);
  const names = async (count: number) => (await fx.workers(count)).map((worker) => worker.args[1]!);
  const dead = async (pane: string) => {
    for (let i = 0; i < 100 && !fx.geometry(pane)[0]!.dead; i++) await Bun.sleep(20);
  };
  const { pane } = (await fx.workers(1))[0]!;
  await dead(pane);
  expect(fx.cli(["launch", "feat-login"]).code).toBe(0);
  expect((await names(2)).sort()).toEqual(["feat-login/1-plan", "feat-login/1-plan.2"]);
  await dead(pane);
  expect(fx.cli(["launch", "feat-login"]).code).toBe(0);
  expect(await names(3)).toContain("feat-login/1-plan.3");
  fx.tmux("kill-pane", "-t", pane);
  expect(fx.cli(["launch", "feat-login"]).code).toBe(0);
  expect((await names(4)).filter((name) => name === "feat-login/1-plan")).toHaveLength(2);
});
