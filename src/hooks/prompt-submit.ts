import { basename } from "node:path";
import { locate } from "../contract.ts";
import { isLaunched } from "../cooks.ts";
import { runningRivals } from "../orchestrator.ts";
import { isPreviousTitle, isTakeover, orchestratorTitle, previousTitle } from "../render.ts";
import { listPanes, ownPane } from "../tmux.ts";
import { answer, orchestratedRoot } from "./input.ts";

await answer("UserPromptSubmit", async (input) => {
  const ownTitle = String(input.session_title ?? "");
  const findPane = async () => (await listPanes()).find((candidate) => candidate.id === ownPane());
  let root: string | null;
  if (isTakeover(input.prompt)) {
    // A cook that Soyer launched will be refused, so it keeps its name.
    const pane = await findPane();
    if (process.env.SOYER_EFFORT || (pane && isLaunched(pane))) return null;
    // Nor is it Soyer yet if the user still has to agree to ending another one.
    const rivals = await runningRivals(String(input.cwd)).catch(() => null);
    if (!rivals || rivals.length > 0) return null;
    root = (await locate(String(input.cwd)))?.root ?? null;
  } else if (!ownTitle || isPreviousTitle(ownTitle)) root = await orchestratedRoot(input);
  else {
    // A resumed conversation keeps its title, also when another session has become Soyer.
    const sessionTitle = previousTitle(ownTitle);
    const pane = sessionTitle && (await findPane());
    return sessionTitle && pane && pane.role !== "orchestrator" ? { sessionTitle } : null;
  }
  return root ? { sessionTitle: orchestratorTitle(basename(root)) } : null;
});
