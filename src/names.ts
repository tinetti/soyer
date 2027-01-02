import type { Task } from "./contract.ts";

/** The task's id, which is also its window's and worktree's name. */
export const taskId = (branch: string) => branch.replaceAll("/", "-");

/** What a worker's Claude session is called, such as feat-login/3-build.2 for a second attempt. */
export function sessionName(task: Task, legNumber: number, attempt: number): string {
  return numbered(`${task.id}/${legNumber}-${task.legs[legNumber - 1]!.id}`, attempt);
}

/** What the session of a task's lead is called, such as feat-login/lead. */
export const leadName = (task: string, attempt: number) => numbered(`${task}/lead`, attempt);

const numbered = (name: string, attempt: number) => (attempt > 1 ? `${name}.${attempt}` : name);
