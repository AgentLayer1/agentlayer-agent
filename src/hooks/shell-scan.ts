export interface ShellWord {
  /** The word with quotes and escapes removed; a command substitution reads as `$(…)`. */
  text: string;
  /** Holds an unquoted `*`, `?` or `[`, so the shell would expand it. */
  globbed: boolean;
  /** Holds a `$` the shell expands, as opposed to one in single quotes or escaped. */
  expands: boolean;
  /** A redirection such as `>`, `2>&1` or `<<`, as opposed to a word that merely reads like one. */
  operator: boolean;
}

export type ShellJoiner = '&&' | '||' | ';' | '|' | '&' | '\n';

/** PowerShell escapes with a backtick and reads a backslash as a plain character, the separator in its paths. */
export type ShellDialect = 'posix' | 'powershell';

export interface ShellCommand {
  words: ShellWord[];
  /** The shells it runs in, outermost first: `[0]` is the session's shell, each subshell or substitution adds an id. */
  shells: number[];
  /**
   * The separator before it and the shell it was written in. A subshell's first command carries the
   * one before the `(`, which belongs to the enclosing shell; a substitution's first has none.
   */
  joiner?: { separator: ShellJoiner; shell: number };
}

const joined = (pending: ShellJoiner | undefined, separator: ';' | '|' | '&' | '\n'): ShellJoiner => {
  if (separator === '\n') {
    return pending ?? '\n';
  }
  if (pending === '|') {
    return separator === '|' ? '||' : separator === '&' ? '|' : separator;
  }
  return pending === '&' && separator === '&' ? '&&' : separator;
};

const HEREDOC = /^<<-?[ \t]*(["']?)([\w.-]+)\1/;
const REDIRECT = /^(?:&>>?|>\||[<>]+&?(?:\d+-?|-)?)/;

/** Where the line after the heredoc body at `from` starts; `from` when no line closes it, so nothing is hidden. */
const afterHeredoc = (source: string, from: number, delimiter: string): number => {
  const lines = source.slice(from).split('\n');
  const end = lines.findIndex((line) => line.trim() === delimiter);
  return end < 0 ? from : Math.min(source.length, from + lines.slice(0, end + 1).join('\n').length + 1);
};

/**
 * Splits a shell command into its simple commands, the way the shell would: quotes and escapes
 * hold, a subshell or command substitution is its own command one level deeper, and heredoc
 * bodies and comments are dropped. Commands come out in the order they end.
 */
export function scanShell(source: string, dialect: ShellDialect = 'posix'): ShellCommand[] {
  const escape = dialect === 'powershell' ? '`' : '\\';
  const commands: ShellCommand[] = [];
  let lastShell = 0;
  let heredocs: string[] = [];

  const scan = (
    start: number,
    shells: number[],
    closer: string | undefined,
    before?: ShellCommand['joiner'],
    isArithmetic = false
  ): number => {
    let words: ShellWord[] = [];
    let pending = before;
    let text = '';
    let globbed = false;
    let expands = false;
    let inWord = false;
    let quoted = false;
    const endWord = (): void => {
      if (inWord) {
        words.push({ text, globbed, expands, operator: false });
      }
      text = '';
      globbed = false;
      expands = false;
      inWord = false;
    };
    const endCommand = (): void => {
      endWord();
      if (words.length) {
        commands.push({ words, shells, joiner: pending });
        pending = undefined;
      }
      words = [];
    };
    const nested = (from: number, nestedCloser: string): number => {
      inWord = true;
      expands = true;
      text += '$(…)';
      return scan(from, [...shells, ++lastShell], nestedCloser);
    };

    let i = start;
    while (i < source.length) {
      const ch = source[i];
      const next = source[i + 1];
      if (ch === escape && next === '\n') {
        i += 2;
      } else if (ch === escape && (dialect === 'powershell' || !quoted || '$`"\\'.includes(next ?? ''))) {
        text += next ?? '';
        inWord = true;
        i += 2;
      } else if (ch === closer && !quoted) {
        endCommand();
        return i + 1;
      } else if (ch === '$' && next === '(') {
        i = nested(i + 2, ')');
      } else if (ch === '`' && dialect === 'posix') {
        i = nested(i + 1, '`');
      } else if (quoted) {
        quoted = ch !== '"';
        expands ||= ch === '$';
        text += quoted ? ch : '';
        i += 1;
      } else if (ch === '"') {
        quoted = true;
        inWord = true;
        i += 1;
      } else if (ch === "'") {
        const end = source.indexOf("'", i + 1);
        const stop = end < 0 ? source.length : end;
        text += source.slice(i + 1, stop);
        inWord = true;
        i = stop + 1;
      } else if (ch === '(' && !inWord) {
        endCommand();
        // `((…))`, and the inner parenthesis of `$((…))`, hold arithmetic, where `<<` shifts bits.
        i = scan(i + 1, [...shells, ++lastShell], ')', pending, isArithmetic || next === '(' || source.startsWith('$(', i - 2));
        pending = undefined;
      } else if (ch === '#' && !inWord) {
        const end = source.indexOf('\n', i);
        i = end < 0 ? source.length : end;
      } else if (ch === '<' || ch === '>' || (ch === '&' && next === '>')) {
        const fd = /^\d+$/.test(text) ? text : '';
        if (fd) {
          text = '';
          inWord = false;
        }
        endWord();
        const rest = source.slice(i);
        const operator = REDIRECT.exec(rest)?.[0] ?? ch;
        words.push({ text: fd + operator, globbed: false, expands: false, operator: true });
        const delimiter = HEREDOC.exec(rest)?.[2];
        // `$((cat <<X) | wc -l)` opens like arithmetic and isn't: a heredoc's line ends before the `))`.
        const isShift = isArithmetic && /^.*\)\)/.test(rest);
        if (delimiter !== undefined && !isShift) {
          heredocs.push(delimiter);
        }
        i += operator.length;
      } else if (ch === '\n' || ch === ';' || ch === '|' || ch === '&') {
        endCommand();
        pending = { separator: joined(pending?.separator, ch), shell: shells.at(-1) ?? 0 };
        i += 1;
        if (ch === '\n') {
          i = heredocs.reduce((from, delimiter) => afterHeredoc(source, from, delimiter), i);
          heredocs = [];
        }
      } else if (ch === ' ' || ch === '\t') {
        endWord();
        i += 1;
      } else {
        globbed ||= ch === '*' || ch === '?' || ch === '[';
        expands ||= ch === '$';
        text += ch;
        inWord = true;
        i += 1;
      }
    }
    endCommand();
    return i;
  };

  scan(0, [0], undefined);
  return commands;
}

const PREFIXES = new Set([
  '{',
  '}',
  '!',
  'if',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
  'time',
  'builtin',
  'command'
]);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** The words from the command name on, past keywords, `builtin`/`command` and `NAME=value` prefixes. */
export const commandWords = (command: ShellCommand): ShellWord[] => {
  const start = command.words.findIndex((word) => !PREFIXES.has(word.text) && !ASSIGNMENT.test(word.text));
  return start < 0 ? [] : command.words.slice(start);
};
