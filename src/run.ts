import { spawn } from "node:child_process";

export interface RunOptions {
  cwd?: string;
  /** Added to the environment of this process. */
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Keep only about this much of the end of the output. */
  tailBytes?: number;
  /** Kill anything the command left running when it exits. */
  killLeftovers?: boolean;
  /** Kills the command, and anything it started, once nobody needs the result any more. */
  signal?: AbortSignal;
  /**
   * Lets a command that is stopped clean up for this long before it is killed. Nobody waits for that,
   * and it goes on if this process exits. Its output is dropped, because a pipe would close with this
   * process, and writing to that could end the clean-up.
   */
  graceS?: number;
  /** Keeps the output even so. */
  keepOutput?: boolean;
}

export interface RunResult {
  /** 127 when the command could not be started, -1 when it was killed. */
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Waits for a process group to end, and kills it if it does not: <group> <tenths of a second>. */
const KILL_LATER = `i=0
while [ "$i" -lt "$2" ]; do
  kill -s 0 -- "-$1" 2>/dev/null || exit 0
  sleep 0.1
  i=$((i + 1))
done
kill -s KILL -- "-$1" 2>/dev/null`;

/** Runs a command in its own process group with stdin closed. Never throws. */
export function run(argv: [string, ...string[]], options: RunOptions = {}): Promise<RunResult> {
  const {
    cwd,
    env,
    timeoutMs = 10_000,
    tailBytes,
    killLeftovers = false,
    signal,
    graceS,
  } = options;
  const { keepOutput = graceS === undefined } = options;
  if (signal?.aborted)
    return Promise.resolve({ code: -1, stdout: "", stderr: "", timedOut: false });
  return new Promise((resolve) => {
    const [command, ...args] = argv;
    const output = keepOutput ? "pipe" : "ignore";
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      detached: true,
      stdio: ["ignore", output, output],
    });
    const stdout = collect(tailBytes);
    const stderr = collect(tailBytes);
    child.stdout?.on("data", stdout.add);
    child.stderr?.on("data", stderr.add);
    let stopped = false;

    const killGroup = (signal: NodeJS.Signals = "SIGKILL") => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // The group is already gone.
      }
    };
    const endGroup = (seconds: number) => {
      killGroup("SIGTERM");
      const later = ["-c", KILL_LATER, "sh", String(child.pid), String(seconds * 10)];
      const killer = spawn("sh", later, { detached: true, stdio: "ignore" });
      killer.on("error", () => killGroup());
      killer.unref();
      child.unref();
    };
    const finish = (code: number, timedOut = false, error = "") => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve({ code, stdout: stdout.text(), stderr: stderr.text() + error, timedOut });
    };
    const stop = (timedOut: boolean) => {
      stopped = true;
      if (graceS !== undefined && child.pid) endGroup(graceS);
      else killGroup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(-1, timedOut);
    };
    const abort = () => stop(false);
    const timer = setTimeout(() => stop(true), timeoutMs);
    signal?.addEventListener("abort", abort);

    child.on("error", (error) => finish(127, false, error.message));
    child.on("exit", () => {
      // What a stopped command started may still be cleaning up.
      if (killLeftovers && !stopped) killGroup();
    });
    child.on("close", (code) => finish(code ?? -1));
  });
}

function collect(tailBytes = Infinity) {
  let chunks: Buffer[] = [];
  let size = 0;
  return {
    add(chunk: Buffer) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > tailBytes * 2) {
        chunks = [Buffer.concat(chunks).subarray(-tailBytes)];
        size = tailBytes;
      }
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
  };
}
