import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { PLUGIN_ROOT } from "./helpers/fixture.ts";

const files = (pattern: string) => [...new Bun.Glob(pattern).scanSync(PLUGIN_ROOT)];
const read = (file: string) => readFileSync(join(PLUGIN_ROOT, file), "utf8");

/** The text in a source file's strings, without names such as roles, tags and subcommands. */
function sentences(file: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      if (/\s/.test(node.text)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest));
  return found;
}

// The one phrase that explains what Soyer is. Everywhere else, it goes by its name.
const offends = (text: string) =>
  /\borchestrator\b/i.test(text.replaceAll("Soyer, the orchestrator of", ""));

test("what people and sessions read calls the orchestrator Soyer", () => {
  const sources = files("src/**/*.ts");
  const prose = ["README.md", ...files("commands/*.md"), "hooks/hooks.json"];
  expect(sources.length).toBeGreaterThan(0);
  const offending = [
    ...sources.flatMap((file) =>
      sentences(file)
        .filter(offends)
        .map((text) => `${file}: ${text}`),
    ),
    ...prose.flatMap((file) =>
      read(file)
        .split("\n")
        .filter((line) => !line.startsWith("!`") && offends(line))
        .map((text) => `${file}: ${text}`),
    ),
    ...read(".claude-plugin/plugin.json")
      .split("\n")
      .filter((line) => line.includes('"description"') && offends(line)),
  ];
  expect(offending).toEqual([]);
});

test("an effort is called a task everywhere", () => {
  const all = [
    ...["README.md", ".claude-plugin/plugin.json", "bin/worker.sh"],
    ...["src/**/*.ts", "commands/*.md", "hooks/*"].flatMap(files),
  ];
  const offending = all.flatMap((file) =>
    read(file)
      .split("\n")
      // claude's own option keeps its name.
      .filter((line) => /effort|\ban task/i.test(line.replaceAll("--effort", "")))
      .map((line) => `${file}: ${line.trim()}`),
  );
  expect(offending).toEqual([]);
});
