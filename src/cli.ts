import { locate, parseJson, update } from "./contract.ts";
import { promote } from "./promote.ts";
import { renderStatus } from "./render.ts";
import { deriveState } from "./state.ts";

const CHECK_BUDGET_MS = 60_000;

async function place() {
  const found = await locate(process.cwd());
  if (!found) throw new Error(`${process.cwd()} is not in a git repo`);
  return found;
}

const commands: Record<string, () => Promise<string>> = {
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
};

const name = process.argv[2] ?? "";
if (!Object.hasOwn(commands, name)) {
  console.error(`usage: soyer ${Object.keys(commands).join(" | ")}`);
  process.exitCode = 2;
} else {
  try {
    console.log(await commands[name]!());
  } catch (error) {
    console.error(`soyer: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
