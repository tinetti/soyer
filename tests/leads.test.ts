import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Effort } from "../src/contract.ts";
import { readEvents, writeEvent } from "../src/events.ts";
import { ASKING, COMMAND } from "../src/render.ts";
import {
  becomeSoyer,
  type Background,
  closeAll,
  createFixture,
  effort,
  type Fixture,
  leg,
  openOrchestrator,
  TEST_TIMEOUT,
  told,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

/** A project with a live orchestrator. */
async function project(...efforts: Effort[]) {
  const fx = createFixture();
  fx.writeContract({ efforts });
  const soyer = (await openOrchestrator(fx)).pane;
  let cooks = 0;
  /** Runs start or launch as Soyer, or as the cook in another pane. Returns the new cook's pane. */
  const launch = async (args: string[], from?: string) => {
    const before = new Set((await fx.workers(cooks)).map((cook) => `${cook.pane} ${cook.args[1]}`));
    const result = from ? await fx.inside(from, args) : fx.cli(args, { pane: soyer });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const now = await fx.workers(++cooks);
    return now.find((cook) => !before.has(`${cook.pane} ${cook.args[1]}`))!;
  };
  const refused = (args: string[], pane = soyer) => {
    const { code, stdout, stderr } = fx.cli(args, { pane });
    expect({ args, code, stdout }).toEqual({ args, code: 1, stdout: "" });
    return stderr;
  };
  return { fx, soyer, launch, refused };
}

/** The same, with a lead on each effort that has had its first prompt. */
async function led(...efforts: Effort[]) {
  const made = await project(...efforts);
  const leads: Record<string, string> = {};
  for (const { id } of efforts) leads[id] = (await made.launch(["start", id, "--lead"])).pane;
  await Promise.all(Object.values(leads).map((lead) => begin(made.fx, lead)));
  return { ...made, leads };
}

async function begin(fx: Fixture, pane: string) {
  await fx.fire(pane, "SessionStart", { source: "startup" });
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
}

const pass = (fx: Fixture, id: string, legId = "plan") =>
  writeFileSync(join(fx.repo, ".worktrees", id, `${legId}.done`), "");
const pidFile = (fx: Fixture, id?: string) =>
  join(fx.repo, ".soyer", id ? `wait-${id}.pid` : "wait.pid");
/** Starts the wait of Soyer, or of an effort's lead. */
async function waitIn(fx: Fixture, pane: string, id?: string): Promise<Background> {
  const wait = fx.background(["wait"], { pane });
  const file = pidFile(fx, id);
  await until("the wait has started", () => {
    return existsSync(file) && readFileSync(file, "utf8").trim() === String(wait.pid);
  });
  return wait;
}
const events = (fx: Fixture) => readEvents(fx.repo).map(({ event }) => event);
const state = (fx: Fixture, pane: string) => fx.option(pane, "@soyer_state");
const reaches = (fx: Fixture, pane: string, wanted: string) =>
  until(`${pane} is ${wanted}`, () => state(fx, pane) === wanted);
function label(fx: Fixture, pane: string): string {
  const format = fx.tmux("show-options", "-w", "-v", "-t", pane, "pane-border-format");
  return fx
    .tmux("display-message", "-p", "-t", pane, format)
    .replaceAll(/#\[[^\]]*\]/g, "")
    .trim();
}
const ids = (fx: Fixture, pane: string) => fx.geometry(pane).map(({ id }) => id);
/** The lines of status about one effort. */
function status(fx: Fixture, id: string, pane: string): string {
  const { code, stdout } = fx.cli(["status"], { pane });
  expect(code).toBe(0);
  return stdout.split("\n- ").find((part) => part.startsWith(`${id}:`))!;
}

describe("launching", () => {
  test("an effort starts with a lead instead of its first leg, or without one", async () => {
    const { fx, soyer, launch } = await project(effort("feat/a"), effort("feat/b"));
    fx.cli(["apply"], {
      pane: soyer,
      input: JSON.stringify({
        decisions: [
          { decision: "Use sqlite", why: "It is there", effort: "feat-a" },
          { decision: "Skip the docs", why: "Later", effort: "feat-b" },
        ],
      }),
    });
    const lead = await launch(["start", "feat-a", "--lead"]);
    expect(lead).toMatchObject({
      ...{ cwd: join(fx.repo, ".worktrees", "feat-a"), root: fx.repo, effort: "feat-a" },
      ...{ leg: "", lead: "1", nesting: "unsetunset" },
    });
    expect(lead.args.slice(0, 2)).toEqual(["--name", "feat-a/lead"]);
    const brief = lead.args.at(-1)!;
    for (const text of [
      ...["You are the lead cook", "Goal of feat/a", "1. plan: The plan leg", "test -f build.done"],
      ...["Use sqlite", `${COMMAND} launch feat-a\n`, `${COMMAND} wait\n`, `${COMMAND} status\n`],
      ...[
        "Do not do a leg yourself",
        "never merge a PR",
        "When every leg is done, say so and stop",
      ],
    ])
      expect(brief).toContain(text);
    expect(brief).not.toContain("Skip the docs");
    for (const [name, value] of Object.entries({
      ...{ role: "lead", root: fx.repo, effort: "feat-a", leg: "", attempt: "1" },
      ...{ state: "starting", settling: "", reported: "" },
    }))
      expect([name, fx.option(lead.pane, `@soyer_${name}`)]).toEqual([name, value]);
    expect(fx.geometry(lead.pane)).toMatchObject([{ id: lead.pane, left: 0, width: 200 }]);
    expect(fx.tmux("display-message", "-p", "-t", lead.pane, "#{window_name}")).toBe("feat-a");
    expect(label(fx, lead.pane)).toBe("lead · starting");

    const plain = await launch(["start", "feat-b"]);
    expect(plain).toMatchObject({ leg: "plan", lead: "" });
    expect(fx.option(plain.pane, "@soyer_role")).toBe("");
    expect(status(fx, "feat-b", soyer)).not.toContain("Lead");
  });

  test("the effort comes first, and nothing else may follow it than --lead", async () => {
    const { fx, refused } = await project(effort("feat/a"));
    for (const command of ["start", "launch"])
      for (const args of [
        ["--lead", "feat-a"],
        ["feat-a", "--leader"],
        ["feat-a", "--lead", "x"],
        [],
      ])
        expect(refused([command, ...args])).toContain(`usage: ${command} <effort> [--lead]`);
    expect(refused(["finish", "feat-a", "--lead"])).toContain("usage: finish <effort>");
    expect(existsSync(join(fx.repo, ".worktrees"))).toBe(false);
  });

  test("while the lead is live, only it launches legs, and only those of its effort", async () => {
    const [a, b] = [effort("feat/a"), effort("feat/b")];
    const { fx, soyer, launch, refused } = await project(a, b, effort("feat/c"));
    const lead = (await launch(["start", "feat-a", "--lead"])).pane;
    const unled = (await launch(["start", "feat-b"])).pane;
    const byHand = (await fx.openCook()).pane;
    for (const pane of [soyer, unled, byHand]) {
      expect(refused(["launch", "feat-a"], pane)).toContain(`the lead in pane ${lead} runs feat-a`);
      expect(refused(["launch", "feat-a", "--lead"], pane)).toContain(`has a lead in pane ${lead}`);
    }
    expect(refused(["start", "feat-a", "--lead"])).toContain("launch feat-a --lead");
    expect(refused(["start", "feat-a"])).toContain("already started");

    const contract = readFileSync(fx.contractPath, "utf8");
    for (const args of [
      ...[
        ["launch", "feat-b"],
        ["launch", "feat-a", "--lead"],
        ["launch", "feat-b", "--lead"],
      ],
      ...[["start", "feat-c"], ["start", "feat-c", "--lead"], ["finish", "feat-a"], ["apply"]],
    ]) {
      const { code, stderr } = await fx.inside(lead, args);
      expect([args, code]).toEqual([args, 1]);
      expect(stderr).toContain(`Ask the user to do this in Soyer's pane, ${soyer}`);
    }
    expect(readFileSync(fx.contractPath, "utf8")).toBe(contract);
    expect(existsSync(join(fx.repo, ".worktrees", "feat-c"))).toBe(false);

    // From the lead's own shell, whose variables must not reach the leg.
    const first = await launch(["launch", "feat-a"], lead);
    expect(first).toMatchObject({ effort: "feat-a", leg: "plan", lead: "" });
    expect(fx.option(first.pane, "@soyer_role")).toBe("");
    // The lead is no obstacle, but a live leg is.
    const again = await fx.inside(lead, ["launch", "feat-a"]);
    expect(again.stderr).toContain(`plan already has a live cook in pane ${first.pane}`);

    fx.tag(first.pane, { state: "done" });
    for (const { id } of a.legs) pass(fx, "feat-a", id);
    expect((await fx.inside(lead, ["launch", "feat-a"])).stderr).toContain("every leg");
    fx.setPr("feat/a", "MERGED");
    expect((await fx.inside(lead, ["launch", "feat-a"])).stderr).toContain("its PR is merged");
  });

  test("an effort gets a lead later, or another one once it exited, or goes on without", async () => {
    const { fx, soyer, launch, refused } = await project(effort("feat/a"), effort("feat/b"));
    const working = (await launch(["start", "feat-a"])).pane;
    await begin(fx, working);
    // A cook that is busy with a leg is no obstacle.
    const lead = await launch(["launch", "feat-a", "--lead"]);
    expect(lead).toMatchObject({ lead: "1", leg: "" });
    expect(ids(fx, lead.pane)).toEqual([working, lead.pane]);
    await begin(fx, lead.pane);
    await fx.quit(lead.pane);
    expect(label(fx, lead.pane)).toBe("✗ lead · exited");
    expect(status(fx, "feat-a", soyer)).toContain(
      "with launch feat-a --lead; or go on without one",
    );
    const second = await launch(["launch", "feat-a", "--lead"]);
    expect(second.pane).toBe(lead.pane);
    expect(second.args[1]).toBe("feat-a/lead.2");
    expect(label(fx, lead.pane)).toBe("lead · starting");
    expect(ids(fx, lead.pane)).toEqual([working, lead.pane]);

    await fx.quit(lead.pane);
    fx.tag(working, { state: "done" });
    pass(fx, "feat-a");
    const build = await launch(["launch", "feat-a"]);
    expect(build.leg).toBe("build");
    expect(ids(fx, lead.pane)).toEqual([build.pane, lead.pane, working]);

    expect(refused(["launch", "feat-b", "--lead"])).toContain("Use start feat-b --lead");
    pass(fx, "feat-a", "build");
    expect(refused(["launch", "feat-a", "--lead"])).toContain("every leg of feat-a is done");
  });

  test("a lost worktree is recreated, but no second cook runs beside a live lead", async () => {
    const { fx, launch, refused } = await project(effort("feat/a"));
    const lead = (await launch(["start", "feat-a", "--lead"])).pane;
    const worktree = join(fx.repo, ".worktrees", "feat-a");
    fx.git(["worktree", "remove", worktree]);
    expect(status(fx, "feat-a", fx.pane)).toContain(`close pane ${lead}`);
    expect(refused(["start", "feat-a"])).toContain(`the lead in pane ${lead} runs feat-a`);
    expect(existsSync(worktree)).toBe(true);
    fx.git(["worktree", "remove", worktree]);
    fx.tmux("kill-pane", "-t", lead);
    expect(await launch(["start", "feat-a", "--lead"])).toMatchObject({ lead: "1", cwd: worktree });
  });

  test("the approval is asked for in the lead's session, or denied where nobody is asked", async () => {
    const { fx, leads } = await led(effort("feat/a"));
    const ask = async (mode: string) => {
      const { stdout } = await fx.fire(leads["feat-a"]!, "PreToolUse", {
        ...{ tool_name: "Bash", tool_input: { command: `${COMMAND} launch feat-a` } },
        permission_mode: mode,
        cwd: join(fx.repo, ".worktrees", "feat-a"),
      });
      return JSON.parse(stdout).hookSpecificOutput;
    };
    expect(await ask("auto")).toMatchObject({
      permissionDecision: "ask",
      permissionDecisionReason: "Launch a cook on the current leg of feat-a?",
    });
    expect((await ask("bypassPermissions")).permissionDecision).toBe("deny");
  });
});

describe("the lead's states", () => {
  test("a turn that ends is done, idle or needs attention", async () => {
    const names = ["feat/done", "feat/done2", "feat/idle", "feat/late", "feat/stuck", "feat/gone"];
    const { fx, soyer, leads } = await led(...names.map((name) => effort(name, [leg("plan")])));
    for (const lead of Object.values(leads)) expect(label(fx, lead)).toBe("lead · working");
    const pane = (name: string) => leads[`feat-${name}`]!;
    pass(fx, "feat-done");
    pass(fx, "feat-done2");
    const waits = await Promise.all(
      ["done2", "idle"].map((name) => waitIn(fx, pane(name), `feat-${name}`)),
    );
    await Promise.all(
      Object.values(leads).map((lead) =>
        fx.fire(lead, lead === pane("stuck") ? "StopFailure" : "Stop"),
      ),
    );
    // One wait is still starting when the turn ends, and one lead goes on before the result.
    await fx.fire(pane("gone"), "UserPromptSubmit", { prompt: "wait" });
    await waitIn(fx, pane("late"), "feat-late");
    await Promise.all([
      ...[reaches(fx, pane("done"), "done"), reaches(fx, pane("done2"), "done")],
      ...[reaches(fx, pane("idle"), "idle"), reaches(fx, pane("late"), "idle")],
      reaches(fx, pane("stuck"), "attention"),
    ]);
    await until("there are three events", () => events(fx).length === 3);
    await Bun.sleep(500);
    expect(state(fx, pane("gone"))).toBe("working");
    expect(label(fx, pane("done"))).toBe("✓ lead · every leg done");
    expect(label(fx, pane("idle"))).toBe("lead · waiting for its legs");
    expect(label(fx, pane("stuck"))).toBe("! lead · needs attention");
    expect(
      events(fx)
        .map(({ kind, effort, leg, lead }) => [effort, kind, leg, lead])
        .sort(),
    ).toEqual([
      ["feat-done", "done", "", true],
      ["feat-done2", "done", "", true],
      ["feat-stuck", "needs-attention", "", true],
    ]);

    expect(status(fx, "feat-idle", soyer)).toContain("Next: nothing; the lead");
    expect(status(fx, "feat-gone", soyer)).toContain("Next: nothing; the lead");
    expect(status(fx, "feat-stuck", soyer)).toContain(`Next: look at pane ${pane("stuck")}`);
    expect(status(fx, "feat-done", soyer)).toContain("every leg is done; propose opening a PR");
    // The lead gets its own next step.
    expect(status(fx, "feat-idle", pane("idle"))).toContain("propose launching leg 1 (plan)");
    expect(status(fx, "feat-done", pane("done"))).toContain("tell the user so, and stop");

    const news = fx.cli(["wait"], { pane: soyer }).stdout;
    expect(news).toContain("feat-done/lead is done: every leg of the effort is done.");
    expect(news).toMatch(/feat-stuck\/lead needs attention: .*no wait running/);
    // Once the plan has gone on, the lead has to be told.
    rmSync(join(fx.repo, ".worktrees", "feat-done", "plan.done"));
    expect(status(fx, "feat-done", soyer)).toContain(`prompt the lead in pane ${pane("done")}`);
    for (const wait of waits) process.kill(wait.pid);
  });

  test("questions are news for Soyer, and work is not", async () => {
    const { fx, soyer, leads } = await led(effort("feat/a"));
    const lead = leads["feat-a"]!;
    expect(events(fx)).toEqual([]);
    for (const [event, input] of [
      ["PermissionRequest", { tool_name: "Bash" }],
      ["PreToolUse", { tool_name: "AskUserQuestion" }],
    ] as const) {
      await fx.fire(lead, event, input);
      expect(label(fx, lead)).toBe("! lead · needs attention");
      expect(events(fx)).toMatchObject([{ kind: "waiting", effort: "feat-a", lead: true }]);
      const news = fx.cli(["wait"], { pane: soyer }).stdout;
      expect(news).toContain("feat-a/lead is waiting for an answer");
      expect(news).toContain(lead);
      await fx.fire(lead, "PostToolUse", { tool_name: "Bash" });
      expect(label(fx, lead)).toBe("lead · working");
      expect(events(fx)).toEqual([]);
    }
    fx.tag(lead, { state: "idle" });
    await fx.fire(lead, "PostToolUse", { tool_name: "Bash" });
    expect(state(fx, lead)).toBe("working");
  });

  test("an effort that cannot be worked out needs attention, even with a wait", async () => {
    const { fx, leads } = await led(effort("feat/a"));
    const lead = leads["feat-a"]!;
    await waitIn(fx, lead, "feat-a");
    writeFileSync(fx.contractPath, "{nope");
    await fx.fire(lead, "Stop");
    await reaches(fx, lead, "attention");
    await until("there is an event", () => events(fx).length === 1);
    expect(events(fx)[0]!.detail).toContain("not valid JSON");
    // It is still briefed, as far as possible.
    const text = told(await fx.fire(lead, "SessionStart", { source: "clear" }))!;
    expect(text).toContain("You are the lead cook of the effort feat-a");
    expect(text).toContain("not valid JSON");
  });
});

describe("who hears an event", () => {
  test("a led effort's legs are the lead's news, whatever happens to them", async () => {
    const names = ["asks", "fails", "exits", "done"] as const;
    const { fx, soyer, launch, leads } = await led(...names.map((name) => effort(name)));
    const legs: Record<string, string> = {};
    for (const name of names) legs[name] = (await launch(["launch", name], leads[name])).pane;
    await Promise.all(names.map((name) => begin(fx, legs[name]!)));
    const soyers = await waitIn(fx, soyer);
    const waits = await Promise.all(names.map((name) => waitIn(fx, leads[name]!, name)));
    expect(fx.cli(["wait"], { pane: leads.asks }).stdout).toContain(
      "already waiting for this effort",
    );

    pass(fx, "done");
    await Promise.all([
      fx.fire(legs.asks!, "PermissionRequest", { tool_name: "Bash" }),
      ...[fx.fire(legs.fails!, "Stop"), fx.quit(legs.exits!), fx.fire(legs.done!, "Stop")],
    ]);
    const outputs = await Promise.all(waits.map((wait) => wait.done));
    for (const [index, news] of [
      "asks/1-plan is waiting for an answer",
      "fails/1-plan needs attention",
      "exits/1-plan exited",
      "done/1-plan is done. Next: propose leg 2 (build)",
    ].entries()) {
      const { code, stdout } = outputs[index]!;
      expect(code).toBe(0);
      // Its own news, and no more than that.
      expect(stdout.trimEnd().split("\n")).toEqual([
        expect.stringContaining(news),
        "Then start another wait, unless every leg is done.",
      ]);
      expect(existsSync(pidFile(fx, names[index]))).toBe(false);
    }
    expect(readFileSync(pidFile(fx), "utf8").trim()).toBe(String(soyers.pid));

    // Of two events at once, each wait takes its own.
    const other = await waitIn(fx, leads.asks!, "asks");
    await fx.fire(legs.asks!, "PostToolUse", { tool_name: "Bash" });
    await Promise.all([
      fx.fire(leads.done!, "PermissionRequest", { tool_name: "Bash" }),
      fx.fire(legs.asks!, "PermissionRequest", { tool_name: "Bash" }),
    ]);
    const [toSoyer, toLead] = await Promise.all([soyers.done, other.done]);
    expect(toSoyer.stdout).toContain("done/lead is waiting");
    expect(toSoyer.stdout).not.toContain("asks");
    expect(toLead.stdout).toContain("asks/1-plan is waiting");
    expect(toLead.stdout).not.toContain("done/");
    expect(readdirSync(join(fx.repo, ".soyer", "events"))).toEqual([]);
  });

  test("an unled effort beside a led one is still Soyer's", async () => {
    const { fx, soyer, launch } = await project(effort("feat/a"), effort("feat/b"));
    const lead = (await launch(["start", "feat-a", "--lead"])).pane;
    await begin(fx, lead);
    const plain = (await launch(["start", "feat-b"])).pane;
    await begin(fx, plain);
    const [soyers, leads] = [await waitIn(fx, soyer), await waitIn(fx, lead, "feat-a")];
    pass(fx, "feat-b");
    await fx.fire(plain, "Stop");
    const { stdout } = await soyers.done;
    expect(stdout).toContain("feat-b/1-plan is done.");
    expect(stdout).toContain("Then start another wait.");
    expect(readFileSync(pidFile(fx, "feat-a"), "utf8").trim()).toBe(String(leads.pid));
  });

  test("a lead's unread news goes to Soyer when it exits, and back when it is relaunched", async () => {
    const { fx, soyer, launch, leads } = await led(effort("feat/a"));
    const lead = leads["feat-a"]!;
    const leg = (await launch(["launch", "feat-a"], lead)).pane;
    await begin(fx, leg);
    pass(fx, "feat-a");
    await fx.fire(leg, "Stop");
    await until("there is an event", () => events(fx).length === 1);
    // An event in the form of version one, which knew no leads.
    writeEvent(fx.repo, { kind: "waiting", effort: "gone", leg: "plan", pane: "%99" });
    const all = fx.cli(["status"], { pane: soyer }).stdout;
    expect(all).toContain(`- for the lead in pane ${lead}: feat-a/1-plan is done.`);
    expect(all).toContain("- for Soyer: gone/plan is waiting");
    const wait = await waitIn(fx, lead, "feat-a");
    process.kill(wait.pid, "SIGKILL");
    await wait.done;
    writeEvent(fx.repo, { kind: "still-checking", effort: "feat-a", leg: "plan", pane: leg });

    expect(fx.cli(["wait"], { pane: soyer }).stdout).not.toContain("feat-a/1-plan");
    await fx.quit(lead);
    const news = fx.cli(["wait"], { pane: soyer }).stdout;
    expect(news).toContain("feat-a/lead exited before its effort was done.");
    expect(news).toContain("with launch feat-a --lead, or going on without a lead");
    expect(news).toContain("feat-a/1-plan");

    // Soyer runs the effort now, until there is a lead again.
    writeEvent(fx.repo, { kind: "done", effort: "feat-a", leg: "plan", pane: leg });
    await launch(["launch", "feat-a", "--lead"]);
    const soyers = await waitIn(fx, soyer);
    expect((await fx.background(["wait"], { pane: lead }).done).stdout).toContain(
      "feat-a/1-plan is done.",
    );
    expect(readFileSync(pidFile(fx), "utf8").trim()).toBe(String(soyers.pid));
    expect(events(fx)).toEqual([]);
  });

  test("a lead's wait ends with the lead, needs no orchestrator, and is not one for a relaunch", async () => {
    const { fx, soyer, leads } = await led(effort("feat/a"));
    const lead = leads["feat-a"]!;
    fx.tmux("kill-pane", "-t", soyer);
    const wait = await waitIn(fx, lead, "feat-a");
    // A new session of the lead must start its own.
    await fx.fire(lead, "SessionStart", { source: "resume" });
    expect((await wait.done).stdout).toContain("newer wait or session");
    const next = await waitIn(fx, lead, "feat-a");
    await fx.quit(lead);
    expect((await next.done).stdout).toContain("this lead cook has exited");
    expect(existsSync(pidFile(fx, "feat-a"))).toBe(false);
  });

  test("a lead that never starts, or whose result never came, is reported to Soyer", async () => {
    const { fx, soyer, launch } = await project(effort("feat/a"), effort("feat/b"));
    const stuck = (await launch(["start", "feat-a", "--lead"])).pane;
    const overdue = (await launch(["start", "feat-b", "--lead"])).pane;
    await begin(fx, overdue);
    fx.tag(stuck, { started_at: "1" });
    fx.tag(overdue, { state: "working", settling: "1" });
    const news = fx.cli(["wait"], { pane: soyer }).stdout;
    expect(news).toContain("feat-a/lead has not started.");
    expect(news).toContain("feat-b/lead needs attention");
    expect(state(fx, overdue)).toBe("attention");
  });
});

test("the lead is briefed again after clear, compact and resume, with what is live", async () => {
  const { fx, soyer, launch, leads } = await led(effort("feat/a"), effort("feat/b"));
  const lead = leads["feat-a"]!;
  const leg = (await launch(["launch", "feat-a"], lead)).pane;
  await begin(fx, leg);
  writeEvent(fx.repo, { kind: "still-checking", effort: "feat-a", leg: "plan", pane: leg });
  writeEvent(fx.repo, { kind: "still-checking", effort: "feat-b", leg: "plan", pane: "%99" });
  const brief = async (source: string, input = {}) =>
    told(await fx.fire(lead, "SessionStart", { source, ...input }));
  for (const source of ["clear", "compact", "resume"]) {
    const text = (await brief(source))!;
    expect(text).toContain("You are the lead cook of one effort");
    expect(text).toContain("Never just wait for a cook");
    expect(text).toContain(ASKING);
    expect(text).toContain("leg 1 of 2, plan (The plan leg)");
    expect(text).toContain(`cook ${leg} is working`);
    expect(text).toContain("start a wait now");
    expect(text).toContain("feat-a/1-plan has stopped");
    expect(text).not.toContain("feat-b");
    // Its place, which must not take the job away from it.
    expect(text).toContain(`in pane ${soyer} `);
    expect(text).toContain("You are a lead cook: Soyer > feat-a > lead.");
    expect(text).not.toContain("Do only your leg");
    expect(text).not.toContain("Do not start, launch");
  }
  // The prompt has the brief already.
  expect(await brief("startup")).not.toContain("You are the lead cook of one effort");
  expect(await brief("clear", { agent_id: "a1" })).toBeNull();
  for (const { file } of readEvents(fx.repo)) rmSync(file);
  await waitIn(fx, lead, "feat-a");
  expect(await brief("clear")).toContain("a wait is already running");
  const nested = await fx.nest(lead, "inner");
  expect(told(await fx.fire(nested.pane, "SessionStart", { source: "resume" }))).toBeNull();
  expect(existsSync(pidFile(fx, "feat-a"))).toBe(true);
  // A leg cook is told who leads it.
  const place = told(await fx.fire(leg, "SessionStart", { source: "clear" }));
  expect(place).toContain(`Soyer > feat-a > lead in pane ${lead} > leg 1, plan.`);
});

test("a takeover leaves leads and their waits alone, and tells them", async () => {
  const { fx, leads, soyer } = await led(effort("feat/a"));
  const lead = leads["feat-a"]!;
  const wait = await waitIn(fx, lead, "feat-a");
  const next = (await fx.openCook()).pane;
  await fx.fire(next, "SessionStart", { source: "startup" });
  expect(becomeSoyer(fx, { pane: next })).toMatchObject({ code: 0 });
  expect(fx.tmux("display-message", "-p", "-t", soyer, "#{pane_dead}")).toBe("1");
  expect(fx.option(lead, "@soyer_role")).toBe("lead");
  const text = told(await fx.fire(lead, "PostToolUse", { tool_name: "Bash" }))!;
  expect(text).toContain(`in pane ${next} `);
  expect(text).toContain("Go on running feat-a");
  expect(readFileSync(pidFile(fx, "feat-a"), "utf8").trim()).toBe(String(wait.pid));
  // A lead is a cook that Soyer launched, so it cannot take over itself.
  const refused = await fx.inside(lead, ["orchestrator"]);
  expect(refused).toMatchObject({ code: 1, stdout: "" });
});

test("the lead is above the finished legs, after each launch and after organize", async () => {
  const legs = ["one", "two", "three"].map((id) => leg(id));
  const { fx, soyer, launch, leads } = await led(effort("feat/a", legs));
  const lead = leads["feat-a"]!;
  const panes: string[] = [];
  const focus = () => fx.geometry(lead).find(({ active }) => active)!.id;
  const zoomed = () => fx.tmux("display-message", "-p", "-t", lead, "#{window_zoomed_flag}");
  fx.tmux("select-window", "-t", lead);
  for (const { id } of legs) {
    if (panes.length === 2) fx.tmux("resize-pane", "-Z", "-t", lead);
    panes.unshift((await launch(["launch", "feat-a"], lead)).pane);
    expect(focus()).toBe(lead);
    expect(zoomed()).toBe(panes.length === 3 ? "1" : "0");
    if (panes.length === 3) fx.tmux("resize-pane", "-Z", "-t", lead);
    const [main, ...stack] = fx.geometry(lead);
    expect([main!, ...stack].map((pane) => pane.id)).toEqual([panes[0]!, lead, ...panes.slice(1)]);
    expect(main!.width / 200).toBeGreaterThan(0.6);
    expect(new Set(stack.map(({ left }) => left))).toEqual(new Set([main!.width + 1]));
    expect(stack.map(({ top }) => top)).toEqual(stack.map(({ top }) => top).sort((a, b) => a - b));
    pass(fx, "feat-a", id);
    fx.tag(panes[0]!, { state: "done" });
  }
  const inPlace = fx.layouts();
  expect(fx.cli(["organize"], { pane: soyer }).stdout).toStartWith(
    "Everything is already in place",
  );
  expect(fx.layouts()).toEqual(inPlace);
  for (const pane of [lead, ...panes.slice(1)]) fx.tmux("break-pane", "-d", "-s", pane);
  expect(fx.cli(["organize"], { pane: soyer }).code).toBe(0);
  expect(ids(fx, lead)).toEqual([panes[0]!, lead, ...panes.slice(1)]);
});

test("finish stops while the lead is busy, and closes it with the rest", async () => {
  const efforts = ["feat/a", "feat/b", "feat/c"].map((name) => effort(name));
  const { fx, soyer, leads, launch, refused } = await led(...efforts);
  const lead = leads["feat-a"]!;
  const leg = (await launch(["launch", "feat-a"], lead)).pane;
  fx.tag(leg, { state: "done" });
  for (const busy of ["starting", "working", "attention"]) {
    fx.tag(lead, { state: busy });
    expect(refused(["finish", "feat-a"])).toContain(`the lead in pane ${lead} is ${busy}`);
  }
  const wait = await waitIn(fx, lead, "feat-a");
  fx.tag(lead, { state: "idle" });
  expect(fx.cli(["finish", "feat-a"], { pane: soyer }).stdout).toContain("Closed 2 panes");
  expect(existsSync(pidFile(fx, "feat-a"))).toBe(false);
  await wait.done;
  fx.tag(leads["feat-b"]!, { state: "done" });
  await fx.quit(leads["feat-c"]!);
  // A lead that is left over after the merge is cleaned up too.
  fx.setPr("feat/c", "MERGED");
  expect(status(fx, "feat-c", soyer)).toContain("finish feat-c");
  for (const id of ["feat-b", "feat-c"])
    expect(fx.cli(["finish", id], { pane: soyer }).stdout).toContain("Closed 1 pane");
});

test("Soyer is told to offer a lead, and how to launch one", async () => {
  const { fx, soyer } = await project(effort("feat/a"));
  const text = told(await fx.fire(soyer, "SessionStart", { source: "clear" }))!;
  expect(text).toContain("more than one leg, offer a lead and say why");
  expect(text).toContain(`${COMMAND} start <effort> --lead`);
  expect(text).toContain(`${COMMAND} launch <effort> --lead`);
});
