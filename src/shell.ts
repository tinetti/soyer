/** Writes a word so that a shell reads it as it is. */
export const quote = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** One command of a script, with its quotes removed. */
export interface Command {
  words: string[];
  /** The text of a heredoc or here-string. */
  stdin?: string;
}

/** Stands in for the output of a substitution. */
const UNKNOWN = "$()";

/**
 * Every command in a shell script, including those inside substitutions, but not text that is only
 * quoted. It covers what people and Claude write, and is not a full shell parser.
 */
export function parseCommands(script: string): Command[] {
  const commands: Command[] = [];
  const heredocs: { command: Command; end: string; quoted: boolean; tabs: boolean }[] = [];
  let at = 0;

  /**
   * Reads commands up to an unquoted closing character, or to the end. Arithmetic is read in the
   * same way, for the substitutions in it, but its `<<` and `>` are not redirects.
   */
  function readList(closing?: ")", arithmetic = false): void {
    let command: Command = { words: [] };
    let word: string | null = null;
    let quoted = false;
    let redirect: string | null = null;

    const endWord = () => {
      if (word !== null) {
        if (redirect === null) command.words.push(word);
        else if (redirect === "<<<") command.stdin = word;
        else if (redirect === "<<" || redirect === "<<-")
          heredocs.push({ command, end: word, quoted, tabs: redirect === "<<-" });
        redirect = null;
      }
      word = null;
      quoted = false;
    };
    const endCommand = () => {
      endWord();
      redirect = null;
      if (command.words.length > 0) commands.push(command);
      command = { words: [] };
    };

    while (at < script.length) {
      const char = script[at]!;
      if (char === "\n") {
        endCommand();
        at++;
        readHeredocs();
      } else if (/\s/.test(char)) {
        endWord();
        at++;
      } else if (char === "#" && word === null) {
        while (at < script.length && script[at] !== "\n") at++;
      } else if (arithmetic && (char === "<" || char === ">")) {
        endWord();
        at++;
      } else if (char === "<" || char === ">") {
        const operator = /^(<<<|<<-|<<|<&|<>|>>|>&|>\||[<>])/.exec(script.slice(at, at + 3))![0];
        // The number in `2>file` is not a word.
        if (word !== null && /^\d+$/.test(word)) word = null;
        endWord();
        at += operator.length;
        if (operator.length === 1 && script[at] === "(") {
          at++;
          readList(")");
          word = UNKNOWN;
        } else redirect = operator;
      } else if (char === "&" && script[at + 1] === ">") {
        endWord();
        at++;
      } else if (char === ";" || char === "&" || char === "|") {
        endCommand();
        at++;
      } else if (char === "(") {
        endCommand();
        const inner = arithmetic || startsArithmetic();
        at++;
        readList(")", inner);
      } else if (char === ")") {
        endCommand();
        at++;
        if (closing) return;
      } else {
        if (char === "'" || char === '"' || char === "\\") quoted = true;
        // A line continuation is nothing at all, not an empty word.
        if (char === "\\" && script[at + 1] === "\n") at += 2;
        else word = (word ?? "") + readPart();
      }
    }
    endCommand();
  }

  /** Whether a `((` starts here that a `))` closes. Otherwise it is one subshell inside another. */
  function startsArithmetic(): boolean {
    if (!script.startsWith("((", at)) return false;
    let depth = 0;
    for (const { 0: token, index } of script
      .slice(at)
      .matchAll(/\\.|'[^']*'|"(?:\\.|[^"\\])*"|[()]/gs)) {
      if (token === "(") depth++;
      else if (token === ")" && --depth === 1) return script[at + index + 1] === ")";
    }
    return false;
  }

  /** Reads one character, quoted string or substitution of a word. */
  function readPart(): string {
    const char = script[at++]!;
    if (char === "\\") return script[at++] ?? "";
    if (char === "'") return readUntilQuote();
    if (char === '"') return readExpanding('"');
    if (char === "$" && script[at] === "'") {
      at++;
      return readUntilQuote(true);
    }
    if (char === "$" && script[at] === '"') return "";
    return char === "$" || char === "`" ? readSubstitution(char) : char;
  }

  function readUntilQuote(escapes = false): string {
    let text = "";
    while (at < script.length && script[at] !== "'") {
      if (escapes && script[at] === "\\") at++;
      text += script[at++] ?? "";
    }
    at++;
    return text;
  }

  function readSubstitution(char: "$" | "`"): string {
    if (char === "$") {
      if (script[at] !== "(") return char;
      const arithmetic = startsArithmetic();
      at++;
      readList(")", arithmetic);
      return UNKNOWN;
    }
    let inner = "";
    while (at < script.length && script[at] !== "`") {
      if (script[at] === "\\" && /[`\\$]/.test(script[at + 1] ?? "")) at++;
      inner += script[at++];
    }
    at++;
    commands.push(...parseCommands(inner));
    return UNKNOWN;
  }

  /** Text in which only substitutions and backslashes are special. */
  function readExpanding(closing?: '"'): string {
    let text = "";
    while (at < script.length) {
      const char = script[at++]!;
      if (char === closing) return text;
      if (char === "\\" && /["\\$`\n]/.test(script[at] ?? "")) {
        const escaped = script[at++]!;
        if (escaped !== "\n") text += escaped;
      } else text += char === "$" || char === "`" ? readSubstitution(char) : char;
    }
    return text;
  }

  function readHeredocs(): void {
    for (const { command, end, quoted, tabs } of heredocs.splice(0)) {
      const lines: string[] = [];
      while (at < script.length) {
        const stop = script.indexOf("\n", at);
        const raw = script.slice(at, stop === -1 ? script.length : stop);
        const line = tabs ? raw.replace(/^\t+/, "") : raw;
        // A delimiter directly before the `)` of a substitution also ends it.
        const last =
          line === end || (line.startsWith(end) && /^\s*\)/.test(line.slice(end.length)));
        at =
          last && line !== end ? at + raw.length - line.length + end.length : at + raw.length + 1;
        if (last) break;
        lines.push(line);
      }
      command.stdin = lines.join("\n");
      if (!quoted) commands.push(...substitutions(command.stdin));
    }
  }

  readList();
  return commands;
}

/** The commands that run when a shell expands this text. */
function substitutions(text: string): Command[] {
  // Double quotes mean nothing in a heredoc, so they are escaped to stay part of the text.
  return parseCommands(`: "${text.replaceAll('"', '\\"')}"`).filter(
    ({ words }) => words[0] !== ":",
  );
}
