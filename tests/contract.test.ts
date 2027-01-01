import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { apply, load, locate, save, update, validate, type Contract } from "../src/contract.ts";
import { CLI, closeAll, createFixture, effort, leg, TEST_TIMEOUT } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const contract = (over: Partial<Contract> = {}): Contract => ({
  version: 1,
  project: "demo",
  goal: "",
  efforts: [],
  decisions: [],
  ...over,
});

describe("validate", () => {
  test("accepts zero, one and three efforts", () => {
    for (const branches of [[], ["feat/a"], ["feat/a", "fix/b/c", "docs"]]) {
      const value = contract({ efforts: branches.map((branch) => effort(branch)) });
      expect(validate(JSON.parse(JSON.stringify(value)))).toEqual(value);
    }
  });

  test("accepts an effort with a tmux session", () => {
    const value = contract({ efforts: [{ ...effort("feat/a"), session: "my work" }] });
    expect(validate(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  test("accepts a note", () => {
    const value = contract({ note: { at: "2026-01-01T12:00:00.000Z", text: "Waiting for CI" } });
    expect(validate(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  const good = effort("feat/a");
  const cases: [string, unknown, string][] = [
    ["not an object", [], "contract must be an object"],
    ["another version", { ...contract(), version: 2 }, "version must be 1"],
    ["a missing goal", { ...contract(), goal: undefined }, "goal must be a string"],
    ["an unknown field", { ...contract(), effort: [] }, "effort is not a known field"],
    ["efforts not a list", { ...contract(), efforts: {} }, "efforts must be a list"],
    ["no legs", contract({ efforts: [{ ...good, legs: [] }] }), "efforts[0].legs"],
    [
      "an empty session",
      contract({ efforts: [{ ...good, session: " " }] }),
      "efforts[0].session must be a non-empty string",
    ],
    [
      "a session with a line break",
      contract({ efforts: [{ ...good, session: "a\nb" }] }),
      "efforts[0].session must not have control characters",
    ],
    [
      "an id that does not match",
      contract({ efforts: [{ ...good, id: "a" }] }),
      'efforts[0].id must be "feat-a"',
    ],
    [
      "two branches with one id",
      contract({ efforts: [effort("feat/a-b"), effort("feat-a/b")] }),
      "efforts[1].id repeats",
    ],
    [
      "ids that differ only in case",
      contract({ efforts: [effort("feat/a"), effort("Feat/a")] }),
      "efforts[1].id repeats",
    ],
    [
      "repeated leg ids",
      contract({ efforts: [effort("feat/a", [leg("x"), leg("x")])] }),
      "efforts[0].legs[1].id repeats",
    ],
    [
      "a leg id that is not kebab-case",
      contract({ efforts: [effort("feat/a", [leg("My Leg")])] }),
      "efforts[0].legs[0].id",
    ],
    [
      "an empty check",
      contract({ efforts: [effort("feat/a", [leg("x", " ")])] }),
      "efforts[0].legs[0].check",
    ],
    [
      "an absolute file",
      contract({ efforts: [{ ...good, files: ["src/", "/etc"] }] }),
      "efforts[0].files[1]",
    ],
    [
      "a decision without a reason",
      { ...contract(), decisions: [{ at: "2026-01-01", decision: "x" }] },
      "decisions[0].why",
    ],
    ["a note that is only text", { ...contract(), note: "x" }, "note must be an object"],
    [
      "a note without text",
      { ...contract(), note: { at: "2026-01-01T12:00:00.000Z", text: " " } },
      "note.text",
    ],
    ["a note without a time", { ...contract(), note: { at: "noon", text: "x" } }, "note.at"],
  ];
  for (const [name, value, message] of cases)
    test(`rejects ${name}`, () => expect(() => validate(value)).toThrow(message));

  for (const branch of ["-D", "a b", "a..b", "/a", "a/", "a//b", "a.lock", ".a", "a~1", "a/.b"])
    test(`rejects the branch ${branch}`, () =>
      expect(() => validate(contract({ efforts: [effort(branch)] }))).toThrow(
        "efforts[0].branch is not a valid branch name",
      ));
});

describe("locate", () => {
  test("finds the main checkout from itself, a subfolder and a linked worktree", async () => {
    const fx = createFixture();
    const worktree = fx.addWorktree(effort("feat/a"));
    mkdirSync(join(fx.repo, "sub"));
    for (const cwd of [fx.repo, join(fx.repo, "sub"), worktree])
      expect(await locate(cwd)).toEqual({ root: fx.repo, path: fx.contractPath });
  });

  test("returns null outside a repo", async () => {
    expect(await locate(createFixture().root)).toBeNull();
  });

  test("refuses a bare repo and a submodule", async () => {
    const fx = createFixture();
    fx.git(["init", "-q", "--bare", join(fx.root, "bare", ".git")]);
    await expect(locate(join(fx.root, "bare"))).rejects.toThrow("main checkout");
    fx.git(["init", "-q", "other"], fx.root);
    const other = join(fx.root, "other");
    fx.git(["commit", "-q", "--allow-empty", "-m", "x"], other);
    fx.git(["-c", "protocol.file.allow=always", "submodule", "add", "-q", other, "sub"]);
    await expect(locate(join(fx.repo, "sub"))).rejects.toThrow("main checkout");
  });
});

describe("load and save", () => {
  test("round-trips, and leaves no temporary file", async () => {
    const fx = createFixture();
    const value = contract({ efforts: [effort("feat/a")] });
    mkdirSync(dirname(fx.contractPath));
    save(fx.contractPath, value);
    expect(await load(fx.contractPath)).toEqual(value);
    expect(readdirSync(dirname(fx.contractPath))).toEqual(["contract.json"]);
  });

  test("names malformed JSON", async () => {
    const fx = createFixture();
    fx.writeContract({});
    writeFileSync(fx.contractPath, "{nope");
    await expect(load(fx.contractPath)).rejects.toThrow("not valid JSON");
  });

  test("refuses a contract that git tracks", async () => {
    const fx = createFixture();
    fx.writeContract({});
    fx.git(["add", "-f", ".soyer/contract.json"]);
    await expect(load(fx.contractPath)).rejects.toThrow("git tracks");
  });

  test("refuses other spellings that reach the same folder", async () => {
    for (const spelling of [".Soyer", ".\u017Foyer"]) {
      const fx = createFixture();
      mkdirSync(join(fx.repo, spelling));
      writeFileSync(join(fx.repo, spelling, "contract.json"), "{}");
      fx.git(["add", "-f", spelling]);
      await expect(load(fx.contractPath)).rejects.toThrow("git tracks");
    }
  });

  test("refuses a tracked symlink", async () => {
    const fx = createFixture();
    mkdirSync(join(fx.repo, "innocent"));
    writeFileSync(join(fx.repo, "innocent", "contract.json"), JSON.stringify(contract()));
    symlinkSync("innocent", join(fx.repo, ".soyer"));
    fx.git(["add", "-A"]);
    await expect(load(fx.contractPath)).rejects.toThrow("git tracks");
  });
});

describe("apply", () => {
  test("adds and replaces efforts, sets the goal and appends dated decisions", () => {
    const before = contract({
      efforts: [effort("feat/a"), effort("feat/b")],
      decisions: [{ at: "2020-01-01", decision: "old", why: "x" }],
    });
    const snapshot = structuredClone(before);
    const replacement = effort("feat/a", [leg("only")]);
    const after = apply(before, {
      goal: "New goal",
      efforts: [replacement, effort("feat/c")],
      decisions: [{ decision: "new", why: "y", effort: "feat-a" }],
    });
    expect(after.goal).toBe("New goal");
    expect(after.efforts).toEqual([replacement, effort("feat/b"), effort("feat/c")]);
    expect(after.decisions).toHaveLength(2);
    expect(after.decisions[1]).toMatchObject({ decision: "new", why: "y", effort: "feat-a" });
    expect(after.decisions[1]!.at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(before).toEqual(snapshot);
  });

  test("an empty change changes nothing", () => {
    expect(apply(contract(), {})).toEqual(contract());
  });

  test("a note replaces the earlier one, and is dated now", () => {
    const before = contract({ note: { at: "2020-01-01T00:00:00.000Z", text: "old" } });
    const started = Date.now();
    const { note } = apply(before, { note: "Waiting for CI\nThen merge" });
    expect(note!.text).toBe("Waiting for CI\nThen merge");
    expect(Date.parse(note!.at)).toBeGreaterThanOrEqual(started);
    expect(Date.parse(note!.at)).toBeLessThanOrEqual(Date.now());
  });

  test("a change without a note leaves the saved one alone", () => {
    const before = contract({ note: { at: "2020-01-01T00:00:00.000Z", text: "old" } });
    expect(apply(before, { goal: "New goal" }).note).toEqual(before.note);
  });

  test("an empty note removes the saved one", () => {
    const before = contract({ note: { at: "2020-01-01T00:00:00.000Z", text: "old" } });
    for (const note of ["", " \n"]) expect(apply(before, { note })).toEqual(contract());
  });

  test("rejects bad changes by name", () => {
    expect(() => apply(contract(), { decision: [] })).toThrow("decision is not a known field");
    for (const note of [null, 1, { at: "2020-01-01T00:00:00.000Z", text: "x" }])
      expect(() => apply(contract(), { note })).toThrow("note must be a string");
    expect(() => apply(contract(), { efforts: "x" })).toThrow("efforts must be a list");
    expect(() => apply(contract(), { efforts: [effort("a/b-c"), effort("a-b/c")] })).toThrow(
      "repeats",
    );
    expect(() =>
      apply(contract({ efforts: [effort("a/b-c")] }), { efforts: [effort("a-b/c")] }),
    ).toThrow("already used by branch a/b-c");
  });

  test("the command saves good input and leaves the file alone on bad input", () => {
    const fx = createFixture();
    fx.writeContract({});
    const good = fx.cli(["apply"], { input: JSON.stringify({ efforts: [effort("feat/a")] }) });
    expect(good.code).toBe(0);
    const saved = readFileSync(fx.contractPath, "utf8");
    expect(JSON.parse(saved).efforts).toEqual([effort("feat/a")]);
    for (const input of ["", "{nope", JSON.stringify({ efforts: [{ id: "x" }] })]) {
      const bad = fx.cli(["apply"], { input });
      expect(bad.code).toBe(1);
      expect(bad.stderr).toStartWith("soyer: ");
      expect(readFileSync(fx.contractPath, "utf8")).toBe(saved);
    }
  });

  test("concurrent commands lose nothing", async () => {
    const fx = createFixture();
    fx.writeContract({});
    const names = Array.from({ length: 8 }, (_, index) => `decision ${index}`);
    const codes = await Promise.all(
      names.map((decision) => {
        const change = JSON.stringify({ decisions: [{ decision, why: "x" }] });
        const env = { ...process.env };
        return Bun.spawn([...CLI, "apply"], { cwd: fx.repo, env, stdin: Buffer.from(change) })
          .exited;
      }),
    );
    expect(codes).toEqual(names.map(() => 0));
    const saved = (await load(fx.contractPath)).decisions.map(({ decision }) => decision);
    expect(saved.sort()).toEqual(names);
    expect(readdirSync(dirname(fx.contractPath))).toEqual(["contract.json"]);
  });

  test("a lock left behind is named, and nothing is saved", async () => {
    const fx = createFixture();
    fx.writeContract({});
    const lock = `${fx.contractPath}.lock`;
    writeFileSync(lock, "");
    await expect(update(fx.contractPath, { goal: "x" }, 50)).rejects.toThrow(lock);
    expect((await load(fx.contractPath)).goal).toBe("Ship it");
    expect(existsSync(lock)).toBe(true);
  });

  test("the command needs a promoted project", () => {
    const fx = createFixture();
    const result = fx.cli(["apply"], { input: "{}" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("/soyer:soyer");
    expect(existsSync(fx.contractPath)).toBe(false);
  });
});
