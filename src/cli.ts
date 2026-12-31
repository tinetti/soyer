import { locate, parseJson, update } from "./contract.ts";
import { finish } from "./finish.ts";
import { launch, start } from "./launch.ts";
import { promote } from "./promote.ts";
import { renderStatus } from "./render.ts";
import { deriveState } from "./state.ts";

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

const commands: Record<string, (...args: string[]) => Promise<string>> = {
  promote: () => promote(process.cwd(), CHECK_BUDGET_MS),
  async apply() {
    const { path } = await place();
    const changed = await update(path, parseJson(await Bun.stdin.text()));
    return `Saved ${path}: ${changed.efforts.length} efforts, ${changed.decisions.length} decisions`;
  },
  async status() {
    const { root } = await place();
    return renderStatus(await deriveState(root, { checkBudgetMs: CHECK_BUDGET_MS }));
  },
  start: onEffort("start", (root, id) => start(root, id, CHECK_BUDGET_MS)),
  launch: onEffort("launch", (root, id) => launch(root, id, CHECK_BUDGET_MS)),
  finish: onEffort("finish", finish),
};

const name = process.argv[2] ?? "";
if (!Object.hasOwn(commands, name)) {
  console.error(`usage: soyer ${Object.keys(commands).join(" | ")}`);
  process.exitCode = 2;
} else {
  try {
    console.log(await commands[name]!(...process.argv.slice(3)));
  } catch (error) {
    console.error(`soyer: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
