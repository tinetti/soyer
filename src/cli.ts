import { locate, parseJson, update } from "./contract.ts";
import { cookTree } from "./cooks.ts";
import { readEvents } from "./events.ts";
import { finish } from "./finish.ts";
import { launch, start } from "./launch.ts";
import { organize } from "./organize.ts";
import { takeOver } from "./orchestrator.ts";
import { renderStatus } from "./render.ts";
import { settle } from "./settle.ts";
import { deriveState } from "./state.ts";
import { wait } from "./wait.ts";

const CHECK_BUDGET_MS = 60_000;

async function place() {
  const found = await locate(process.cwd());
  if (!found) throw new Error(`${process.cwd()} is not in a git repo`);
  return found;
}

/** A command that acts on one effort. */
const onEffort =
  (command: string, act: (root: string, id: string) => Promise<string>) =>
  async (...args: string[]) => {
    const [id] = args;
    if (!id || args.length > 1) throw new Error(`usage: ${command} <effort>`);
    return act((await place()).root, id);
  };

const commands: Record<string, (...args: string[]) => Promise<string | void>> = {
  orchestrator: () => takeOver(process.cwd(), CHECK_BUDGET_MS),
  async apply() {
    const { path } = await place();
    const changed = await update(path, parseJson(await Bun.stdin.text()));
    return `Saved ${path}: ${changed.efforts.length} efforts, ${changed.decisions.length} decisions`;
  },
  async status() {
    const { root } = await place();
    const [view, cooks] = await Promise.all([
      deriveState(root, { checkBudgetMs: CHECK_BUDGET_MS }),
      cookTree(root),
    ]);
    return renderStatus(view, readEvents(root), cooks);
  },
  async organize() {
    const { text, complete } = await organize();
    if (!complete) process.exitCode = 1;
    return text;
  },
  start: onEffort("start", (root, id) => start(root, id, CHECK_BUDGET_MS)),
  launch: onEffort("launch", (root, id) => launch(root, id, CHECK_BUDGET_MS)),
  finish: onEffort("finish", finish),
  // Prints by itself, because it may only forget an event once that has been printed.
  wait: async () => wait((await place()).root, (text) => Bun.write(Bun.stdout, `${text}\n`)),
};

/** Started by the worker hooks, never by people. */
const internal: typeof commands = {
  settle: (root = "", effort = "", leg = "", pane = "", attempt = "", turn = "") =>
    settle({ root, effort, leg, pane, attempt, turn }),
};

const name = process.argv[2] ?? "";
const command = [commands, internal].find((group) => Object.hasOwn(group, name))?.[name];
if (!command) {
  console.error(`usage: soyer ${Object.keys(commands).join(" | ")}`);
  process.exitCode = 2;
} else {
  try {
    const output = await command(...process.argv.slice(3));
    if (output !== undefined) console.log(output);
  } catch (error) {
    console.error(`soyer: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
