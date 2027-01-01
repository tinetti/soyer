import { spawn } from "node:child_process";

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Keep only about this much of the end of the output. */
  tailBytes?: number;
  /** Kill anything the command left running when it exits. */
  killLeftovers?: boolean;
  /** Kills the command, and anything it started, once nobody needs the result any more. */
  signal?: AbortSignal;
}

export interface RunResult {
  /** 127 when the command could not be started, -1 when it was killed. */
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a command in its own process group with stdin closed. Never throws. */
export function run(argv: [string, ...string[]], options: RunOptions = {}): Promise<RunResult> {
  const { cwd, timeoutMs = 10_000, tailBytes, killLeftovers = false, signal } = options;
  if (signal?.aborted)
    return Promise.resolve({ code: -1, stdout: "", stderr: "", timedOut: false });
  return new Promise((resolve) => {
    const [command, ...args] = argv;
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = collect(tailBytes);
    const stderr = collect(tailBytes);
    child.stdout.on("data", stdout.add);
    child.stderr.on("data", stderr.add);

    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    const finish = (code: number, timedOut = false, error = "") => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve({ code, stdout: stdout.text(), stderr: stderr.text() + error, timedOut });
    };
    const stop = (timedOut: boolean) => {
      killGroup();
      child.stdout.destroy();
      child.stderr.destroy();
      finish(-1, timedOut);
    };
    const abort = () => stop(false);
    const timer = setTimeout(() => stop(true), timeoutMs);
    signal?.addEventListener("abort", abort);

    child.on("error", (error) => finish(127, false, error.message));
    child.on("exit", () => {
      if (killLeftovers) killGroup();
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
