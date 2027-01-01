import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { boardCooks } from "../src/board.ts";
import { removeBoard, setUpBoard } from "../src/board-setup.ts";
import { quote } from "../src/render.ts";
import { listPanes } from "../src/tmux.ts";
import {
  alive,
  type Client,
  closeAll,
  createFixture,
  type Fixture,
  openOrchestrator,
  PLUGIN_ROOT,
  TEST_TIMEOUT,
  until,
} from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const COUNT = "need you · ";

const shows = (client: Client, text: string) =>
  until(`the status line shows ${text}`, () => client.statusLine().includes(text), 5000);

/** A session's own options, without what it inherits. */
const own = (fx: Fixture, session = "0") =>
  fx
    .tmux("show-options", "-t", `=${session}:`)
    .split("\n")
    // tmux gives this to every session that is created with a size.
    .filter((line) => line !== "" && !line.startsWith("default-size "));
const option = (fx: Fixture, name: string, session = "0") =>
  fx.tmux("show-options", "-q", "-v", "-t", `=${session}:`, name);
const global = (fx: Fixture) => fx.tmux("show-options", "-g");
const set = (fx: Fixture, name: string, value: string, session = "0") =>
  fx.tmux("set-option", "-t", `=${session}:`, name, value);

test("a takeover adds the count after the status line that was there", async () => {
  const fx = createFixture();
  fx.newSession("two");
  const before = { global: global(fx), two: own(fx, "two") };
  const right = fx.tmux("show-options", "-g", "-v", "status-right");
  await openOrchestrator(fx);
  const client = fx.attachClient();
  await shows(client, COUNT);
  expect(option(fx, "status-right")).toStartWith(`${right} #(`);
  expect(option(fx, "status-right-length")).toBe("80");
  // The title and the date, which came first before.
  expect(client.statusLine()).toMatch(/\d\d:\d\d \d\d-\w+-\d\d 0 need you · 0 running\s*$/);
  const plain = fx.attachClient({ session: "two" });
  expect({ global: global(fx), two: own(fx, "two") }).toEqual(before);
  expect(plain.statusLine()).not.toContain(COUNT);
});

test("the count has room beside a status line that fills its own", async () => {
  const fx = createFixture();
  set(fx, "status-right", "x".repeat(50));
  set(fx, "status-right-length", "50");
  const before = own(fx);
  const { pane } = await openOrchestrator(fx);
  const client = fx.attachClient();
  await shows(client, `${"x".repeat(50)} 0 ${COUNT}0 running`);

  // Another session takes over, so this one gets its own back.
  const two = fx.newSession("two");
  const next = await openOrchestrator(fx, { session: "two" });
  expect(next.stdout).toContain(`in pane ${pane}`);
  expect(own(fx)).toEqual(before);
  await until("the count has gone", () => !client.statusLine().includes(COUNT), 5000);
  const other = fx.attachClient({ session: "two" });
  await shows(other, COUNT);
  expect(two).not.toBe(next.pane);
});

test("after a takeover in one session, its board leaves out the dead pane of the previous Soyer", async () => {
  const fx = createFixture();
  const old = await openOrchestrator(fx);
  const client = fx.attachClient();
  await shows(client, `0 ${COUNT}0 running`);
  const next = await openOrchestrator(fx);
  const look = (pane: string) =>
    fx.tmux("display-message", "-p", "-t", pane, "#{window_name} #{pane_dead}");
  expect([look(old.pane), look(next.pane)]).toEqual(["Previous Soyer 1", "Soyer 0"]);
  const session = fx.tmux("display-message", "-p", "-t", next.pane, "#{session_id}");
  expect(boardCooks(fx.repo, session, await listPanes(), Date.now() / 1000)).toEqual([]);

  // Seen from the dead pane's own window, the count still follows and the key still works.
  fx.tmux("select-window", "-t", old.pane);
  const cook = await fx.openCook();
  await fx.fire(cook.pane, "UserPromptSubmit", { prompt: "go" });
  await shows(client, `0 ${COUNT}1 running`);
  client.keys("C-b", "S");
  await showsOnScreen(client, "Soyer: demo");
  client.keys("q");
});

test("a takeover that still needs approval leaves the board where it is", async () => {
  const fx = createFixture();
  fx.newSession("two");
  const soyer = await openOrchestrator(fx);
  const [first, bound] = [own(fx), keyS(fx)];
  const next = await fx.openCook({ session: "two" });
  const asked = fx.cli(["orchestrator"], { pane: next.pane });
  expect(asked.stdout).toContain("This session is not Soyer yet");
  expect(own(fx)).toEqual(first);
  expect(keyS(fx)).toEqual(bound);
  expect(own(fx, "two").join()).not.toContain("@soyer_board");
  expect(alive(soyer.pid)).toBe(true);
});

