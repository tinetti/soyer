import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeAll, createFixture, effort, leg, TEST_TIMEOUT } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const LEGS = ["one", "two", "three", "four"];

/** Starts an effort and launches legs until `count` of them have a pane. */
async function launched(count: number) {
  const fx = createFixture();
  fx.writeContract({
    efforts: [
      effort(
        "feat/a",
        LEGS.map((id) => leg(id)),
      ),
    ],
  });
  fx.cli(["orchestrator"]);
  const panes: string[] = [];
  const worktree = join(fx.repo, ".worktrees", "feat-a");
  const next = async () => {
    const done = panes.length;
    if (done > 0) writeFileSync(join(worktree, `${LEGS[done - 1]}.done`), "");
    const result = fx.cli([done === 0 ? "start" : "launch", "feat-a"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const started = await fx.workers(done + 1);
    panes.push(started.find((worker) => worker.leg === LEGS[done])!.pane);
    return panes[done]!;
  };
  for (let i = 0; i < count; i++) await next();
  return { fx, panes, next, worktree };
}

const exit = async (fx: ReturnType<typeof createFixture>, pane: string) => {
  fx.tmux("respawn-pane", "-k", "-t", pane, "true");
  for (let i = 0; i < 100; i++) {
    if (fx.tmux("display-message", "-p", "-t", pane, "#{pane_dead}") === "1") return;
    await Bun.sleep(20);
  }
};

test("one leg fills the window", async () => {
  const { fx, panes } = await launched(1);
  expect(fx.geometry(panes[0]!)).toMatchObject([{ id: panes[0], left: 0, width: 200 }]);
});

for (const width of [200, 80])
  test(`the active worker is large on the left at ${width} columns, with finished legs stacked`, async () => {
    const { fx, panes, next } = await launched(1);
    fx.tmux("resize-window", "-t", panes[0]!, "-x", String(width), "-y", "50");
    await next();
    const check = () => {
      const [main, ...stack] = fx.geometry(panes[0]!);
      expect(main).toMatchObject({ id: panes.at(-1), left: 0 });
      expect(main!.width / width).toBeGreaterThanOrEqual(0.6);
      expect(main!.width / width).toBeLessThanOrEqual(0.7);
      // The most recent leg is at the top of the stack.
      expect(stack.map((pane) => pane.id)).toEqual(panes.slice(0, -1).reverse());
      expect(new Set(stack.map((pane) => pane.left))).toEqual(new Set([main!.width + 1]));
      expect(new Set(stack.map((pane) => pane.top)).size).toBe(stack.length);
    };
    check();
    await next();
    await next();
    expect(panes).toHaveLength(4);
    check();
  });

test("a pane the user split joins the stack and survives", async () => {
  const { fx, panes, next } = await launched(1);
  const mine = fx.tmux("split-window", "-h", "-P", "-F", "#{pane_id}", "-t", panes[0]!, "sh");
  const main = await next();
  const layout = fx.geometry(main);
  expect(layout[0]).toMatchObject({ id: main, left: 0 });
  expect(
    layout
      .slice(1)
      .map((pane) => pane.id)
      .sort(),
  ).toEqual([panes[0]!, mine].sort());
  expect(new Set(layout.slice(1).map((pane) => pane.left)).size).toBe(1);
  expect(layout.find((pane) => pane.active)!.id).toBe(mine);
});

test("a new worker still fits when the user's layout has no room", async () => {
  const { fx, panes, next } = await launched(1);
  for (let i = 0; i < 12; i++) {
    fx.tmux("split-window", "-d", "-v", "-t", panes[0]!, "sh");
    fx.tmux("select-layout", "-t", panes[0]!, "even-vertical");
  }
  fx.tmux("resize-pane", "-t", panes[0]!, "-y", "1");
  expect(fx.geometry(await next())).toHaveLength(14);
});

test("launching never moves the focus", async () => {
  const { fx, panes, next } = await launched(1);
  const focus = () =>
    fx.tmux("display-message", "-p", "#{window_name}") +
    fx.geometry(panes[0]!).find((pane) => pane.active)!.id;
  // On the soyer window.
  expect(focus()).toBe(`soyer${panes[0]}`);
  // On the effort's old worker, which is the pane that gets swapped.
  fx.tmux("select-window", "-t", panes[0]!);
  await next();
  expect(focus()).toBe(`feat-a${panes[0]}`);
  // On the user's own pane.
  const mine = fx.tmux("split-window", "-P", "-F", "#{pane_id}", "-t", panes[0]!, "sh");
  await next();
  expect(focus()).toBe(`feat-a${mine}`);
});

test("a zoomed pane stays zoomed", async () => {
  const { fx, panes, next } = await launched(2);
  const zoomed = () => fx.tmux("display-message", "-p", "-t", panes[0]!, "#{window_zoomed_flag}");
  fx.tmux("resize-pane", "-Z", "-t", panes[0]!);
  await next();
  expect(zoomed()).toBe("1");
  expect(fx.geometry(panes[0]!).find((pane) => pane.active)!.id).toBe(panes[0]!);
});

test("a relaunched leg keeps its pane, and becomes the main one with the focus unmoved", async () => {
  const { fx, panes } = await launched(2);
  const [old, dead] = panes as [string, string];
  await exit(fx, dead);
  fx.tmux("swap-pane", "-d", "-s", old, "-t", dead);
  expect(fx.geometry(old)[0]!.id).toBe(old);
  for (const focused of [dead, old]) {
    fx.tmux("select-pane", "-t", focused);
    expect(fx.cli(["launch", "feat-a"])).toMatchObject({ code: 0, stderr: "" });
    const layout = fx.geometry(old);
    expect(layout.map((pane) => pane.id)).toEqual([dead, old]);
    expect(layout[0]!.width).toBeGreaterThan(layout[1]!.width);
    expect(layout.find((pane) => pane.active)!.id).toBe(focused);
    await exit(fx, dead);
    fx.tmux("swap-pane", "-d", "-s", focused, "-t", focused === old ? dead : old);
  }
});

test("borders name the leg and its state, on the effort's window only", async () => {
  const { fx, panes } = await launched(1);
  const pane = panes[0]!;
  const format = fx.tmux("show-options", "-w", "-v", "-t", pane, "pane-border-format");
  const label = (target: string) => fx.tmux("display-message", "-p", "-t", target, format);
  expect(fx.tmux("show-options", "-w", "-v", "-t", pane, "pane-border-status")).toBe("top");
  expect(label(pane)).toContain("leg 1 one · starting");
  fx.tag(pane, { state: "attention" });
  expect(label(pane)).toContain("leg 1 one · needs attention");
  await exit(fx, pane);
  expect(label(pane)).toContain("leg 1 one · exited");
  const mine = fx.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", pane, "sh");
  fx.tmux("select-pane", "-t", mine, "-T", "my title");
  expect(label(mine)).toContain('"my title"');
  expect(label(mine)).not.toContain("leg");
  for (const option of ["pane-border-status", "pane-border-format", "main-pane-width"])
    expect(fx.tmux("show-options", "-w", "-q", "-v", "-t", fx.pane, option)).toBe("");
});

test("launching into a window from an earlier version brings its labels up to date", async () => {
  const { fx, panes, next } = await launched(1);
  const format = () => fx.tmux("show-options", "-w", "-v", "-t", panes[0]!, "pane-border-format");
  const now = format();
  fx.tmux("set-option", "-w", "-t", panes[0]!, "pane-border-format", "old");
  await next();
  expect(format()).toBe(now);
});
