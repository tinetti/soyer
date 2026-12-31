import type { Effort } from "./contract.ts";

/** The effort's id, which is also its window's and worktree's name. */
export const effortId = (branch: string) => branch.replaceAll("/", "-");

/** What a worker's Claude session is called, such as feat-login/3-build.2 for a second attempt. */
export function sessionName(effort: Effort, legNumber: number, attempt: number): string {
  const name = `${effort.id}/${legNumber}-${effort.legs[legNumber - 1]!.id}`;
  return attempt > 1 ? `${name}.${attempt}` : name;
}