test("repeating the setup adds nothing, and follows the user's config", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const first = own(fx);
  const again = fx.cli(["orchestrator"], { pane: soyer.pane });
  expect(again).toMatchObject({ code: 0, stderr: "" });
  expect(own(fx)).toEqual(first);
  await fx.fire(soyer.pane, "SessionStart", { source: "clear" });
  expect(own(fx)).toEqual(first);

  fx.tmux("set-option", "-g", "status-right", "mine");
  fx.tmux("set-option", "-g", "status-right-length", "60");
  fx.cli(["orchestrator"], { pane: soyer.pane });
  expect(option(fx, "status-right")).toStartWith("mine #(");
  expect(option(fx, "status-right-length")).toBe("100");

  // What the user gives this session meanwhile is theirs too.
  set(fx, "status-right", "now this");
  fx.cli(["orchestrator"], { pane: soyer.pane });
  expect(option(fx, "status-right")).toStartWith("now this #(");
  await removeBoard(fx.tmux("display-message", "-p", "-t", soyer.pane, "#{session_id}"));
  expect(own(fx)).toEqual(['status-right "now this"']);
});

test("another project that takes over the session takes over the status line", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  set(fx, "status-right", "");
  const before = own(fx);
  await openOrchestrator(fx);
  const client = fx.attachClient();
  const cook = await fx.openCook();
  await fx.fire(cook.pane, "UserPromptSubmit", { prompt: "go" });
  await shows(client, "0 need you · 1 running");
  await openOrchestrator(fx, { cwd: other });
  expect(option(fx, "@soyer_board_root")).toBe(other);
  expect(option(fx, "status-right").match(/#\(/g)).toHaveLength(1);
  await fx.fire(cook.pane, "Stop");
  await shows(client, "1 need you · 0 running");

  fx.newSession("two");
  await openOrchestrator(fx, { cwd: other, session: "two" });
  expect(own(fx)).toEqual(before);
});

test("a board whose Soyer lost its role without a takeover is taken away too", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  for (const name of ["role", "root", "orchestrator"])
    fx.tmux("set-option", "-p", "-u", "-t", soyer.pane, `@soyer_${name}`);
  expect(option(fx, "@soyer_board_root")).toBe(fx.repo);
  fx.newSession("two");
  await openOrchestrator(fx, { session: "two" });
  expect(own(fx)).toEqual([]);
  expect(option(fx, "@soyer_board_root", "two")).toBe(fx.repo);
});

test("the count stays when Soyer exits", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const client = fx.attachClient();
  await fx.order(soyer.pane, "exit 0");
  await until("Soyer has exited", () => !alive(soyer.pid));
  const { pane } = await fx.openCook();
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  await shows(client, "0 need you · 1 running");
});

test("two Soyers on one server each have their own count", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  await openOrchestrator(fx);
  fx.newSession("two");
  await openOrchestrator(fx, { cwd: other, session: "two" });
  const clients = [fx.attachClient(), fx.attachClient({ session: "two" })] as const;
  const { pane } = await fx.openCook({ session: "two" });
  await fx.fire(pane, "UserPromptSubmit", { prompt: "go" });
  await shows(clients[1], "0 need you · 1 running");
  await shows(clients[0], "0 need you · 0 running");
});

test("with the status line off nothing changes, and Soyer says so", async () => {
  const fx = createFixture();
  set(fx, "status", "off");
  const { stdout } = await openOrchestrator(fx);
  expect(stdout).toContain("the count of cooks cannot be seen");
  expect(own(fx)).toEqual(["status off"]);
});

test("a setup that fails is only a warning", async () => {
  const fx = createFixture();
  const warnings = await setUpBoard("%99", fx.repo);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("the count of cooks could not be added");
});

test("a count that cannot start says so, until Soyer's session starts again", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const client = fx.attachClient();
  await shows(client, COUNT);
  // As after an update, when the folder of the old version is gone.
  set(fx, "@soyer_board_command", "/gone/bun /gone/cli.ts");
  await shows(client, "Soyer: count stopped");
  const { stdout } = await fx.fire(soyer.pane, "SessionStart", { source: "clear" });
  expect(stdout).toContain("You are Soyer");
  await shows(client, COUNT);
});

test("the plugin's path may hold what tmux or a shell would expand", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const odd = join(fx.root, "a b%H#{session_name}#S'$HOME");
  symlinkSync(PLUGIN_ROOT, odd);
  const command = [process.execPath, join(odd, "src", "cli.ts")].map(quote).join(" ");
  set(fx, "@soyer_board_command", command);
  const client = fx.attachClient();
  await shows(client, COUNT);
});

