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
/** How the shipped commands start the CLI, from a folder. */
export const cliFrom = (folder: string) => [
  "bun",
  `--cwd=${PLUGIN_ROOT}`,
  `--config=${join(PLUGIN_ROOT, "bunfig.toml")}`,
  join(PLUGIN_ROOT, "src", "cli.ts"),
  `from=${folder}`,
];

// The suite may itself run inside tmux. Nothing here may ever reach that server.
delete process.env.TMUX;
delete process.env.TMUX_PANE;
// It may also run in a cook's session, whose settings would make every test look like that cook.
for (const key of Object.keys(process.env)) if (key.startsWith("SOYER_")) delete process.env[key];

const GH_STUB = `#!/bin/sh
stub="$(dirname "$0")/../stub"
echo "$*" >> "$stub/gh-calls"
if [ -f "$stub/gh-slow" ]; then sleep "$(cat "$stub/gh-slow")"; fi
if [ -f "$stub/gh-fails" ]; then cat "$stub/gh-fails" >&2; exit 1; fi
case "$1 $2" in
  "auth status") exit 0 ;;
  "pr list")
    while [ $# -gt 0 ]; do [ "$1" = --head ] && head="$2"; shift; done
    name="$(printf %s "$head" | tr / -)"
    [ -f "$stub/gh-hangs-$name" ] && exec sleep 60
    file="$stub/pr-$name.json"
    if [ -f "$file" ]; then cat "$file"; else echo "[]"; fi ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
`;

// Like the real one, it says why it failed in JSON, and shows people a box on stderr.
const GLAB_STUB = `#!/bin/sh
stub="$(dirname "$0")/../stub"
echo "$PWD GITLAB_HOST=$GITLAB_HOST $*" >> "$stub/glab-calls"
if [ "$1 $2 $3 $4" = "config get api_host --host" ]; then
  [ -f "$stub/glab-config-hangs" ] && exec sleep 60
  if [ -f "$stub/glab-config-answers" ]; then
    left="$(cat "$stub/glab-config-answers")"
    [ "$left" = 0 ] && { echo "the config is broken" >&2; exit 1; }
    echo $((left - 1)) > "$stub/glab-config-answers"
  fi
  [ -f "$stub/glab-knows-$5" ] && echo "$5"
  exit 0
fi
if [ -f "$stub/glab-fails" ]; then
  [ "$1" = mr ] && ! grep -q "^Unknown flag" "$stub/glab-fails" && printf '{"error":{"message":"%s"}}\\n' "$(cat "$stub/glab-fails")"
  printf '\\n   ERROR  \\n\\n  %s\\n' "$(cat "$stub/glab-fails")" >&2
  exit 1
fi
case "$1 $2" in
  "auth status") exit 0 ;;
  "mr list")
    while [ $# -gt 0 ]; do [ "$1" = --source-branch ] && source="$2"; shift; done
    file="$stub/mr-$(printf %s "$source" | tr / -).json"
    if [ -f "$file" ]; then cat "$file"; else echo "[]"; fi ;;
  *) echo "stub glab: unexpected $*" >&2; exit 1 ;;
esac
`;

