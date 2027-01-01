import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Contract, Effort, Leg } from "../../src/contract.ts";

export const PLUGIN_ROOT = dirname(dirname(import.meta.dir));
export const TEST_TIMEOUT = 30_000;
/** How the shipped commands start the CLI. */
export const CLI = [
  "bun",
  `--config=${join(PLUGIN_ROOT, "bunfig.toml")}`,
  `--tsconfig-override=${join(PLUGIN_ROOT, "tsconfig.json")}`,
  join(PLUGIN_ROOT, "src", "cli.ts"),
];

// The suite may itself run inside tmux. Nothing here may ever reach that server.
delete process.env.TMUX;
delete process.env.TMUX_PANE;

const GH_STUB = `#!/bin/sh
stub="$(dirname "$0")/../stub"
if [ -f "$stub/gh-fails" ]; then cat "$stub/gh-fails" >&2; exit 1; fi
case "$1 $2" in
  "auth status") exit 0 ;;
  "pr list")
    while [ $# -gt 0 ]; do [ "$1" = --head ] && head="$2"; shift; done
    file="$stub/pr-$(printf %s "$head" | tr / -).json"
    if [ -f "$file" ]; then cat "$file"; else echo "[]"; fi ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
`;

// Records where and how it was started, separated by NULs because briefs have several lines.
// Then it runs, in its own pane, whatever fire() and quit() tell it to.
const CLAUDE_STUB = `#!/bin/sh
stub="$(dirname "$0")/../stub"
record="$stub/worker-\${TMUX_PANE#%}-$$"
printf '%s\\0' "$PWD" "$TMUX_PANE" "\${CLAUDECODE-unset}\${CLAUDE_CODE_CHILD_SESSION-unset}" \\
  "$SOYER_ROOT" "$SOYER_EFFORT" "$SOYER_LEG" "$@" > "$record.tmp"
mv "$record.tmp" "$record"
[ -f "$stub/claude-exits" ] && { echo "stub claude: exiting"; exit 3; }
orders="$stub/orders-\${TMUX_PANE#%}"
while :; do
  if [ -f "$orders" ]; then mv "$orders" "$orders.taken"; . "$orders.taken"; fi
  sleep 0.05
done
`;

export interface Output {
  code: number;
  stdout: string;
  stderr: string;
}

/** One start of the claude stub. */
export interface WorkerRecord {
  cwd: string;
  pane: string;
  /** "unsetunset" when both of Claude Code's nesting variables were removed. */
  nesting: string;
  root: string;
  effort: string;
  leg: string;
  args: string[];
}

export interface PaneGeometry {
  id: string;
  left: number;
  top: number;
  width: number;
  active: boolean;
  dead: boolean;
}

interface HookEntry {
  matcher?: string;
  hooks: { type: string; command: string; timeout?: number }[];
}

/** A CLI command that is still running. */
export interface Background {
  pid: number;
  /** Settles when it exits. */
  done: Promise<Output & { at: number }>;
}

export interface Fixture {
  root: string;
  repo: string;
  contractPath: string;
  /** The pane of the test server's first window. */
  pane: string;
  git(args: string[], cwd?: string): string;
  tmux(...args: string[]): string;
  newWindow(name: string): string;
  tag(pane: string, tags: Record<string, string>): void;
  /** Creates `.worktrees/<id>` on the effort's branch, without launching anything. */
  addWorktree(effort: Effort): string;
  writeContract(contract: Partial<Contract>): void;
  setPr(branch: string, state: "OPEN" | "MERGED" | "CLOSED"): void;
  failGh(message: string | null): void;
  /** Replaces PATH with only the named tools and the basic ones that scripts use. */
  restrictPath(tools: string[]): void;
  exec(argv: string[], options?: ExecOptions): Output;
  cli(args: string[], options?: ExecOptions): Output;
  /** Starts a CLI command without waiting for it. */
  background(args: string[]): Background;
  /** Runs what hooks.json registers for the event, as Claude Code would. */
  hook(event: string, input: Record<string, unknown>, options?: ExecOptions): Output;
  /** The same, but run by the claude in a worker's pane. */
  fire(pane: string, event: string, input?: Record<string, unknown>): Promise<Output>;
  /** Makes the claude in a worker's pane exit, and waits until it has. */
  quit(pane: string): Promise<void>;
  /** Waits until claude has been started this many times. The order is not meaningful. */
  workers(count: number): Promise<WorkerRecord[]>;
  /** Makes claude exit as soon as it starts, or not. */
  claudeExits(exits: boolean): void;
  /** The panes of a window, in tmux's order. */
  geometry(target: string): PaneGeometry[];
  option(pane: string, name: string): string;
  /** Gives the repo an `origin` that holds its main branch. Returns the bare repo's path. */
  addOrigin(): string;
  close(): void;
}

