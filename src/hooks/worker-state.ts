import { spawn } from "node:child_process";
import { join } from "node:path";
import { about, writeEvent } from "../events.ts";
import { settleLeadArgs } from "../lead.ts";
import { saveReport } from "../reports.ts";
import { settleArgs } from "../settle.ts";
import { changeState, isLead, listPanes, ownPane } from "../tmux.ts";
import { answer, promptCode } from "./input.ts";

const PLUGIN_ROOT = join(import.meta.dir, "..", "..");
const event = process.argv[2] ?? "";

await answer(event, async (input) => {
  const {
    SOYER_ROOT: root,
    SOYER_EFFORT: effort,
    SOYER_LEG: leg,
    SOYER_LEAD: leads,
    ...env
  } = process.env;
  const pane = (await listPanes()).find((candidate) => candidate.id === ownPane());
  if (!root || !effort || pane?.root !== root || pane.effort !== effort) return null;
  const lead = isLead(pane);
  if (lead ? !leads : !leg || pane.leg !== leg) return null;

  switch (event) {
    case "SessionStart":
    case "UserPromptSubmit":
      await changeState(pane.id, "working");
      break;
    case "PostToolUse":
    case "PostToolUseFailure":
      // Also while its check runs or after it passed: then the turn went on without a new prompt.
      await changeState(pane.id, "working", {
        when: "#{||:#{!=:#{@soyer_state},working},#{@soyer_settling}}",
      });
      break;
    case "PreToolUse":
    case "PermissionRequest":
    case "Notification": {
      // One prompt can fire several of these, and only the first is news. The state alone can't tell
      // them from a new prompt, because nothing may fire when the user denies one.
      const repeats =
        input.notification_type === "permission_prompt" ||
        (event === "PermissionRequest" && input.tool_name === "AskUserQuestion");
      const when = repeats ? "#{!=:#{@soyer_state},attention}" : "1";
      const need = { code: promptCode(event, input), since: Math.floor(Date.now() / 1000) };
      if ((await changeState(pane.id, "attention", { when, need })) !== null)
        writeEvent(root, { kind: "waiting", ...about(pane), ...question(input) });
      break;
    }
    case "Stop":
    case "StopFailure": {
      const settling = String(Math.floor(Date.now() / 1000));
      const turn = await changeState(pane.id, "working", { settling });
      if (turn === null) break;
      const job = { root, effort, leg: pane.leg, pane: pane.id, attempt: pane.attempt, turn };
      const args = lead ? settleLeadArgs(job) : settleArgs(job);
      // Without the worker's variables, so that a check that runs claude is not taken for the worker.
      spawn(process.execPath, ["src/cli.ts", ...args], {
        cwd: PLUGIN_ROOT,
        env,
        detached: true,
        stdio: "ignore",
      }).unref();
      // StopFailure has an error there. Last, because failing to save it must not stop the check.
      const said = input.last_assistant_message;
      if (event === "Stop" && !lead && typeof said === "string" && said.trim())
        saveReport(root, effort, pane.leg, said);
    }
  }
  return null;
});

function question(input: Record<string, unknown>): { detail?: string } {
  if (event === "Notification") return input.message ? { detail: String(input.message) } : {};
  if (input.tool_name === "AskUserQuestion") return { detail: "it asked a question" };
  return input.tool_name ? { detail: `it wants to use ${input.tool_name}` } : {};
}
