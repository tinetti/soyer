import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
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

const CLAUDE_STUB = `#!/bin/sh
exec sleep 3600
`;

export interface Output {
  code: number;
  stdout: string;
  stderr: string;
}

interface HookEntry {
  matcher?: string;
  hooks: { type: string; command: string; timeout?: number }[];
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
  /** Creates `.worktrees/<id>` on the effort's branch, as phase 2 will. */
  addWorktree(effort: Effort): string;
  writeContract(contract: Partial<Contract>): void;
  setPr(branch: string, state: "OPEN" | "MERGED" | "CLOSED"): void;
  failGh(message: string | null): void;
  /** Replaces PATH with only the named tools and the basic ones that scripts use. */
  restrictPath(tools: string[]): void;
  exec(argv: string[], options?: ExecOptions): Output;
  cli(args: string[], options?: ExecOptions): Output;
  /** Runs what hooks.json registers for the event, as Claude Code would. */
  hook(event: string, input: Record<string, unknown>, options?: ExecOptions): Output;
  close(): void;
}

export interface ExecOptions {
  cwd?: string;
  input?: string;
  /** The pane to run as, or null for outside tmux. Defaults to the fixture's pane. */
  pane?: string | null;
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
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT };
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
    hook(event, input, options) {
      const registered = JSON.parse(
        readFileSync(join(PLUGIN_ROOT, "hooks/hooks.json"), "utf8"),
      ) as {
        hooks: Record<string, HookEntry[]>;
      };
      const subject = String(input.source ?? input.tool_name ?? "");
      const commands = (registered.hooks[event] ?? [])
        .filter((entry) => !entry.matcher || new RegExp(`^(${entry.matcher})$`).test(subject))
        .flatMap((entry) => entry.hooks.map((hook) => hook.command));
      if (commands.length !== 1)
        throw new Error(`expected one ${event} hook for "${subject}", found ${commands.length}`);
      return exec(["sh", "-c", commands[0]!], {
        ...options,
        input: JSON.stringify({
          hook_event_name: event,
          session_id: "test",
          cwd: options?.cwd ?? repo,
          ...input,
        }),
      });
    },
    close() {
      try {
        must([...server, "kill-server"], root, serverEnv);
      } finally {
        for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
        Object.assign(process.env, savedEnv);
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
  open.push(fixture);
  return fixture;
}
