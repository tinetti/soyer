import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  alive,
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

async function launched(options: Parameters<typeof openOrchestrator>[1] = {}) {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  const soyer = await openOrchestrator(fx, options);
  expect(fx.cli(["start", "feat-a"], { pane: soyer.pane }).code).toBe(0);
  const [cook] = await fx.workers(1);
  return { fx, soyer, cook: cook!.pane };
}

const state = (fx: Fixture) => [
  fx.tmux(
    ...["list-panes", "-a", "-F"],
    "#{pane_id} #{pane_pid} #{window_name} #{@soyer_role} #{@soyer_root} #{@soyer_effort} " +
      "#{@soyer_leg} #{@soyer_state} #{@soyer_news}",
  ),
  readFileSync(fx.contractPath, "utf8"),
];

test("a launched cook is refused, whether its tags or its variables say so", async () => {
  const { fx, soyer, cook } = await launched();
  const wait = fx.background(["wait"], { pane: soyer.pane });
  const pidFile = join(fx.repo, ".soyer", "wait.pid");
  await until("the wait has started", () => {
    try {
      return readFileSync(pidFile, "utf8").trim() === String(wait.pid);
    } catch {
      return false;
    }
  });
  const before = state(fx);
  const env = { SOYER_ROOT: fx.repo, SOYER_EFFORT: "feat-a", SOYER_LEG: "plan" };
  for (const options of [{ pane: cook }, { pane: cook, env }, { pane: fx.pane, env }]) {
    const result = fx.cli(["orchestrator"], options);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain("launched this session as a cook");
    expect(result.stderr).toContain(`The orchestrator is in pane ${soyer.pane}`);
  }
  expect(state(fx)).toEqual(before);
  expect(readFileSync(pidFile, "utf8").trim()).toBe(String(wait.pid));
  expect([alive(soyer.pid), alive(wait.pid)]).toEqual([true, true]);
});

test("the refused session keeps its title", async () => {
  const { fx, cook } = await launched();
  const { stdout } = await fx.fire(cook, "UserPromptSubmit", { prompt: "/soyer:orchestrator" });
  expect(stdout).not.toContain("sessionTitle");
});

test("an orchestrator whose session has ended is not named", async () => {
  const { fx, soyer, cook } = await launched({ shell: true });
  await fx.order(soyer.pane, "exit 0");
  await until("the orchestrator has exited", () => !alive(soyer.pid));
  const { stderr } = fx.cli(["orchestrator"], { pane: cook });
  expect(stderr).toContain("Its project has no orchestrator now");
});

test("the refusal comes first, and says when there is no orchestrator", async () => {
  const { fx, soyer, cook } = await launched();
  fx.tmux("kill-pane", "-t", soyer.pane);
  const result = fx.cli(["orchestrator"], { pane: cook, cwd: fx.root });
  expect(result.stderr).toContain("launched this session as a cook");
  expect(result.stderr).toContain("no orchestrator");
});