const prefixKeys = (fx: Fixture) =>
  fx.tmux("list-keys", "-T", "prefix").split("\n").sort().filter(Boolean);
const keyS = (fx: Fixture) =>
  prefixKeys(fx).filter((line) => /^bind-key +-T prefix +S /.test(line));
const showsOnScreen = (client: Client, text: string) =>
  until(`the screen shows ${text}`, () => client.screen().includes(text), 5000);

test("a takeover binds prefix S and no other key, and only once", async () => {
  const fx = createFixture();
  const before = prefixKeys(fx);
  const soyer = await openOrchestrator(fx);
  expect(soyer.stdout).not.toContain("prefix S");
  const bound = prefixKeys(fx);
  expect(bound.filter((line) => !before.includes(line))).toEqual(keyS(fx));
  expect(keyS(fx)).toHaveLength(1);
  const again = fx.cli(["orchestrator"], { pane: soyer.pane });
  expect(again.stdout).not.toContain("prefix S");
  expect(prefixKeys(fx)).toEqual(bound);
});

test("a key that the user has bound stays theirs, and Soyer says how to use another", async () => {
  const fx = createFixture();
  fx.tmux("bind-key", "-T", "prefix", "S", "display-message mine");
  const before = prefixKeys(fx);
  const soyer = await openOrchestrator(fx);
  expect(soyer.stdout).toContain("prefix S");
  expect(soyer.stdout).toContain("tmux bind-key -T prefix B ");
  expect(prefixKeys(fx)).toEqual(before);
  const client = fx.attachClient();
  await shows(client, COUNT);

  // The command from the warning, as a user would paste it.
  const line = soyer.stdout.split("\n").find((text) => text.includes("tmux bind-key"))!;
  const command = line.slice(line.indexOf("tmux bind-key"));
  const run = fx.exec(["sh", "-c", command]);
  expect(run).toMatchObject({ code: 0, stderr: "" });
  const bound = prefixKeys(fx);
  // The same in a config file.
  fx.tmux("unbind-key", "B");
  const config = join(fx.root, "tmux.conf");
  writeFileSync(config, `${command.slice("tmux ".length)}\n`);
  fx.tmux("source-file", config);
  expect(prefixKeys(fx)).toEqual(bound);
  client.keys("C-b", "B");
  await showsOnScreen(client, "Soyer: demo");
  client.keys("q");
  const again = fx.cli(["orchestrator"], { pane: soyer.pane });
  expect(again.stdout).not.toContain("prefix S");
});

test("the key stays when a board is removed, and then only says that Soyer is not here", async () => {
  const fx = createFixture();
  const soyer = await openOrchestrator(fx);
  const bound = keyS(fx);
  await removeBoard(fx.tmux("display-message", "-p", "-t", soyer.pane, "#{session_id}"));
  expect(keyS(fx)).toEqual(bound);
  const client = fx.attachClient();
  client.keys("C-b", "S");
  await shows(client, "Soyer is not running in this tmux session");
  expect(client.screen()).not.toContain("Soyer: demo");
});

test("one key opens the popup of whichever Soyer is in the session", async () => {
  const fx = createFixture();
  const other = fx.addRepo("other");
  await openOrchestrator(fx);
  const bound = keyS(fx);
  fx.newSession("two");
  const { stdout } = await openOrchestrator(fx, { cwd: other, session: "two" });
  expect(stdout).not.toContain("prefix S");
  expect(keyS(fx)).toEqual(bound);
  const clients = [fx.attachClient(), fx.attachClient({ session: "two" })] as const;
  for (const client of clients) client.keys("C-b", "S");
  await showsOnScreen(clients[0], "Soyer: demo");
  await showsOnScreen(clients[1], "Soyer: other");
});

test("the popup opens from a path that tmux or a shell would expand", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  const odd = join(fx.root, "a b%H#{session_name}#S'$HOME\"`x");
  symlinkSync(PLUGIN_ROOT, odd);
  const command = [process.execPath, join(odd, "src", "cli.ts")].map(quote).join(" ");
  set(fx, "@soyer_board_command", command);
  const client = fx.attachClient();
  client.keys("C-b", "S");
  await showsOnScreen(client, "Soyer: demo");
});

test("a popup that cannot start says why, and leaves the pane as it was", async () => {
  const fx = createFixture();
  await openOrchestrator(fx);
  set(fx, "@soyer_board_command", "/gone/bun /gone/cli.ts");
  const client = fx.attachClient();
  client.keys("C-b", "S");
  await showsOnScreen(client, "/gone/bun");
  client.keys("Escape");
  await until("the popup has closed", () => !client.screen().includes("/gone/bun"), 5000);
  await Bun.sleep(300);
  expect(client.screen()).not.toContain("display-popup");
});
