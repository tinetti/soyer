import { setUpBoard } from "../board-setup.ts";
import { cookTree } from "../cooks.ts";
import { listener, readEvents } from "../events.ts";
import { rebriefLead } from "../lead.ts";
import { renderRebrief, renderRole, renderWait } from "../render.ts";
import { deriveState } from "../state.ts";
import { listPanes, ownPane, type Pane } from "../tmux.ts";
import { isWaiting, releaseWait } from "../wait.ts";
import { answer, orchestratedRoot, ownLead } from "./input.ts";

const CHECK_BUDGET_MS = 15_000;

await answer("SessionStart", async (input) => {
  // A wait that an earlier session started can't wake this one.
  const isNew = input.source === "startup" || input.source === "resume";
  const lead = await ownLead(input);
  if (lead) {
    if (isNew) releaseWait(lead.root, lead.effort);
    // A new lead has its brief as its prompt.
    return input.source === "startup" ? null : { additionalContext: await briefLead(lead) };
  }
  const root = await orchestratedRoot(input);
  if (!root) return null;
  if (isNew) releaseWait(root);
  // An update of the plugin moves the folder that the count runs from.
  const warnings = await setUpBoard(ownPane()!, root);
  try {
    const [view, cooks] = await Promise.all([
      deriveState(root, { checkBudgetMs: CHECK_BUDGET_MS }),
      cookTree(root),
    ]);
    view.warnings.unshift(...warnings);
    const brief = renderRebrief(view, readEvents(root), await isWaiting(root), cooks);
    return { additionalContext: brief };
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    const sections = [
      renderRole(),
      renderWait(await isWaiting(root)),
      `Soyer could not work out the project's status: ${reason}. Tell the user.`,
      ...warnings.map((warning) => `Warning: ${warning}`),
    ];
    return { additionalContext: sections.join("\n\n") };
  }
});

async function briefLead({ root, effort }: Pane): Promise<string> {
  const panes = await listPanes();
  const events = readEvents(root)
    .map(({ event }) => event)
    .filter((event) => listener(event, root, panes)?.effort === effort);
  return rebriefLead(root, effort, events, CHECK_BUDGET_MS);
}
