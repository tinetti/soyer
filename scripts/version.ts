/**
 * Works out a release's version: bun scripts/version.ts <current> [bump] < commit subjects
 * With --set <current> <next>, writes it to the files that name it instead.
 */
import { readFileSync, writeFileSync } from "node:fs";

/** Claude Code installs the version in plugin.json. */
export const VERSION_FILES = ["package.json", ".claude-plugin/plugin.json"];

function parse(version: string): [number, number, number] | null {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return parts && [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}

/** The bump is major, minor, patch or a version. Without one, it follows from the commits. */
export function nextVersion(current: string, subjects: string[], bump = ""): string {
  const now = parse(current);
  if (!now) throw new Error(`${current} is not a version`);
  if (subjects.length === 0) throw new Error(`nothing has merged since ${current}`);
  const [major, minor, patch] = now;
  const versions: Record<string, [number, number, number]> = {
    major: [major + 1, 0, 0],
    minor: [major, minor + 1, 0],
    patch: [major, minor, patch + 1],
  };
  const wanted = bump || infer(subjects, major);
  const next = versions[wanted] ?? parse(wanted);
  if (!next) throw new Error(`${wanted} is not major, minor, patch or X.Y.Z`);
  if ((next[0] - major || next[1] - minor || next[2] - patch) <= 0)
    throw new Error(`${next.join(".")} is not after ${current}`);
  return next.join(".");
}

/** Before 1.0, a breaking change is a minor release. */
function infer(subjects: string[], major: number): string {
  if (subjects.some((subject) => /^[a-z]+(\([^)]*\))?!:/.test(subject)))
    return major === 0 ? "minor" : "major";
  return subjects.some((subject) => /^feat(\([^)]*\))?:/.test(subject)) ? "minor" : "patch";
}

export function setVersion(text: string, current: string, next: string): string {
  const from = `"version": "${current}"`;
  if (text.split(from).length !== 2) throw new Error(`${current} is not named exactly once`);
  return text.replace(from, `"version": "${next}"`);
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === "--set") {
      const [, current = "", next = ""] = args;
      const texts = VERSION_FILES.map((file) =>
        setVersion(readFileSync(file, "utf8"), current, next),
      );
      VERSION_FILES.forEach((file, index) => writeFileSync(file, texts[index]!));
    } else {
      const subjects = (await Bun.stdin.text()).split("\n").filter(Boolean);
      console.log(nextVersion(args[0] ?? "", subjects, args[1]));
    }
  } catch (error) {
    console.error(`release: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
