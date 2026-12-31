import { run } from "./run.ts";

export async function checkPrereqs(): Promise<{ missing: string[]; warnings: string[] }> {
  const installed = (tool: string) => Bun.which(tool, { PATH: process.env.PATH }) !== null;
  const missing = ["tmux", "git", "claude"].filter((tool) => !installed(tool));
  if (!installed("gh"))
    return { missing, warnings: ["gh is not installed, so Soyer cannot see pull requests"] };
  const auth = await run(["gh", "auth", "status"]);
  const warnings =
    auth.code === 0
      ? []
      : ["gh cannot reach GitHub, so Soyer cannot see pull requests. Try gh auth login"];
  return { missing, warnings };
}
