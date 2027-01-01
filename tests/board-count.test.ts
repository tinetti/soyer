import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderCounts } from "../src/count.ts";
import { processes } from "../src/processes.ts";
import {
  alive,
  type Client,
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  openOrchestrator,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** How soon the contract wants a change to show. */
const LIMIT_MS = 5000;

const shows = (client: Client, needs: number, running: number) =>
  until(
    `the status line shows ${needs} and ${running}`,
    () => client.statusLine().includes(` ${needs} need you · ${running} running`),
    LIMIT_MS,
  );

/** A Soyer with a count, seen from a window that is not its own. */
async function watched(...efforts: Parameters<Fixture["writeContract"]>[0]["efforts"] & object) {
  const fx = createFixture();
  fx.writeContract({ efforts });
  const soyer = await openOrchestrator(fx);
  const client = fx.attachClient();
  await shows(client, 0, 0);
  return { fx, soyer, client };
}

/** Starts an effort and returns its cook's pane. */
async function start(fx: Fixture, soyer: string, id: string, total: number) {
  expect(fx.cli(["start", id], { pane: soyer }).code).toBe(0);
  return (await fx.workers(total)).find((worker) => worker.effort === id)!.pane;
}

/** The count processes that this fixture's tmux server runs, each below a shell. */
async function counters(): Promise<number[]> {
  const server = Number(process.env.TMUX!.split(",")[1]);
  const table = await processes();
  return [...table.values()]
    .filter(({ command, parent }) => {
      const shell = table.get(parent);
      return / count \$\d+$/.test(command) && shell?.parent === server;
    })
    .map(({ pid }) => pid);
}

const untilGone = (pids: number[]) =>
  until("the count has exited", () => !pids.some(alive), LIMIT_MS);

test("a launched cook is counted through its whole life, with no wait running", async () => {
  const gated = leg("plan", "while [ ! -f go ]; do sleep 0.1; done; test -f plan.done");
  const { fx, soyer, client } = await watched(effort("feat/a", [gated]), effort("feat/b"));
  const first = await start(fx, soyer.pane, "feat-a", 1);
  await shows(client, 0, 1);
  await fx.fire(first, "SessionStart", { source: "startup" });
  await fx.fire(first, "UserPromptSubmit", { prompt: "go" });
  await fx.fire(first, "PreToolUse", { tool_name: "AskUserQuestion" });
  await shows(client, 1, 0);
  await fx.fire(first, "PostToolUse", { tool_name: "AskUserQuestion" });
  await shows(client, 0, 1);

  const second = await start(fx, soyer.pane, "feat-b", 2);
  await shows(client, 0, 2);
  await fx.fire(second, "SessionStart", { source: "startup" });
  await fx.fire(second, "PermissionRequest", { tool_name: "WebFetch" });
  await shows(client, 1, 1);

  const worktree = join(fx.repo, ".worktrees", "feat-a");
  await fx.fire(first, "Stop");
  // Its check is still running.
  await Bun.sleep(1500);
  await shows(client, 1, 1);
  writeFileSync(join(worktree, "go"), "");
  await shows(client, 2, 0);
  await fx.fire(first, "UserPromptSubmit", { prompt: "go on" });
  await shows(client, 1, 1);
  writeFileSync(join(worktree, "plan.done"), "");
  await fx.fire(first, "Stop");
  await shows(client, 1, 0);

  await fx.fire(second, "PostToolUse", { tool_name: "WebFetch" });
  await shows(client, 0, 1);
  await fx.quit(second);
  await shows(client, 1, 0);
  fx.tmux("kill-pane", "-t", second);
  await shows(client, 0, 0);
  expect(existsSync(join(fx.repo, ".soyer", "wait.pid"))).toBe(false);
});

test("a start that passes its limit is counted", async () => {
  const { fx, soyer, client } = await watched(effort("feat/a"));
  const pane = await start(fx, soyer.pane, "feat-a", 1);
  const startedAt = Math.floor(Date.now() / 1000) - 18;
  fx.tag(pane, { started_at: String(startedAt) });
  await shows(client, 0, 1);
  await shows(client, 1, 0);
  expect(Date.now() / 1000).toBeGreaterThan(startedAt + 20);
});

test("a session opened by hand counts once it stops, until it is visited", async () => {
  const { fx, client } = await watched();
  const { pane } = await fx.openCook();
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  await shows(client, 0, 1);
  await fx.fire(pane, "Stop");
  await shows(client, 1, 0);
  fx.tmux("select-window", "-t", pane);
  await shows(client, 0, 0);
  fx.tmux("select-window", "-t", fx.pane);
  await Bun.sleep(1500);
  await shows(client, 0, 0);
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go on" });
  await shows(client, 0, 1);
  await fx.order(pane, "exit 0");
  await shows(client, 0, 0);
});

test("a session in view when it stops never raises the count", async () => {
  const { fx, client } = await watched();
  const { pane } = await fx.openCook();
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  fx.tmux("select-window", "-t", pane);
  await shows(client, 0, 1);
  const lines = new Set<string>();
  const watching = setInterval(() => lines.add(client.statusLine()), 50);
  await fx.fire(pane, "Stop");
  await shows(client, 0, 0);
  clearInterval(watching);
  expect([...lines].filter((line) => line.includes("1 need you"))).toEqual([]);
});

test("every client has its own count, which goes when it detaches", async () => {
  const { fx, client } = await watched();
  const before = await counters();
  expect(before).toHaveLength(1);
  const other = fx.attachClient({ width: 120 });
  await shows(other, 0, 0);
  const both = await counters();
  expect(both).toHaveLength(2);
  other.close();
  await untilGone(both.filter((pid) => !before.includes(pid)));
  await shows(client, 0, 0);
  client.close();
  await untilGone(before);
});

test("the count outlives a tmux that does not answer, but not its session", async () => {
  const { fx, client } = await watched();
  fx.newSession("two");
  const running = await counters();
  const server = Number(process.env.TMUX!.split(",")[1]);
  process.kill(server, "SIGSTOP");
  try {
    // Longer than a call to tmux may take.
    await Bun.sleep(6500);
  } finally {
    process.kill(server, "SIGCONT");
  }
  const { pane } = await fx.openCook();
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  await shows(client, 0, 1);
  expect(await counters()).toEqual(running);
  fx.tmux("kill-session", "-t", "0");
  await untilGone(running);
});

test("only a count of cooks that need the user stands out", () => {
  expect(renderCounts({ needs: 0, running: 12 })).toBe("0 need you · 12 running");
  expect(renderCounts({ needs: 3, running: 0 })).toBe(
    "#[fg=yellow,bold]3#[default] need you · 0 running",
  );
});
