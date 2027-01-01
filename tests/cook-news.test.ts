import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents } from "../src/events.ts";
import { renderEvent } from "../src/render.ts";
import { choice, launchedPane, project, start } from "./helpers/cook.ts";
import { closeAll, type Fixture, TEST_TIMEOUT, until } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

async function waitIn(fx: Fixture, pane: string) {
  const wait = fx.background(["wait"], { pane });
  const file = join(fx.repo, ".soyer", "wait.pid");
  await until(
    "the wait has started",
    () => existsSync(file) && readFileSync(file, "utf8").trim() === String(wait.pid),
  );
  return wait;
}

const last = (text: string) => text.trimEnd().split("\n").at(-1)!;
const news = (from: string, pane: string) =>
  `fix-it/1-work was started by the user with /soyer:cook in pane ${from}. It runs in pane ${pane}, ` +
  "and its goal is: Goal of fix/it. Next: nothing; the next wait will report on it";

test("elsewhere, Soyer's wait ends at once and tells it", async () => {
  const { fx, soyer } = await project();
  const { pane } = await fx.openCook();
  const wait = await waitIn(fx, soyer);
  const { stdout } = start(fx, pane, "fix it", choice("fix/it", "check: false"));
  const ended = Date.now();
  expect(last(stdout)).toBe("Soyer will hear of it now");
  const heard = await wait.done;
  expect(heard.at - ended).toBeLessThan(5000);
  expect(heard.stdout).toContain(news(pane, launchedPane(stdout)));
  expect(readEvents(fx.repo)).toEqual([]);
});

test("elsewhere without a wait, the news is kept until the next one", async () => {
  const { fx, soyer } = await project();
  const { pane } = await fx.openCook();
  const { stdout } = start(fx, pane, "fix it", choice("fix/it", "check: false"));
  expect(last(stdout)).toContain("Soyer has no wait running");
  const text = news(pane, launchedPane(stdout));
  for (let i = 0; i < 2; i++) expect(fx.cli(["status"], { pane: soyer }).stdout).toContain(text);
  expect(fx.cli(["wait"], { pane: soyer }).stdout).toContain(text);
  expect(fx.cli(["status"], { pane: soyer }).stdout).not.toContain(text);
});

test("in Soyer's pane, it is only told to start a wait if none runs", async () => {
  const { fx, soyer } = await project();
  const first = start(fx, soyer, "one", choice("fix/one", "check: false"));
  expect(last(first.stdout)).toContain("start a wait now, with run_in_background");
  const wait = await waitIn(fx, soyer);
  const second = start(fx, soyer, "two", choice("fix/two", "check: false"));
  expect(second.stdout).not.toContain("wait");
  expect(readEvents(fx.repo)).toEqual([]);
  process.kill(wait.pid);
  await wait.done;
});

test("the news still makes sense once the effort has left the plan", () => {
  const event = { kind: "started", effort: "gone", leg: "work", pane: "%9" } as const;
  expect(renderEvent({ ...event, detail: "in pane %5" }, null)).toBe(
    "gone/work was started by the user with /soyer:cook in pane %5. It runs in pane %9. " +
      "Next: nothing; the next wait will report on it",
  );
});
