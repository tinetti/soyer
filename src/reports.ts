import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** What the cook on a leg said when it last stopped. A leg's id has no dot, so names never clash. */
const reportFile = (root: string, effort: string, leg: string) =>
  join(root, ".soyer", "reports", `${effort}.${leg}.md`);

export function saveReport(root: string, effort: string, leg: string, text: string): void {
  const file = reportFile(root, effort, leg);
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
}

export function readReport(root: string, effort: string, leg: string): string | null {
  try {
    return readFileSync(reportFile(root, effort, leg), "utf8");
  } catch {
    return null;
  }
}

export function removeReport(root: string, effort: string, leg: string): void {
  rmSync(reportFile(root, effort, leg), { force: true });
}
