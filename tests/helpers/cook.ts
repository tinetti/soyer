import { expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Contract, Effort } from "../../src/contract.ts";
import { createFixture, type Fixture, openOrchestrator, type Output } from "./fixture.ts";

/** A project with a live Soyer. */
export async function project(...efforts: Effort[]): Promise<{ fx: Fixture; soyer: string }> {
  const fx = createFixture();
  fx.writeContract({ efforts });
  return { fx, soyer: (await openOrchestrator(fx)).pane };
}

/** What the block of commands/cook.md gives to `order`. */
export const typed = (text: string) => `${text}\nSOYER_COOK_ARGS_COMPLETE\n`;

/** The id of the order that `order` has saved. */
export function orderId(instructions: string): string {
  const id = / cook ([0-9a-f-]{36}) 2>&1 <</.exec(instructions)?.[1];
  if (!id) throw new Error(`no order was saved: ${instructions}`);
  return id;
}

/** Types the command in a pane. Returns the id of its order. */
export function type(fx: Fixture, pane: string, text: string, cwd = fx.repo): string {
  const { code, stdout } = fx.cli(["order"], { pane, cwd, input: typed(text) });
  expect(code).toBe(0);
  return orderId(stdout);
}

/** What Claude sends. */
export const choice = (branch: string, ...more: string[]) =>
  [`branch: ${branch}`, `goal: Goal of ${branch}`, ...more, ""].join("\n");

/** Types the command, and answers as Claude would. */
export const start = (fx: Fixture, pane: string, text: string, input: string): Output =>
  fx.cli(["cook", type(fx, pane, text)], { pane, input });

export const contract = (fx: Fixture) =>
  JSON.parse(readFileSync(fx.contractPath, "utf8")) as Contract;
export const efforts = (fx: Fixture) => contract(fx).efforts;

/** Everything that must stay as it is when nothing was started. */
export const state = (fx: Fixture) => ({
  contract: contract(fx),
  branches: fx.git(["for-each-ref", "--format=%(refname)", "refs/heads"]),
  worktrees: fx.git(["worktree", "list"]),
  folders: readdirSync(fx.repo).includes(".worktrees")
    ? readdirSync(join(fx.repo, ".worktrees"))
    : [],
  windows: fx.layouts(),
});

/** The pane that a reply names. */
export const launchedPane = (reply: string) => / in pane (%\d+)$/m.exec(reply)![1]!;
