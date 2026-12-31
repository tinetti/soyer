import { readEvents } from "../events.ts";
import { renderRebrief, renderRole, renderWait } from "../render.ts";
import { deriveState } from "../state.ts";
import { isWaiting, releaseWait } from "../wait.ts";
import { answer, orchestratedRoot } from "./input.ts";

await answer("SessionStart", async (input) => {
  const root = await orchestratedRoot(String(input.cwd));
  if (!root) return null;
  if (input.source === "startup" || input.source === "resume") releaseWait(root);
  try {
    const view = await deriveState(root, { checkBudgetMs: 15_000 });
    return { additionalContext: renderRebrief(view, readEvents(root), await isWaiting(root)) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    const sections = [
      renderRole(),
      renderWait(await isWaiting(root)),
      `Soyer could not work out the project's status: ${reason}. Tell the user.`,
    ];
    return { additionalContext: sections.join("\n\n") };
  }
});
