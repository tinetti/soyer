import { gitlabHost, glabLogin } from "./gitlab.ts";
import { run } from "./run.ts";

/** What Soyer needs, and what it can do without, for the project in `cwd`. */
export async function checkPrereqs(
  cwd: string,
): Promise<{ missing: string[]; warnings: string[] }> {
  const installed = (tool: string) => Bun.which(tool, { PATH: process.env.PATH }) !== null;
  const missing = ["tmux", "git", "claude"].filter((tool) => !installed(tool));
  const gitlab = await gitlabHost(cwd);
  if (gitlab) return { missing, warnings: await checkGlab(gitlab, installed("glab")) };
  if (!installed("gh"))
    return { missing, warnings: ["gh is not installed, so Soyer cannot see pull requests"] };
  const auth = await run(["gh", "auth", "status"]);
  const warnings =
    auth.code === 0
      ? []
      : ["gh cannot reach GitHub, so Soyer cannot see pull requests. Try gh auth login"];
  return { missing, warnings };
}

async function checkGlab(host: string, installed: boolean): Promise<string[]> {
  if (!installed) return ["glab is not installed, so Soyer cannot see merge requests"];
  const auth = await run(["glab", "auth", "status", "--hostname", host]);
  if (auth.code === 0) return [];
  return [
    `glab is not logged in to ${host}, or cannot reach it, so Soyer cannot see merge requests. ${glabLogin(host)}`,
  ];
}
