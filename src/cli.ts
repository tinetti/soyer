import { isAbsolute } from "node:path";
import { locate, parseJson, update } from "./contract.ts";
import { cook } from "./cook.ts";
import { cookTree } from "./cooks.ts";
import { count } from "./count.ts";
import { readEvents } from "./events.ts";
import { finish } from "./finish.ts";
import { launch, start } from "./launch.ts";
import { ledByCaller, refuseLead, settleLead } from "./lead.ts";
import { order } from "./order.ts";
import { organize } from "./organize.ts";
import { takeOver } from "./orchestrator.ts";
import { popup } from "./popup.ts";
import { renderStatus } from "./render.ts";
import { settle } from "./settle.ts";
import { config } from "./settings.ts";
import { deriveState } from "./state.ts";
import { wait } from "./wait.ts";

const CHECK_BUDGET_MS = 60_000;

const FROM = "from=";
const words = process.argv.slice(2);
const from = words[0]?.startsWith(FROM) ? words.shift()!.slice(FROM.length) : "";
const [name = "", ...args] = words;

/** The folder that Soyer was called from. Bun itself runs in the plugin's, which is never meant. */
function folder(): string {
  if (!isAbsolute(from)) throw new Error(`put "${FROM}$PWD" before ${name}, to say which project`);
  return from;
}

async function place() {
  const found = await locate(folder());
  if (!found) throw new Error(`${folder()} is not in a git repo`);
  return found;
}

/** Launches a leg or a lead. */
const launcher =
  (command: string, act: typeof launch) =>
  async (...args: string[]) => {
    const [id, flag] = args;
    if (!id || id.startsWith("-") || args.length > 2 || (flag !== undefined && flag !== "--lead"))
      throw new Error(`usage: ${command} <effort> [--lead]`);
    const { root } = await place();
    const lead = flag !== undefined;
    await refuseLead(root, command === "launch" && !lead ? id : undefined);
    return act(root, id, { checkBudgetMs: CHECK_BUDGET_MS, lead });
  };

const commands: Record<string, (...args: string[]) => Promise<string | void>> = {
  async orchestrator(...args) {
    const [flag, ...panes] = args;
    if (flag !== undefined && (flag !== "--replace" || panes.length === 0))
      throw new Error(`usage: ${name} [--replace <pane>...]`);
    return takeOver(folder(), CHECK_BUDGET_MS, panes);
  },
  async apply() {
    const { root, path } = await place();
    await refuseLead(root);
    const changed = await update(path, parseJson(await Bun.stdin.text()));
    return `Saved ${path}: ${changed.efforts.length} efforts, ${changed.decisions.length} decisions`;
  },
  async status() {
    const { root } = await place();
    const [view, cooks, led] = await Promise.all([
      deriveState(root, { checkBudgetMs: CHECK_BUDGET_MS }),
      cookTree(root),
      ledByCaller(root),
    ]);
    return renderStatus(view, readEvents(root), cooks, led);
  },
  async organize() {
    const { text, complete } = await organize();
    if (!complete) process.exitCode = 1;
    return text;
  },
  async cook(...args) {
    const [id] = args;
    if (!id || args.length > 1) throw new Error("usage: cook <order>, which /soyer:cook gives");
    return cook((await place()).root, id, await Bun.stdin.text());
  },
  start: launcher("start", start),
  launch: launcher("launch", launch),
  async finish(...args) {
    const [id] = args;
    if (!id || args.length > 1) throw new Error("usage: finish <effort>");
    const { root } = await place();
    await refuseLead(root);
    return finish(root, id);
  },
  config: async (...args) => config(...args),
  // Prints by itself, because it may only forget an event once that has been printed.
  wait: async () => wait((await place()).root, (text) => Bun.write(Bun.stdout, `${text}\n`)),
};

/** Started by the worker hooks, by tmux and by the block in commands/cook.md, never by people. */
const internal: typeof commands = {
  settle: (root = "", effort = "", leg = "", pane = "", attempt = "", turn = "") =>
    settle({ root, effort, leg, pane, attempt, turn }),
  "settle-lead": (root = "", effort = "", pane = "", attempt = "", turn = "") =>
    settleLead({ root, effort, pane, attempt, turn }),
  // A block that fails would end the whole command, and Claude would not see why.
  async order() {
    try {
      return await order(folder(), await Bun.stdin.text());
    } catch (error) {
      return `No cook was started: ${error instanceof Error ? error.message : error}`;
    }
  },
  count: (session = "") => count(session, (line) => Bun.write(Bun.stdout, `${line}\n`)),
  board: (client = "", session = "") => popup(client, session),
};

const command = [commands, internal].find((group) => Object.hasOwn(group, name))?.[name];
if (!command) {
  console.error(`usage: soyer ${Object.keys(commands).join(" | ")}`);
  process.exitCode = 2;
} else {
  try {
    const output = await command(...args);
    if (output !== undefined) console.log(output);
  } catch (error) {
    console.error(`soyer: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
