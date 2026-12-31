import { basename } from "node:path";
import { locate } from "../contract.ts";
import { orchestratorTitle } from "../render.ts";
import { answer, orchestratedRoot } from "./input.ts";

await answer("UserPromptSubmit", async (input) => {
  const cwd = String(input.cwd);
  let root: string | null = null;
  if (/^\/soyer:promote(\s|$)/.test(String(input.prompt))) root = (await locate(cwd))?.root ?? null;
  else if (!input.session_title) root = await orchestratedRoot(cwd);
  return root ? { sessionTitle: orchestratorTitle(basename(root)) } : null;
});
