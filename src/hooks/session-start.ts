import { renderRebrief, renderRole } from "../render.ts";
import { deriveState } from "../state.ts";
import { answer, orchestratedRoot } from "./input.ts";

await answer("SessionStart", async (input) => {
  const root = await orchestratedRoot(String(input.cwd));
  if (!root) return null;
  try {
    return { additionalContext: renderRebrief(await deriveState(root, { checkBudgetMs: 15_000 })) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    return {
      additionalContext: `${renderRole()}\n\nSoyer could not work out the project's status: ${reason}. Tell the user.`,
    };
  }
});
