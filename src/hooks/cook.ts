import { identify, isLaunched, orchestratorOf, placeText } from "../cooks.ts";
import { COMMAND, isTakeover } from "../render.ts";
import { claimTelling, liveLead, registerCook, tagPane } from "../tmux.ts";
import { answer, ownCook } from "./input.ts";

const event = process.argv[2] ?? "";

// Registers the session's claude in its pane, and tells it who the orchestrator is now.
await answer(event, async (input) => {
  const cook = await ownCook(input);
  if (!cook) return null;
  const { pane, pid, panes, table } = cook;
  await registerCook(pane.id, pid);

  // Always the value read along with the panes: a later takeover must still count as news.
  const upToDate = () => tagPane(pane.id, { told: pane.news });
  if (pane.role === "orchestrator") {
    await upToDate();
    return null;
  }
  // This session is about to take over. If it is refused, its next hook tells it.
  if (isTakeover(input.prompt)) return null;

  // A resumed conversation may remember what was said here; any other new claude was told nothing.
  const sameConversation = pane.cook === String(pid) || input.source === "resume";
  const orchestrator = orchestratorOf(pane, panes, table);
  const who = identify(orchestrator);
  if (!orchestrator && !isLaunched(pane) && !(sameConversation && pane.toldWho)) {
    await upToDate();
    return null;
  }
  // A session that starts, was cleared or was compacted may have forgotten.
  if (event === "SessionStart") await tagPane(pane.id, { told: pane.news, told_who: who });
  else if (!(await claimTelling(pane.id, who, pane.news))) {
    await upToDate();
    return null;
  }
  const lead = liveLead(panes, pane.root, pane.effort);
  return { additionalContext: placeText(pane, orchestrator, lead, COMMAND) };
});