export interface ExecOptions {
  cwd?: string;
  input?: string;
  /** The pane to run as, or null for outside tmux. Defaults to the fixture's pane. */
  pane?: string | null;
  env?: Record<string, string>;
}

export function leg(id: string, check = `test -f ${id}.done`): Leg {
  return { id, title: `The ${id} leg`, prompt: `Do ${id}`, check };
}

export function effort(branch: string, legs: Leg[] = [leg("plan"), leg("build")]): Effort {
  return { id: branch.replaceAll("/", "-"), branch, goal: `Goal of ${branch}`, files: [], legs };
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Checks a condition until it holds. */
export async function until(
  what: string,
  condition: () => boolean,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`gave up waiting until ${what}`);
    await Bun.sleep(25);
  }
}

const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

const BASIC_TOOLS = ["sh", "bash", "git", "cat", "dirname", "tr", "rm", "sleep", "touch"];

const open: Fixture[] = [];

/** Closes the newest first, since each fixture restores the environment it was created in. */
export function closeAll(): void {
  const errors: unknown[] = [];
  for (const fixture of open.splice(0).reverse()) {
    try {
      fixture.close();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new Error(errors.join("\n"));
}

export function createFixture(name = "demo"): Fixture {
  const savedEnv = { ...process.env };
  const root = realpathSync(mkdtempSync(join(tmpdir(), "soyer-")));
  const repo = join(root, name);
  const bin = join(root, "bin");
  const stub = join(root, "stub");
  for (const dir of [repo, bin, stub]) mkdirSync(dir);
  for (const [file, text] of [
    ["gh", GH_STUB],
    ["claude", CLAUDE_STUB],
  ] as const) {
    writeFileSync(join(bin, file), text);
    chmodSync(join(bin, file), 0o755);
  }

  Object.assign(process.env, {
    PATH: `${bin}:${process.env.PATH}`,
    TMUX_TMPDIR: root,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "Soyer Fixture",
    GIT_AUTHOR_EMAIL: "fixture@soyer.test",
    GIT_COMMITTER_NAME: "Soyer Fixture",
    GIT_COMMITTER_EMAIL: "fixture@soyer.test",
  });

  const must = (argv: string[], cwd: string, env = process.env): string => {
    const result = spawnSync(argv[0]!, argv.slice(1), { cwd, encoding: "utf8", env });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${argv.join(" ")} failed: ${result.stderr}`);
    return result.stdout.trimEnd();
  };

  // Fixed now, so that another fixture or a restricted PATH can't point these at another server.
  const tmuxPath = Bun.which("tmux", { PATH: process.env.PATH! });
  if (!tmuxPath) throw new Error("these tests need tmux");
  const pkill = Bun.which("pkill", { PATH: `${process.env.PATH}:/usr/bin` });
  const server = [tmuxPath, "-u", "-L", "s", "-f", "/dev/null"];
  const serverEnv = { ...process.env };
  const started = must(
    [
      ...server,
      ...["new-session", "-d", "-x", "200", "-y", "50", "-P"],
      ...["-F", "#{socket_path},#{pid},0 #{pane_id}", "sh"],
    ],
    repo,
  );
  const split = started.lastIndexOf(" ");
  const pane = started.slice(split + 1);
  process.env.TMUX = started.slice(0, split);
  process.env.TMUX_PANE = pane;

  must(["git", "init", "-q", "-b", "main"], repo);
  must(["git", "commit", "-q", "--allow-empty", "-m", "initial"], repo);

  const exec = (argv: string[], options: ExecOptions = {}): Output => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT,
      ...options.env,
    };
    if (options.pane === null) {
      delete env.TMUX;
      delete env.TMUX_PANE;
    } else if (options.pane) env.TMUX_PANE = options.pane;
    const result = spawnSync(argv[0]!, argv.slice(1), {
      cwd: options.cwd ?? repo,
      input: options.input ?? "",
      encoding: "utf8",
      env,
    });
    if (result.error) throw result.error;
    return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
  };

  /** The commands that hooks.json registers for an event, and what they get on stdin. */
  const registered = (event: string, input: Record<string, unknown>, cwd: string) => {
    const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks/hooks.json"), "utf8")) as {
      hooks: Record<string, HookEntry[]>;
    };
    const subject = String(input.source ?? input.tool_name ?? input.notification_type ?? "");
    const commands = (hooks[event] ?? [])
      .filter((entry) => !entry.matcher || new RegExp(`^(${entry.matcher})$`).test(subject))
      .flatMap((entry) => entry.hooks.map((hook) => hook.command));
    if (commands.length === 0) throw new Error(`no ${event} hook is registered for "${subject}"`);
    const stdin = JSON.stringify({ hook_event_name: event, session_id: "test", cwd, ...input });
    return { commands, stdin };
  };

  const background: number[] = [];
  let fired = 0;

  /** Hands a script to the claude stub in a pane, which runs it in its own shell. */
  const order = async (target: string, script: string) => {
    const file = join(stub, `orders-${target.slice(1)}`);
    await until(`${target} has taken its last orders`, () => !existsSync(file));
    writeFileSync(`${file}.tmp`, script);
    renameSync(`${file}.tmp`, file);
  };

  const fixture: Fixture = {
    root,
    repo,
    contractPath: join(repo, ".soyer", "contract.json"),
    pane,
    git: (args, cwd = repo) => must(["git", ...args], cwd),
    tmux: (...args) => must([...server, ...args], repo, serverEnv),
    newWindow: (window) =>
      fixture.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "-n", window, "sh"),
    tag(target, tags) {
      for (const [key, value] of Object.entries(tags))
        fixture.tmux("set-option", "-p", "-t", target, `@soyer_${key}`, value);
    },
    addWorktree(item) {
      const path = join(repo, ".worktrees", item.id);
      fixture.git(["worktree", "add", "-q", "-b", item.branch, path]);
      return path;
    },
    writeContract(contract) {
      mkdirSync(dirname(fixture.contractPath), { recursive: true });
      const full = {
        version: 1,
        project: basename(repo),
        goal: "Ship it",
        efforts: [],
        decisions: [],
        ...contract,
      };
      writeFileSync(fixture.contractPath, JSON.stringify(full));
    },
    setPr(branch, state) {
      const pr = { number: 7, state, url: "https://example.test/pull/7" };
      writeFileSync(join(stub, `pr-${branch.replaceAll("/", "-")}.json`), JSON.stringify([pr]));
    },
    failGh(message) {
      const file = join(stub, "gh-fails");
      if (message === null) rmSync(file, { force: true });
      else writeFileSync(file, message);
    },
    restrictPath(tools) {
      const only = join(root, "only");
      mkdirSync(only);
      for (const tool of new Set([...BASIC_TOOLS, ...tools])) {
        const path = Bun.which(tool, { PATH: process.env.PATH! });
        if (!path) throw new Error(`${tool} is not installed`);
        // The gh stub finds its data relative to its own folder.
        symlinkSync(path, join(only, tool));
      }
      process.env.PATH = only;
    },
    exec,
    cli: (args, options) => exec([...CLI, ...args], options),
    background(args) {
      const [command, ...rest] = [...CLI, ...args];
      const child = spawn(command!, rest, {
        cwd: repo,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const output = { stdout: "", stderr: "" };
      child.stdout.on("data", (data) => (output.stdout += data));
      child.stderr.on("data", (data) => (output.stderr += data));
      background.push(child.pid!);
      const done = new Promise<Output & { at: number }>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) => resolve({ code: code ?? -1, ...output, at: Date.now() }));
      });
      return { pid: child.pid!, done };
    },
    hook(event, input, options) {
      const { commands, stdin } = registered(event, input, options?.cwd ?? repo);
      const outputs = commands.map((command) =>
        exec(["sh", "-c", command], { ...options, input: stdin }),
      );
      return {
        code: Math.max(...outputs.map((output) => output.code)),
        stdout: outputs.map((output) => output.stdout).join(""),
        stderr: outputs.map((output) => output.stderr).join(""),
      };
    },
    async fire(target, event, input = {}) {
      const { commands, stdin } = registered(event, input, repo);
      const file = join(stub, `fired-${++fired}`);
      writeFileSync(`${file}.in`, stdin);
      const run = commands.map(
        (command) =>
          `sh -c ${shellQuote(command)} < ${shellQuote(`${file}.in`)} ` +
          `>> ${shellQuote(`${file}.out`)} 2>> ${shellQuote(`${file}.err`)} || code=$?`,
      );
      await order(
        target,
        [
          `export CLAUDE_PLUGIN_ROOT=${shellQuote(PLUGIN_ROOT)}`,
          "code=0",
          ...run,
          `echo $code > ${shellQuote(`${file}.tmp`)}`,
          `mv ${shellQuote(`${file}.tmp`)} ${shellQuote(`${file}.code`)}`,
        ].join("\n"),
      );
      await until(`${event} has run in ${target}`, () => existsSync(`${file}.code`));
      const read = (part: string) => readFileSync(`${file}.${part}`, "utf8");
      return { code: Number(read("code")), stdout: read("out"), stderr: read("err") };
    },
    async quit(target) {
      await order(target, "exit 0");
      const dead = () => fixture.tmux("display-message", "-p", "-t", target, "#{pane_dead}");
      await until(`${target} is dead`, () => dead() === "1");
    },
    async workers(count) {
      const records = () =>
        readdirSync(stub).filter((file) => file.startsWith("worker-") && !file.endsWith(".tmp"));
      for (let i = 0; i < 200 && records().length < count; i++) await Bun.sleep(25);
      if (records().length !== count)
        throw new Error(`expected ${count} workers, found ${records().length}`);
      return records().map((file) => {
        const fields = readFileSync(join(stub, file), "utf8").split("\0").slice(0, -1);
        const [cwd = "", own = "", nesting = "", project = "", id = "", legId = "", ...args] =
          fields;
        return { cwd, pane: own, nesting, root: project, effort: id, leg: legId, args };
      });
    },
    claudeExits(exits) {
      const file = join(stub, "claude-exits");
      if (exits) writeFileSync(file, "");
      else rmSync(file, { force: true });
    },
    geometry(target) {
      const format =
        "#{pane_id} #{pane_left} #{pane_top} #{pane_width} #{pane_active} #{pane_dead}";
      return fixture
        .tmux("list-panes", "-t", target, "-F", format)
        .split("\n")
        .map((line) => {
          const [id = "", left, top, width, active, dead] = line.split(" ");
          return {
            id,
            left: Number(left),
            top: Number(top),
            width: Number(width),
            active: active === "1",
            dead: dead === "1",
          };
        });
    },
    option: (target, name) => fixture.tmux("show-options", "-p", "-q", "-v", "-t", target, name),
    addOrigin() {
      const origin = join(root, "origin.git");
      fixture.git(["clone", "-q", "--bare", repo, origin]);
      fixture.git(["remote", "add", "origin", origin]);
      return origin;
    },
    close() {
      try {
        must([...server, "kill-server"], root, serverEnv);
      } finally {
        for (const pid of background) if (alive(pid)) process.kill(pid, "SIGKILL");
        // Checks started by a worker's hooks are not tmux's children. Their arguments name the repo.
        if (pkill) spawnSync(pkill, ["-9", "-f", root]);
        for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
        Object.assign(process.env, savedEnv);
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
  open.push(fixture);
  return fixture;
}
