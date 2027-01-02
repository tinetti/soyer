import type { Pane } from "../../src/tmux.ts";

/** A pane as tmux would describe it, without any of Soyer's tags but these. */
export const pane = (id: string, values: Partial<Pane> = {}): Pane => ({
  ...{ id, windowId: "@0", session: "0", window: "w", dead: false, role: "", root: "" },
  ...{ task: "", leg: "", state: "", attempt: "", windowRoot: "", windowTask: "" },
  ...{ windowCooks: "", turn: "", startedAt: "", settling: "", reported: "", pid: 1 },
  ...{ number: "", cook: "", told: "", toldWho: "", news: "" },
  ...{ orchestrator: "", follows: "", sessionId: "$0", need: "", since: "", seen: "" },
  ...{ deadAt: "" },
  ...values,
});
