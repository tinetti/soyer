import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseJson } from "./contract.ts";

/** What each setting does while it is on. All of them are off until the user turns them on. */
const SETTINGS = {
  "auto-finish-merged":
    "once an effort's PR is merged, Soyer removes its worktree and closes its panes without asking. " +
    "Files that git ignores, such as .env.local, are deleted with the worktree. The branch is kept, " +
    "and finish refuses if the worktree has uncommitted changes or untracked files",
};

export type Setting = keyof typeof SETTINGS;

export const isSetting = (name: string): name is Setting => Object.hasOwn(SETTINGS, name);

const settingsPath = () =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "soyer", "settings.json");

/** The user's settings, which hold in all of their projects. */
function read(): Partial<Record<Setting, boolean>> {
  const path = settingsPath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    const found = parseJson(text);
    if (typeof found !== "object" || found === null || Array.isArray(found))
      throw new Error("it must be a JSON object");
    for (const [name, value] of Object.entries(found))
      if (isSetting(name) && typeof value !== "boolean")
        throw new Error(`${name} must be true or false`);
    return found;
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    throw new Error(`${path}: ${reason}. Fix or delete it`, { cause: error });
  }
}

/** Settings that can't be read count as off, so that Soyer asks. */
export function isOn(setting: Setting): boolean {
  try {
    return read()[setting] === true;
  } catch {
    return false;
  }
}

/** Shows every setting, or changes one first. */
export function config(...args: string[]): string {
  const [name, value] = args;
  const settings = read();
  if (name !== undefined) {
    if (!isSetting(name) || (value !== "on" && value !== "off") || args.length > 2)
      throw new Error(
        `usage: config [<setting> on|off]. The settings are: ${Object.keys(SETTINGS).join(", ")}`,
      );
    settings[name] = value === "on";
    write(settings);
  }
  const lines = Object.entries(SETTINGS).map(
    ([setting, effect]) =>
      `${setting}: ${settings[setting as Setting] ? "on" : "off"}\n  While on, ${effect}.`,
  );
  return [`Settings for all your projects, in ${settingsPath()}:`, ...lines].join("\n");
}

function write(settings: object): void {
  const path = settingsPath();
  const temporary = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
