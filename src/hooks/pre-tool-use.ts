import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { locate } from "../contract.ts";
import { NoMainCheckout } from "../git.ts";
import { judge, type PreToolUseInput, recognise } from "../guard.ts";

/** The first of these folders that belongs to a project with a contract. */
async function findProject(folders: string[]): Promise<{ root: string } | null> {
  for (let folder of new Set(folders)) {
    // A session's folder may have been deleted, along with its worktree.
    while (!existsSync(folder) && folder !== dirname(folder)) folder = dirname(folder);
    try {
      const place = await locate(folder);
      if (place && existsSync(place.path)) return place;
    } catch (error) {
      if (!(error instanceof NoMainCheckout)) throw error;
    }
  }
  return null;
}

// Any error must reach guard.sh as a failure, which blocks the call. So nothing is caught here.
const input = JSON.parse(await Bun.stdin.text()) as PreToolUseInput;
const actions = recognise(input);
if (actions.length > 0) {
  const folders = [String(input.cwd ?? "/"), ...actions.map((action) => action.dir)];
  const verdict = await judge(input, await findProject(folders));
  if (verdict) {
    const output = {
      hookEventName: "PreToolUse",
      permissionDecision: verdict.decision,
      permissionDecisionReason: verdict.reason,
    };
    await Bun.write(Bun.stdout, `${JSON.stringify({ hookSpecificOutput: output })}\n`);
  }
}
// A lookup that ran out of time may still be going, and must not hold up the answer.
process.exit(0);
