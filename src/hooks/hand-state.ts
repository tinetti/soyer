import type { NeedCode } from "../board.ts";
import { isLaunched, isSoyer } from "../cooks.ts";
import { changeState, registerCook } from "../tmux.ts";
import { answer, ownCook, promptCode } from "./input.ts";

const event = process.argv[2] ?? "";

// Notes what a session that the user opened is doing. worker-state.ts does this for launched cooks.
await answer(event, async (input) => {
  const own = await ownCook(input);
  if (!own) return null;
  const pane = { ...own.pane, cook: String(own.pid) };
  if (isLaunched(pane) || isSoyer(pane)) return null;
  // cook.sh runs at the same time, and may not have done this yet. At a start it has to come first,
  // because it reads what this pane was told before that is cleared. It clears the state as well.
  if (event !== "SessionStart") await registerCook(pane.id, own.pid);

  // Not if another claude has registered here since.
  const change = (state: string, when = "1", code?: NeedCode) =>
    changeState(pane.id, state, {
      when: `#{&&:#{==:#{@soyer_cook},${own.pid}},${when}}`,
      need: code && { code, since: Math.floor(Date.now() / 1000) },
    });
  switch (event) {
    case "SessionStart":
      // A session that was compacted goes on with what it was doing.
      if (input.source !== "compact") await change("");
      break;
    case "UserPromptSubmit":
      await change("working");
      break;
    case "PostToolUse":
    case "PostToolUseFailure":
      await change("working", "#{!=:#{@soyer_state},working}");
      break;
    case "PreToolUse":
      await change("attention", "1", promptCode(event, input));
      break;
    case "PermissionRequest":
    case "Notification":
      // One prompt can fire several of these.
      await change("attention", "#{!=:#{@soyer_state},attention}", promptCode(event, input));
      break;
    case "Stop":
    case "StopFailure":
      await change("stopped", "1", "stopped");
  }
  return null;
});
