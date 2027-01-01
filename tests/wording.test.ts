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
    ...[".claude-plugin/plugin.json", ".claude-plugin/marketplace.json"].flatMap((file) =>
      read(file)
        .split("\n")
        .filter((line) => line.includes('"description"') && offends(line))
        .map((text) => `${file}: ${text}`),
    ),
  ];
  expect(offending).toEqual([]);
});