// Records where and how it was started, separated by NULs because briefs have several lines.
// Then it runs, in its own pane, whatever fire() and quit() tell it to. A session that Soyer did
// not launch leaves a cook- record instead. One that is given a STUB_NAME has its own orders.
// With -p it answers what answerPrint() has set, and exits.
const CLAUDE_STUB = `#!/bin/sh
stub="$(dirname "$0")/../stub"
if [ "$1" = -p ]; then
  env > "$stub/print-env"
  printf '%s\\0' "$PWD" "$@" > "$stub/print-args"
  cat "$stub/print-output"
  exit "$(cat "$stub/print-code")"
fi
name="\${STUB_NAME-\${TMUX_PANE#%}}"
kind=cook
[ -n "$SOYER_EFFORT" ] && [ -z "$STUB_NAME" ] && kind=worker
record="$stub/$kind-$name-$$"
printf '%s\\0' "$PWD" "$TMUX_PANE" "\${CLAUDECODE-unset}\${CLAUDE_CODE_CHILD_SESSION-unset}" \\
  "$SOYER_ROOT" "$SOYER_EFFORT" "$SOYER_LEG" "$SOYER_LEAD" "$@" > "$record.tmp"
mv "$record.tmp" "$record"
[ -f "$stub/claude-exits" ] && { echo "stub claude: exiting"; exit 3; }
orders="$stub/orders-$name"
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
  /** "1" for a lead. */
  lead: string;
  args: string[];
}

/** One run of `claude -p`. */
export interface PrintRecord {
  cwd: string;
  /** The names of its environment variables. */
  env: string[];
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

/** A terminal that shows one of the test server's sessions. */
export interface Client {
  /** As in #{client_name}. */
  name: string;
  screen(): string;
  /** The bottom line, where tmux draws its status line. */
  statusLine(): string;
  keys(...keys: string[]): void;
  /** Changes the size of its terminal. */
  resize(width: number, height: number): void;
  close(): void;
}

export interface ClientOptions {
  session?: string;
  width?: number;
  height?: number;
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
  /** The head is the commit that the PR ends with. */
  setPr(branch: string, state: "OPEN" | "MERGED" | "CLOSED", head?: string): void;
  /** The same for a merge request, in GitLab's words. */
  setMr(branch: string, state: "opened" | "merged" | "closed" | "locked", head?: string): void;
  ghCalls(): string[];
  /** Each with its folder and the GITLAB_HOST that it was given. */
  glabCalls(): string[];
  /** Has glab know a host, as after glab auth login. */
  glabKnows(host: string): void;
  /** Makes glab config get fail, once it has answered this many times. */
  failGlabConfig(answers?: number): void;
  hangGlabConfig(): void;
  failGlab(message: string): void;
  failGh(message: string | null): void;
  /** Makes gh hang when it is asked about a branch, or not. */
  hangGh(branch: string, hangs?: boolean): void;
  /** How often gh was asked about a branch. */
  prLookups(branch: string): number;
  slowGh(seconds: number): void;
  /** Replaces PATH with only the named tools and the basic ones that scripts use. */
  restrictPath(tools: string[]): void;
  exec(argv: string[], options?: ExecOptions): Output;
  cli(args: string[], options?: ExecOptions): Output;
  /** Starts a CLI command without waiting for it. */
  background(args: string[], options?: Pick<ExecOptions, "cwd" | "pane" | "input">): Background;
  /** Runs what hooks.json registers for the event, as Claude Code would. */
  hook(event: string, input: Record<string, unknown>, options?: ExecOptions): Output;
  /** The same, but run by the claude in a pane, or several times at once. */
  fire(
    pane: string,
    event: string,
    input?: Record<string, unknown>,
    times?: number,
  ): Promise<Output>;
  /** Runs a CLI command as the claude in a pane would, with that pane's own environment. */
  inside(pane: string, args: string[], input?: string): Promise<Output>;
  /** Opens a claude as a user would, without Soyer's variables. */
  openCook(options?: CookOptions): Promise<OpenedCook>;
  /** Starts a claude inside the one in a pane. Its `pane` only works with `fire` and `order`. */
  nest(pane: string, name: string): Promise<OpenedCook>;
  /** Hands a shell script to the claude in a pane, which runs it in its own process. */
  order(pane: string, script: string): Promise<void>;
  /** Another tmux session on the same server, with one shell. Returns its pane. */
  newSession(name: string): string;
  /** Attaches a real client, which draws the status line, to a session. */
  attachClient(options?: ClientOptions): Client;
  /** Another repo beside the first. Returns its path. */
  addRepo(name: string): string;
  /** Makes the claude in a worker's pane exit, and waits until it has. */
  quit(pane: string): Promise<void>;
  /** Waits until claude has been started this many times. The order is not meaningful. */
  workers(count: number): Promise<WorkerRecord[]>;
  /** Makes claude exit as soon as it starts, or not. */
  claudeExits(exits: boolean): void;
  /** Sets what `claude -p` prints, and its exit code. */
  answerPrint(output: string, code?: number): void;
  /** The last run of `claude -p`, or null if there was none. */
  printed(): PrintRecord | null;
  /** The panes of a window, in tmux's order. */
  geometry(target: string): PaneGeometry[];
  /** Every window of every session, with its layout and any name that tmux does not choose itself. */
  layouts(): string[];
  /** The process that tmux started in each pane. */
  panePids(): Record<string, string>;
  option(pane: string, name: string): string;
  /** Gives the repo an `origin` that holds its main branch. Returns the bare repo's path. */
  addOrigin(): string;
  close(): void;
}

export interface CookOptions {
  window?: string;
  /** Type `claude` into a shell, as in a pane that was open already, instead of letting tmux run it. */
  shell?: boolean;
  /** The pane of that shell, or a new window's. */
  pane?: string;
  /** The tmux session for a new window. */
  session?: string;
}

export interface OpenedCook {
  pane: string;
  pid: number;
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

/** Runs /soyer:soyer in a pane, and says yes if it asks whether to end a running Soyer. */
export function becomeSoyer(fx: Fixture, options: ExecOptions): Output {
  const asked = fx.cli(["orchestrator"], options);
  const [, approved] = / (orchestrator --replace .*)$/m.exec(asked.stdout) ?? [];
  return approved ? fx.cli(approved.split(" "), options) : asked;
}

/** Opens a claude that registers and becomes the orchestrator of the repo in `cwd`. */
export async function openOrchestrator(
  fx: Fixture,
  { cwd = fx.repo, ...options }: CookOptions & { cwd?: string } = {},
): Promise<OpenedCook & { stdout: string }> {
  const cook = await fx.openCook(options);
  await fx.fire(cook.pane, "UserPromptSubmit", { prompt: "/soyer:soyer", cwd });
  const { code, stdout, stderr } = becomeSoyer(fx, { pane: cook.pane, cwd });
  if (code !== 0) throw new Error(`soyer orchestrator failed: ${stderr}`);
  return { ...cook, stdout };
}

/** The panes that have the orchestrator's role, each with its project. */
export function orchestrators(fx: Fixture): string[] {
  const format = "#{@soyer_role} #{pane_id} #{@soyer_root}";
  const lines = fx.tmux("list-panes", "-a", "-F", format).split("\n");
  return [...new Set(lines.filter((line) => line.startsWith("orchestrator ")))]
    .map((line) => line.slice("orchestrator ".length))
    .sort();
}

/** What the hooks of an event added to the session's context, or null if they were silent. */
export function told(output: Output): string | null {
  if (output.code !== 0 || output.stderr !== "") throw new Error(`failed: ${output.stderr}`);
  const texts = output.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line).hookSpecificOutput.additionalContext as string | undefined)
    .filter((text) => text !== undefined);
  return texts.length === 0 ? null : texts.join("\n\n");
}

const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

const BASIC_TOOLS = [
  "sh",
  "bash",
  "git",
  "cat",
  "dirname",
  "tr",
  "rm",
  "sleep",
  "touch",
  "ps",
  "grep",
];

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
    ["glab", GLAB_STUB],
    ["claude", CLAUDE_STUB],
  ] as const) {
    writeFileSync(join(bin, file), text);
    chmodSync(join(bin, file), 0o755);
  }

  Object.assign(process.env, {
    PATH: `${bin}:${process.env.PATH}`,
    TMUX_TMPDIR: root,
    XDG_CONFIG_HOME: join(root, "config"),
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
      ...["new-session", "-d", "-x", "200", "-y", "50", "-s", "0", "-P"],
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

  /** Has the claude in a pane run a command that writes to `<file>.out` and `.err`. */
  const collect = async (target: string, what: string, file: string, lines: string[]) => {
    await order(
      target,
      [
        "code=0",
        ...lines,
        `echo $code > ${shellQuote(`${file}.tmp`)}`,
        `mv ${shellQuote(`${file}.tmp`)} ${shellQuote(`${file}.code`)}`,
      ].join("\n"),
    );
    await until(`${what} has run in ${target}`, () => existsSync(`${file}.code`));
    const read = (part: string) => readFileSync(`${file}.${part}`, "utf8");
    return { code: Number(read("code")), stdout: read("out"), stderr: read("err") };
  };

  /** Waits for a claude that Soyer did not launch, and returns its pid. */
  const opened = async (name: string, known: string[]) => {
    const fresh = () => cookRecords(name).find((file) => !known.includes(file));
    await until(`claude has started in ${name}`, () => fresh() !== undefined);
    return Number(fresh()!.split("-").at(-1));
  };
  const cookRecords = (name: string) =>
    readdirSync(stub).filter((file) => file.startsWith(`cook-${name}-`) && !file.endsWith(".tmp"));

  // The clients run in the panes of a second server, which plays the terminals.
  const terminals = [tmuxPath, "-u", "-L", "terminals", "-f", "/dev/null"];
  let hasTerminals = false;
  const closeTerminals = () => {
    if (!hasTerminals) return;
    // It exits by itself once its last client has gone.
    spawnSync(terminals[0]!, [...terminals.slice(1), "kill-server"], { env: serverEnv });
    hasTerminals = false;
  };

  // By its path, because the user's shell settings may put the real one first.
  const stubClaude = shellQuote(join(bin, "claude"));
  // Without a target, tmux would use whichever session was created last.
  const mainSession = "0";

  const fixture: Fixture = {
    root,
    repo,
    contractPath: join(repo, ".soyer", "contract.json"),
    pane,
    git: (args, cwd = repo) => must(["git", ...args], cwd),
    tmux: (...args) => must([...server, ...args], repo, serverEnv),
    newWindow: (window) =>
      fixture.tmux(
        ...["new-window", "-d", "-P", "-F", "#{pane_id}"],
        ...["-t", `${mainSession}:`, "-n", window, "sh"],
      ),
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
    setPr(branch, state, headRefOid) {
      const pr = { number: 7, state, url: "https://example.test/pull/7", headRefOid };
      writeFileSync(join(stub, `pr-${branch.replaceAll("/", "-")}.json`), JSON.stringify([pr]));
    },
    setMr(branch, state, sha) {
      const url = "https://gitlab.example.test/team/app/-/merge_requests/7";
      // Its id is that of no MR in the project, and the author has a state too.
      const mr = { id: 9001, iid: 7, state, web_url: url, sha, author: { state: "active" } };
      writeFileSync(join(stub, `mr-${branch.replaceAll("/", "-")}.json`), JSON.stringify([mr]));
    },
    glabCalls: () => readFileSync(join(stub, "glab-calls"), "utf8").trim().split("\n"),
    glabKnows: (host) => writeFileSync(join(stub, `glab-knows-${host}`), ""),
    failGlabConfig: (answers = 0) =>
      writeFileSync(join(stub, "glab-config-answers"), String(answers)),
    hangGlabConfig: () => writeFileSync(join(stub, "glab-config-hangs"), ""),
    failGlab: (message) => writeFileSync(join(stub, "glab-fails"), message),
    ghCalls: () => readFileSync(join(stub, "gh-calls"), "utf8").trim().split("\n"),
    slowGh: (seconds) => writeFileSync(join(stub, "gh-slow"), String(seconds)),
    failGh(message) {
      const file = join(stub, "gh-fails");
      if (message === null) rmSync(file, { force: true });
      else writeFileSync(file, message);
    },
    hangGh(branch, hangs = true) {
      const file = join(stub, `gh-hangs-${branch.replaceAll("/", "-")}`);
      if (hangs) writeFileSync(file, "");
      else rmSync(file, { force: true });
    },
    prLookups(branch) {
      const file = join(stub, "gh-calls");
      if (!existsSync(file)) return 0;
      const calls = readFileSync(file, "utf8").split("\n");
      return calls.filter((call) => call.startsWith(`pr list --head ${branch} `)).length;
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
    cli: (args, options) => exec([...cliFrom(options?.cwd ?? repo), ...args], options),
    background(args, options = {}) {
      const [command, ...rest] = [...cliFrom(options.cwd ?? repo), ...args];
      const child = spawn(command!, rest, {
        cwd: options.cwd ?? repo,
        env: { ...process.env, ...(options.pane && { TMUX_PANE: options.pane }) },
        stdio: ["pipe", "pipe", "pipe"],
      });
      // One that is killed early does not read it.
      child.stdin.on("error", () => {});
      child.stdin.end(options.input ?? "");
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
    order,
    async openCook({ window = "notes", shell = false, pane: inside, session } = {}) {
      const open = (...command: string[]) => {
        const where = ["-t", `${session ?? mainSession}:`, "-n", window];
        return fixture.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", ...where, ...command);
      };
      const id = inside ?? (shell ? open("sh") : open("claude", "opened"));
      const known = inside ? cookRecords(id.slice(1)) : [];
      if (inside || shell) fixture.tmux("send-keys", "-t", id, `${stubClaude} opened`, "Enter");
      return { pane: id, pid: await opened(id.slice(1), known) };
    },
    async nest(target, name) {
      await order(target, `STUB_NAME=${name} ${stubClaude} nested &`);
      return { pane: `%${name}`, pid: await opened(name, []) };
    },
    newSession: (name) =>
      fixture.tmux("new-session", "-d", "-P", "-F", "#{pane_id}", "-s", name, "sh"),
    attachClient({ session = mainSession, width = 100, height = 30 } = {}) {
      const attach = ["env", "-u", "TMUX", "-u", "TMUX_PANE", ...server, "attach-session"];
      const outside = (...args: string[]) => must([...terminals, ...args], repo, serverEnv);
      hasTerminals = true;
      const [terminal = "", client = ""] = outside(
        ...["start-server", ";", "set-option", "-g", "status", "off", ";"],
        ...["new-session", "-d", "-x", String(width), "-y", String(height)],
        ...["-P", "-F", "#{pane_id} #{pane_tty}"],
        [...attach, "-t", `=${session}`].map(shellQuote).join(" "),
      ).split(" ");
      const clients = () =>
        fixture.tmux("list-clients", "-F", "#{client_name}").split("\n").filter(Boolean);
      const settled = (attached: boolean) => {
        for (let i = 0; clients().includes(client) !== attached; i++) {
          if (i === 200) throw new Error(`gave up on ${client}, attached: ${!attached}`);
          Bun.sleepSync(25);
        }
      };
      settled(true);
      const screen = () => outside("capture-pane", "-p", "-t", terminal);
      return {
        name: client,
        screen,
        // must() drops empty lines at the end, and the status line is never empty.
        statusLine: () => screen().split("\n").at(-1)!,
        keys: (...keys) => void outside("send-keys", "-t", terminal, ...keys),
        resize: (columns, rows) =>
          void outside(
            ...["resize-window", "-t", terminal, "-x", String(columns), "-y", String(rows)],
          ),
        close() {
          fixture.tmux("detach-client", "-t", client);
          settled(false);
        },
      };
    },
    addRepo(name) {
      const path = join(root, name);
      fixture.git(["init", "-q", "-b", "main", path], root);
      fixture.git(["commit", "-q", "--allow-empty", "-m", "initial"], path);
      return path;
    },
    async fire(target, event, input = {}, times = 1) {
      const { commands, stdin } = registered(event, input, repo);
      const file = join(stub, `fired-${++fired}`);
      writeFileSync(`${file}.in`, stdin);
      const run = commands.map(
        (command) =>
          `sh -c ${shellQuote(command)} < ${shellQuote(`${file}.in`)} ` +
          `>> ${shellQuote(`${file}.out`)} 2>> ${shellQuote(`${file}.err`)}`,
      );
      const scripts =
        times === 1
          ? run.map((line) => `${line} || code=$?`)
          : [
              "jobs=",
              ...run.flatMap((line) => Array<string>(times).fill(`${line} & jobs="$jobs $!"`)),
              "for job in $jobs; do wait $job || code=$?; done",
            ];
      return collect(target, event, file, [
        `export CLAUDE_PLUGIN_ROOT=${shellQuote(PLUGIN_ROOT)}`,
        ...scripts,
      ]);
    },
    inside(target, args, input = "") {
      const file = join(stub, `fired-${++fired}`);
      writeFileSync(`${file}.in`, input);
      const command = [...cliFrom(repo), ...args].map(shellQuote).join(" ");
      const streams = `> ${shellQuote(`${file}.out`)} 2> ${shellQuote(`${file}.err`)}`;
      return collect(target, args.join(" "), file, [
        `${command} < ${shellQuote(`${file}.in`)} ${streams} || code=$?`,
      ]);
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
        const [
          cwd = "",
          own = "",
          nesting = "",
          project = "",
          id = "",
          legId = "",
          lead = "",
          ...args
        ] = fields;
        return { cwd, pane: own, nesting, root: project, effort: id, leg: legId, lead, args };
      });
    },
    claudeExits(exits) {
      const file = join(stub, "claude-exits");
      if (exits) writeFileSync(file, "");
      else rmSync(file, { force: true });
    },
    answerPrint(output, code = 0) {
      writeFileSync(join(stub, "print-output"), output);
      writeFileSync(join(stub, "print-code"), String(code));
    },
    printed() {
      if (!existsSync(join(stub, "print-args"))) return null;
      const fields = readFileSync(join(stub, "print-args"), "utf8").split("\0").slice(0, -1);
      const [cwd = "", ...args] = fields;
      const lines = readFileSync(join(stub, "print-env"), "utf8").split("\n");
      return { cwd, env: lines.map((line) => line.split("=")[0]!), args };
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
    layouts: () =>
      fixture
        .tmux(
          ...["list-windows", "-a", "-F"],
          "#{session_name} #{window_id} #{?automatic-rename,(automatic),#{window_name}} #{window_layout}",
        )
        .split("\n"),
    panePids: () =>
      Object.fromEntries(
        fixture
          .tmux("list-panes", "-a", "-F", "#{pane_id} #{pane_pid}")
          .split("\n")
          .map((line) => line.split(" ")),
      ),
    option: (target, name) => fixture.tmux("show-options", "-p", "-q", "-v", "-t", target, name),
    addOrigin() {
      const origin = join(root, "origin.git");
      fixture.git(["clone", "-q", "--bare", repo, origin]);
      fixture.git(["remote", "add", "origin", origin]);
      return origin;
    },
    close() {
      closeTerminals();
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
