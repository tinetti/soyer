import { basename } from "node:path";
import { locate } from "../contract.ts";
import { isLaunched } from "../cooks.ts";
import { isTakeover, orchestratorTitle } from "../render.ts";
import { listPanes, ownPane } from "../tmux.ts";
import { answer, orchestratedRoot } from "./input.ts";

await answer("UserPromptSubmit", async (input) => {
  let root: string | null = null;
  if (isTakeover(input.prompt)) {
    // A cook that Soyer launched will be refused, so it keeps its name.
    const pane = (await listPanes()).find((candidate) => candidate.id === ownPane());
    if (process.env.SOYER_EFFORT || (pane && isLaunched(pane))) return null;
    root = (await locate(String(input.cwd)))?.root ?? null;
  } else if (!input.session_title) root = await orchestratedRoot(input);
  return root ? { sessionTitle: orchestratorTitle(basename(root)) } : null;
});
