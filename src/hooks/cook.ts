import { existsSync } from "node:fs";
import { locate } from "../contract.ts";
import { holderRuns, identify, isLaunched, orchestratorOf, placeText } from "../cooks.ts";
import { COMMAND, isTakeover } from "../render.ts";
import { claimTelling, endRole, listPanes, liveLead, registerCook, tagPane } from "../tmux.ts";
import { answer, ownCook } from "./input.ts";

const event = process.argv[2] ?? "";
/** Differs from any number of news and from any orchestrator, so the next hook tells the cook. */
const LATER = "later";

// Registers the session's claude in its pane, and tells it who the orchestrator is now.
await answer(event, async (input) => {
  const cook = await ownCook(input);
  if (!cook) return null;
  const { pid, table } = cook;
  let { pane, panes } = cook;
  const known = pane.cook === String(pid);
  await registerCook(pane.id, pid);
  /** The project that the session works in, if it has a contract. */
  const project = async () => {
    const place = await locate(String(input.cwd)).catch(() => null);
    return place && existsSync(place.path) ? place.root : "";
  };
  const isNew = input.source === "startup" || input.source === "resume";

  // The role may belong to an earlier claude in this pane. It passes on only along with the brief,
  // in orchestratedRoot. Otherwise a takeover would stop a session that has nothing to do with it.
  if (
    pane.role === "orchestrator" &&
    pane.orchestrator !== String(pid) &&
    !(pane.orchestrator !== "" && holderRuns(pane, table)) &&
    !isTakeover(input.prompt) &&
    (pane.orchestrator !== "" || isNew) &&
    (await project()) !== pane.root
  ) {
    await endRole(pane);
    panes = await listPanes();
    pane = panes.find(({ id }) => id === pane.id) ?? pane;
  }

  // Always the value read along with the panes: a later takeover must still count as news.
  const upToDate = () => tagPane(pane.id, { told: pane.news });
  if (pane.role === "orchestrator") {
    await upToDate();
    return null;
  }
  // This session is about to take over. If it is refused, its next hook tells it.
  if (isTakeover(input.prompt)) return null;

  // A resumed conversation may have been the orchestrator, in this pane or in another one.
  let follows = known ? pane.follows : "";
  if (input.source === "resume" && !isLaunched(pane)) {
    follows = await project();
    await tagPane(pane.id, { follows });
  }
  pane = { ...pane, follows };
  // It may also remember what was said here; any other new claude was told nothing.
  const wasTold = (known || input.source === "resume") && cook.pane.toldWho !== "";
  const orchestrator = orchestratorOf(pane, panes, table);
  const who = identify(orchestrator);
  if (!orchestrator && !isLaunched(pane) && !follows && !wasTold) {
    await upToDate();
    return null;
  }
  // A session that starts, was cleared or was compacted may have forgotten.
  if (event === "SessionStart" && input.source !== "compact" && !isLaunched(pane)) {
    // It may be about to take over, and would read this after the brief that makes it Soyer, because
    // Claude Code puts what is said here after the first prompt. So leave it to the prompt's hook.
    await tagPane(pane.id, { told: LATER, told_who: wasTold ? LATER : "" });
    return null;
  }
  if (event === "SessionStart") await tagPane(pane.id, { told: pane.news, told_who: who });
  else if (!(await claimTelling(pane.id, who, pane.news))) {
    await upToDate();
    return null;
  }
  const lead = liveLead(panes, pane.root, pane.effort);
  return { additionalContext: placeText(pane, orchestrator, lead, COMMAND) };
});
