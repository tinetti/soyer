import { MODELS, REASONING } from "./contract.ts";

/**
 * What the text after the options is: the cook's prompt, a request for Claude to write one from, or
 * a command whose output is one. With "suggested", the prompt is the command that Claude suggested
 * last.
 */
export type Form = "prompt" | "request" | "suggested" | "command";

export interface Request {
  form: Form;
  /** Whether Claude also writes a brief. */
  handoff: boolean;
  /** What follows the options, as typed. Empty for "suggested". */
  text: string;
  /** Whether the word claude was left out of the text. */
  shortened?: true;
  /** The branch. */
  name?: string;
  focus: boolean;
  model?: (typeof MODELS)[number];
  reasoning?: (typeof REASONING)[number];
}

/**
 * Whether this prompt has to come first, because Claude Code may run it as a command. It tells "/dev
 * start" from "/tmp is full" itself: a command that exists wins, and else a path is plain text.
 */
export const isSlashCommand = (prompt: string) => /^\/[\w:-]+(\s|$)/.test(prompt);

/** Whether a cook with this prompt would start another cook. */
export const startsCook = (prompt: string) => /^\/soyer:cook(\s|$)/.test(prompt);

/** Whether a word that starts with < is a tag, such as <Header>, and not a request. */
const isTag = (word: string) => /^<[^\s<>]+>/.test(word);

const USAGE =
  "usage: /soyer:cook [--low|--medium|--high|--xhigh|--max] [--opus|--sonnet|--haiku|--fable] " +
  "[--name <branch>] [--focus] [--handoff] <prompt>, < <request>, < /<command> or ^";

const PLACES = [
  ...["--above", "--below", "--left", "--right", "--north", "--south", "--east", "--west"],
  ...["--window", "--here", "--worktree"],
];

/** Reads what was typed after /soyer:cook. Throws an Error that says what to type instead. */
export function parseRequest(raw: string): Request {
  const options: Pick<Request, "name" | "focus" | "model" | "reasoning"> = { focus: false };
  let handoff = false;
  let rest = raw.trim();
  const request = (form: Form, text: string): Request => {
    if (startsCook(text))
      throw new Error("the cook would start another one; leave out the second /soyer:cook");
    return { form, handoff, text, ...options };
  };

  while (rest) {
    const word = firstWord(rest);
    const after = rest.slice(word.length).trimStart();
    const model = MODELS.find((name) => word === `--${name}`);
    const reasoning = REASONING.find((level) => word === `--${level}`);

    if (word === "--name") {
      if (options.name !== undefined) throw new Error("--name was given twice; give one");
      const { name, length } = readName(after);
      options.name = name;
      rest = after.slice(length).trimStart();
      continue;
    } else if (word === "--focus") options.focus = true;
    else if (word === "--handoff") handoff = true;
    else if (model) {
      if (options.model) throw new Error("there are two model flags; give one");
      options.model = model;
    } else if (reasoning) {
      if (options.reasoning) throw new Error("there are two reasoning flags; give one");
      options.reasoning = reasoning;
    } else if (word === "--sh" || word === "--")
      throw new Error(`${word} opens programs, not cooks; use /tmux:pane for that`);
    else if (PLACES.includes(word))
      throw new Error(`Soyer decides the window and the folder; leave ${word} out`);
    else if (word.startsWith("-"))
      throw new Error(
        `unknown flag ${word}; if it belongs to the prompt, put quotes around all of that. ${USAGE}`,
      );
    else if (word === "^" && !after) {
      if (handoff) throw new Error("--handoff cannot be combined with ^; leave one of them out");
      return request("suggested", "");
    } else if (word.startsWith("<") && !isTag(word)) {
      const text = rest.slice(1).trimStart();
      if (!text) throw new Error("< needs text after it: what the cook should do");
      return request(isSlashCommand(text) ? "command" : "request", text);
    } else {
      const text = unquote(word === "claude" ? withoutClaude(after) : rest);
      if (!text) break;
      return { ...request("prompt", text), ...(word === "claude" && { shortened: true }) };
    }
    rest = after;
  }
  if (handoff) throw new Error("--handoff needs text after it: what the cook should do");
  throw new Error(
    `there is no prompt. ${USAGE}. If you typed a /command after /soyer:cook, Claude Code ran it ` +
      "separately; use /soyer:cook < run /command",
  );
}

const firstWord = (text: string) => /^\S*/.exec(text)![0];

/** Reads the value of --name, and how much of the text it takes. */
function readName(text: string): { name: string; length: number } {
  const quoteMark = /^['"]/.exec(text)?.[0];
  const needsValue = "--name needs a value: the branch, such as fix/login";
  if (!quoteMark) {
    const name = firstWord(text);
    if (!name || /^[<-]/.test(name)) throw new Error(needsValue);
    return { name, length: name.length };
  }
  const end = text.indexOf(quoteMark, 1);
  if (end === -1 || /^\S/.test(text.slice(end + 1)))
    throw new Error("the quotes around the value of --name do not match; close them, or use none");
  const name = text.slice(1, end);
  if (!name.trim() || name.startsWith("-")) throw new Error(needsValue);
  return { name, length: end + 1 };
}

/** People type the program's name out of habit. */
function withoutClaude(text: string): string {
  if (text.startsWith("-"))
    throw new Error("claude's own options are not supported; leave out claude and its options");
  return text;
}

/**
 * Takes off one pair of quotes that encloses all of the text. Double quotes stay if they hold
 * anything that a shell would read in them, because then they are likely part of it.
 */
function unquote(text: string): string {
  const single = /^'([^']*(?:'\\''[^']*)*)'$/.exec(text)?.[1];
  return single?.replaceAll("'\\''", "'") ?? /^"([^"`$\\]*)"$/.exec(text)?.[1] ?? text;
}
