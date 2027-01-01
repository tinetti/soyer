import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { nextVersion, setVersion, VERSION_FILES } from "../scripts/version.ts";
import { PLUGIN_ROOT } from "./helpers/fixture.ts";

const read = (file: string) => readFileSync(join(PLUGIN_ROOT, file), "utf8");

test("the next version follows from the commits since the last release", () => {
  expect(nextVersion("0.1.0", ["docs: a", "fix: b"])).toBe("0.1.1");
  expect(nextVersion("0.1.4", ["fix: a", "feat: b (#2)"])).toBe("0.2.0");
  expect(nextVersion("0.1.4", ["feat(wait): a"])).toBe("0.2.0");
  expect(nextVersion("1.2.3", ["feat: a", "fix!: b"])).toBe("2.0.0");
});

test("a breaking change stays within 0.x", () => {
  expect(nextVersion("0.2.3", ["feat(cli)!: a"])).toBe("0.3.0");
});

test("the next version can be given", () => {
  expect(nextVersion("0.2.3", ["feat: a"], "patch")).toBe("0.2.4");
  expect(nextVersion("0.2.3", ["fix: a"], "minor")).toBe("0.3.0");
  expect(nextVersion("0.2.3", ["fix: a"], "major")).toBe("1.0.0");
  expect(nextVersion("0.2.3", ["fix: a"], "0.10.0")).toBe("0.10.0");
});

test("refuses a version that is not later, or nothing to release", () => {
  expect(() => nextVersion("0.2.3", ["fix: a"], "0.2.3")).toThrow("not after 0.2.3");
  expect(() => nextVersion("0.10.0", ["fix: a"], "0.9.9")).toThrow("not after 0.10.0");
  expect(() => nextVersion("0.2.3", ["fix: a"], "0.3")).toThrow("not major, minor, patch");
  expect(() => nextVersion("0.2.3", [])).toThrow("nothing has merged");
});

test("changes the version only where a file names it once", () => {
  expect(setVersion('{\n  "version": "0.1.0"\n}', "0.1.0", "0.2.0")).toContain('"0.2.0"');
  expect(() => setVersion("{}", "0.1.0", "0.2.0")).toThrow("exactly once");
});

test("every file names the same version, and only the marketplace lists the plugin", () => {
  const versions = VERSION_FILES.map((file) => JSON.parse(read(file)).version);
  expect(new Set(versions).size).toBe(1);
  // A second manifest would have a version of its own to go stale.
  expect(existsSync(join(PLUGIN_ROOT, ".claude-plugin/marketplace.json"))).toBe(false);
});
