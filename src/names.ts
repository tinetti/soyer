import type { Effort } from "./contract.ts";

/** The effort's id, which is also its window's and worktree's name. */
export const effortId = (branch: string) => branch.replaceAll("/", "-");

/** What a worker's Claude session is called, such as feat-login/3-build.2 for a second attempt. */
export function sessionName(effort: Effort, legNumber: number, attempt: number): string {
  return numbered(`${effort.id}/${legNumber}-${effort.legs[legNumber - 1]!.id}`, attempt);
}

/** What the session of an effort's lead is called, such as feat-login/lead. */
export const leadName = (effort: string, attempt: number) => numbered(`${effort}/lead`, attempt);

const numbered = (name: string, attempt: number) => (attempt > 1 ? `${name}.${attempt}` : name);
