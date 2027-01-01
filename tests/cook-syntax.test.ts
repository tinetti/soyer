import { describe, expect, test } from "bun:test";
import { parseRequest, type Request } from "../src/syntax.ts";

const prompt = (text: string, more: Partial<Request> = {}): Request => ({
  ...{ form: "prompt", handoff: false, focus: false, text },
  ...more,
});

const rows: [string, Request][] = [
  ["fix the login redirect", prompt("fix the login redirect")],
  ["--opus --high fix it", prompt("fix it", { model: "opus", reasoning: "high" })],
  ["--max --fable --focus fix", prompt("fix", { model: "fable", reasoning: "max", focus: true })],
  ["--name fix/login fix it", prompt("fix it", { name: "fix/login" })],
  ["--name 'fix/login' fix it", prompt("fix it", { name: "fix/login" })],
  ['--name "fix/login" --low fix', prompt("fix", { name: "fix/login", reasoning: "low" })],
  ["fix it --opus", prompt("fix it --opus")],
  ["'fix it'", prompt("fix it")],
  ['"fix it"', prompt("fix it")],
  ["'it'\\''s'", prompt("it's")],
  ["'one' and 'two'", prompt("'one' and 'two'")],
  ['"one" and "two"', prompt('"one" and "two"')],
  ['"run `x`"', prompt('"run `x`"')],
  ['"cost $5"', prompt('"cost $5"')],
  ['"a\\b"', prompt('"a\\b"')],
  ["claude fix it", prompt("fix it", { shortened: true })],
  ["claude 'fix it'", prompt("fix it", { shortened: true })],
  ["<Header> is too wide", prompt("<Header> is too wide")],
  ["<br/> is missing", prompt("<br/> is missing")],
  ["claudette is a name", prompt("claudette is a name")],
  ["compare a < b", prompt("compare a < b")],
  ["< request", prompt("request", { form: "request" })],
  ["<request", prompt("request", { form: "request" })],
  ["< /command args", prompt("/command args", { form: "command" })],
  ["< /a:b", prompt("/a:b", { form: "command" })],
  ["< /dev start", prompt("/dev start", { form: "command" })],
  ["explain /soyer:cook", prompt("explain /soyer:cook")],
  ["< /etc/hosts is wrong", prompt("/etc/hosts is wrong", { form: "request" })],
  ["--handoff text", prompt("text", { handoff: true })],
  ["--handoff --opus text", prompt("text", { handoff: true, model: "opus" })],
  ["--handoff < request", prompt("request", { form: "request", handoff: true })],
  ["--handoff < /command args", prompt("/command args", { form: "command", handoff: true })],
  ["^", prompt("", { form: "suggested" })],
  ["--opus ^", prompt("", { form: "suggested", model: "opus" })],
  ["^ and more", prompt("^ and more")],
];

const errors: [string, string][] = [
  ["", "Claude Code ran it separately; use /soyer:cook < run /command"],
  ["--opus --focus", "there is no prompt"],
  ["--name fix/login", "there is no prompt"],
  ["claude", "there is no prompt"],
  ["''", "there is no prompt"],
  ["<", "needs text after it"],
  ["--handoff", "needs text after it"],
  ["--handoff <", "needs text after it"],
  ["--handoff ^", "cannot be combined"],
  ["claude --resume x", "claude's own options are not supported"],
  ["--opus /soyer:cook fix it", "leave out the second /soyer:cook"],
  ["/soyer:cook", "leave out the second /soyer:cook"],
  ["< /soyer:cook fix it", "leave out the second /soyer:cook"],
  ["--sh ls", "use /tmux:pane"],
  ["-- ls", "use /tmux:pane"],
  ...["above", "below", "left", "right", "north", "south", "east", "west"].map(
    (side): [string, string] => [`--${side} x`, "Soyer decides the window"],
  ),
  ["--window x", "Soyer decides the window"],
  ["--here x", "Soyer decides the window"],
  ["--worktree x", "Soyer decides the window"],
  ["--dry-run x", "unknown flag --dry-run"],
  ["--name=x y", "unknown flag --name=x"],
  ["--opus --haiku x", "give one"],
  ["--low --max x", "give one"],
  ["--name a --name b x", "give one"],
  ["--name", "--name needs a value"],
  ["--name --opus x", "--name needs a value"],
  ["--name < x", "--name needs a value"],
  ["--name '' x", "--name needs a value"],
  ["--name 'a x", "do not match"],
  ["--name 'a'b x", "do not match"],
];

describe("what is typed", () => {
  test.each(rows)("%s", (raw, expected) => {
    for (const before of ["", "  ", "\n\t"])
      expect(parseRequest(`${before}${raw}`)).toEqual(expected);
  });

  test.each(errors)("%p is refused", (raw, message) => {
    for (const before of ["", "  "]) expect(() => parseRequest(`${before}${raw}`)).toThrow(message);
  });

  // Each row that has text, with more of it that a shell or a careless parser would change.
  test.each([
    "\n\nand\n  then",
    " $(rm x)",
    " $1 ${HOME}",
    " it's",
    " a ` backtick",
    ' --opus < ^ -- \\ "',
  ])("text keeps %p", (more) => {
    for (const [raw, expected] of rows) {
      if (expected.form === "suggested" || /^[^ ]*\s?['"]/.test(raw) || raw.endsWith("'")) continue;
      expect(parseRequest(raw + more)).toEqual({ ...expected, text: expected.text + more });
    }
  });

  test("a long text in an open quote is read at once", () => {
    const text = `'${"a'\\''".repeat(50_000)}`;
    expect(parseRequest(text).text).toBe(text);
  });
});
