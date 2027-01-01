import { FOLDERS } from '@/config';
import { effectiveSettings } from '@/home/settings-scope';
import type { EngineContent, EngineSandbox, ToolCall } from '@/hosts/contract';
import { mkdirSync, writeFileSync } from '@/shared/home-files';
import { stringsOf, valueAt } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName } from '@/shared/naming';
import { pdfText } from '@/shared/pdf-text';
import { unixProgram } from '@/shared/programs';
import { isReadableUnasked, readable } from '@/shared/readable';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { z } from 'zod';

/** What a tool may use while it runs. */
export interface HandContext {
  /** Runs a command in the host's sandbox, under the home's own limits. */
  readonly sandbox: EngineSandbox;
  /** How long the run has left. */
  readonly leftMs: number;
}

/** A tool the runner carries out itself, in place of one the host would have brought. */
export interface HandTool {
  readonly description: string;
  readonly inputSchema: z.ZodObject;
  readonly isReadOnly: boolean;
  /** The call as the home's rules judge it. */
  readonly asks: (input: unknown) => ToolCall;
  readonly run: (input: unknown, context: HandContext) => Promise<readonly EngineContent[]>;
}

const say = (text: string): EngineContent[] => [{ type: 'text', text }];

const field = (input: unknown, name: string): string => {
  const value = valueAt(input, name);
  return typeof value === 'string' ? value : '';
};

const inHome = (path: string): string => resolve(FOLDERS.HOME, path);

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
};
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_LINES = 2_000;
const MAX_CHARS = 100_000;

const upToLimit = (text: string): string =>
  text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n[Cut at ${MAX_CHARS} characters.]` : text;

const READ_INPUT = z.object({
  file_path: z.string().describe('The absolute path of the file.'),
  offset: z.number().int().min(1).optional().describe('The first line to read; 1 when left out.'),
  limit: z.number().int().min(1).optional().describe(`How many lines to read; ${MAX_LINES} when left out.`)
});

/** The lines asked for, as many as fit, and where to carry on when some are left. */
const pageOf = (text: string, offset: number, limit: number): string => {
  const lines = text.split('\n');
  const asked = lines.slice(offset - 1, offset - 1 + limit);
  const { kept } = asked.reduce<{ kept: string[]; room: number }>(
    ({ kept: soFar, room }, line) =>
      room - line.length - 1 < 0 && soFar.length > 0
        ? { kept: soFar, room: -1 }
        : { kept: [...soFar, line.slice(0, MAX_CHARS)], room: room - line.length - 1 },
    { kept: [], room: MAX_CHARS }
  );
  const next = offset + kept.length;
  const isLineCut = kept.some((line, index) => line.length < (asked[index]?.length ?? 0));
  return [
    kept.join('\n'),
    ...(isLineCut ? [`[A line was cut at ${MAX_CHARS} characters.]`] : []),
    ...(next <= lines.length
      ? [`[Lines ${offset} to ${next - 1} of ${lines.length}. Read on with offset ${next}.]`]
      : [])
  ].join('\n');
};

const readTool: HandTool = {
  description:
    'Reads a file: text as its lines, a PDF as its text, an image as an image. A long one comes in parts; the last line says where to carry on.',
  inputSchema: READ_INPUT,
  isReadOnly: true,
  asks: (input) => ({ kind: 'read', path: inHome(field(input, 'file_path')) }),
  run: async (input) => {
    const { file_path, offset = 1, limit = MAX_LINES } = READ_INPUT.parse(input);
    const path = readable(inHome(file_path));
    const file = statSync(path);
    if (!file.isFile()) {
      throw new Error(`${file_path} isn't a file.`);
    }
    const kind = extname(path).toLowerCase();
    const image = IMAGE_TYPES[kind];
    if (image) {
      if (file.size > MAX_IMAGE_BYTES) {
        throw new Error(`${file_path} is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB, too large to look at.`);
      }
      return [{ type: 'image', dataUrl: `data:${image};base64,${readFileSync(path).toString('base64')}` }];
    }
    const text = kind === '.pdf' ? await pdfText(path) : readFileSync(path, 'utf-8');
    if (text.includes('\0')) {
      throw new Error(`${file_path} isn't text.`);
    }
    return say(pageOf(text, offset, limit));
  }
};

const MAX_FOUND = 200;
const MAX_SCANNED = 20_000;
const SKIPPED = ['.git', 'node_modules'];

const GLOB_INPUT = z.object({
  pattern: z.string().describe('A pattern such as `**/*.md`.'),
  path: z.string().optional().describe('The folder to look in; the home when left out.')
});

/** The folder a pattern is matched in, and the rest of it: a pattern may itself be a whole path. */
const globOf = (input: unknown): { folder: string; pattern: string } => {
  const [pattern, folder] = [field(input, 'pattern'), inHome(field(input, 'path'))];
  if (!isAbsolute(pattern)) {
    return { folder, pattern };
  }
  const parts = pattern.split(sep).join('/').split('/');
  const first = parts.findIndex((part) => /[*?[\]{}]/.test(part));
  const cut = first === -1 ? parts.length - 1 : first;
  return { folder: parts.slice(0, cut).join('/') || '/', pattern: parts.slice(cut).join('/') };
};

const changedAt = (path: string): number => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

const globTool: HandTool = {
  description: `Finds files by name, newest first, at most ${MAX_FOUND}. Leaves out .git and node_modules, and any file this home blocks.`,
  inputSchema: GLOB_INPUT,
  isReadOnly: true,
  asks: (input) => ({ kind: 'read', path: globOf(input).folder }),
  run: async (input) => {
    GLOB_INPUT.parse(input);
    const { folder, pattern } = globOf(input);
    if (pattern.split('/').includes('..')) {
      throw new Error('A pattern never climbs out of its folder; name the folder in `path`.');
    }
    const found: string[] = [];
    for await (const name of new Bun.Glob(pattern).scan({ cwd: folder, dot: true, onlyFiles: true })) {
      if (!name.split(sep).some((part) => SKIPPED.includes(part))) {
        found.push(join(folder, name));
      }
      if (found.length >= MAX_SCANNED) {
        break;
      }
    }
    const newest = found
      .map((path) => ({ path, at: changedAt(path) }))
      .toSorted((one, other) => other.at - one.at)
      .slice(0, MAX_FOUND)
      .map(({ path }) => path)
      .filter(isReadableUnasked);
    const more = found.length > MAX_FOUND ? [`[${MAX_FOUND} of ${found.length} or more; narrow the pattern.]`] : [];
    return say([...newest, ...more].join('\n') || 'No files found.');
  }
};

const GREP_MS = 60_000;
const GREP_MODES = ['files_with_matches', 'content'] as const;
const GREP_LINES = 250;

const GREP_INPUT = z.object({
  pattern: z.string().min(1).describe('A POSIX extended regular expression: `[0-9]`, never `\\d`.'),
  path: z.string().optional().describe('The file or folder to search; the home when left out.'),
  glob: z.string().optional().describe('Only files whose name matches, such as `*.md` or `*.{md,txt}`.'),
  output_mode: z.enum(GREP_MODES).optional().describe('`files_with_matches` when left out.'),
  '-i': z.boolean().optional().describe('Ignore case.'),
  '-C': z.number().int().min(0).max(20).optional().describe('Lines around each match, with `content`.'),
  head_limit: z.number().int().min(1).optional().describe(`How many lines to return; ${GREP_LINES} when left out.`)
});

/** What grep printed with `--null`, a file's name ended by a zero byte, as its usual lines: none of a file the home blocks. */
const foundBy = (out: string, mode: (typeof GREP_MODES)[number]): string[] => {
  const known = new Map<string, boolean>();
  const isShown = (path: string): boolean => {
    const isOpen = known.get(path) ?? isReadableUnasked(path);
    known.set(path, isOpen);
    return isOpen;
  };
  return mode === 'content'
    ? out.split('\n').flatMap((line) => {
        const end = line.indexOf('\0');
        return end > 0 && isShown(line.slice(0, end)) ? [`${line.slice(0, end)}:${line.slice(end + 1)}`] : [];
      })
    : out.split('\0').filter((path) => path && isShown(path));
};

/** A name pattern as grep takes it, which has no `{a,b}`: one for each. */
const namesIn = (glob: string): string[] => {
  const name = glob.split('/').at(-1) ?? glob;
  const [whole, choices] = /\{([^{}]*)\}/.exec(name) ?? [];
  return whole && choices !== undefined ? choices.split(',').flatMap((choice) => namesIn(name.replace(whole, () => choice))) : [name];
};

const grepTool: HandTool = {
  description:
    'Searches the text of files. Leaves out .git, node_modules, and any file this home blocks. Returns the files that match, or their matching lines.',
  inputSchema: GREP_INPUT,
  isReadOnly: true,
  asks: (input) => ({ kind: 'read', path: inHome(field(input, 'path')) }),
  // The sandbox keeps most blocked files shut. A block of the operator's own that reaches into the agent's folders can't be
  // in its profile, so what grep found is checked file by file too.
  run: async (input, { sandbox, leftMs }) => {
    const asked = GREP_INPUT.parse(input);
    const { pattern, path = '', glob, output_mode: mode = 'files_with_matches', head_limit = GREP_LINES } = asked;
    const target = inHome(path);
    statSync(target);
    const { code, out, err } = await sandbox.run(
      [
        unixProgram('grep'),
        '-rEIsH',
        '--null',
        ...SKIPPED.map((name) => `--exclude-dir=${name}`),
        ...(glob ? namesIn(glob).map((name) => `--include=${name}`) : []),
        ...(asked['-i'] ? ['-i'] : []),
        ...(mode === 'content' ? ['-n', `-C${asked['-C'] ?? 0}`] : ['-l']),
        '-e',
        pattern,
        '--',
        target
      ],
      Math.min(GREP_MS, leftMs)
    );
    // 2 also means a file it couldn't open, which is every search that meets one the sandbox keeps shut.
    if (code > 2 || (code === 2 && !out && err.trim())) {
      throw new Error(err.trim() || 'The search was stopped before it finished; look in a smaller folder.');
    }
    const lines = foundBy(out, mode);
    const more = lines.length > head_limit ? [`[${head_limit} of ${lines.length} lines.]`] : [];
    return say(upToLimit([...lines.slice(0, head_limit), ...more].join('\n')) || 'No matches.');
  }
};

const WRITE_INPUT = z.object({
  file_path: z.string().describe('The absolute path of the file.'),
  content: z.string().describe('The whole of what the file should hold.')
});

const writeTool: HandTool = {
  description: 'Writes a file whole, making its folder when there is none. An existing file is replaced.',
  inputSchema: WRITE_INPUT,
  isReadOnly: false,
  asks: (input) => ({ kind: 'write', path: inHome(field(input, 'file_path')) }),
  run: async (input) => {
    const { file_path, content } = WRITE_INPUT.parse(input);
    const path = inHome(file_path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return say(`Wrote ${path}.`);
  }
};

const EDIT_INPUT = z.object({
  file_path: z.string().describe('The absolute path of the file.'),
  old_string: z.string().min(1).describe('The exact text to replace.'),
  new_string: z.string().describe('What replaces it.'),
  replace_all: z.boolean().optional().describe('Replace every occurrence; otherwise the text must occur once.')
});

const editTool: HandTool = {
  description: 'Replaces exact text in a file. Fails when the text is missing, or occurs more than once.',
  inputSchema: EDIT_INPUT,
  isReadOnly: false,
  asks: (input) => ({ kind: 'write', path: inHome(field(input, 'file_path')) }),
  run: async (input) => {
    const { file_path, old_string, new_string, replace_all = false } = EDIT_INPUT.parse(input);
    const path = readable(inHome(file_path));
    const parts = readFileSync(path, 'utf-8').split(old_string);
    if (parts.length === 1) {
      throw new Error(`That text isn't in ${file_path}. Read it again and copy the text exactly.`);
    }
    if (parts.length > 2 && !replace_all) {
      throw new Error(`That text occurs ${parts.length - 1} times in ${file_path}; give more of what surrounds it.`);
    }
    writeFileSync(path, parts.join(new_string));
    return say(`Edited ${path}.`);
  }
};

const BASH_MS = 120_000;
const BASH_INPUT = z.object({ command: z.string().min(1).describe('One command, as your task allows it.') });

const bashTool: HandTool = {
  description: 'Runs one shell command in the home, in a sandbox, for at most two minutes.',
  inputSchema: BASH_INPUT,
  isReadOnly: false,
  asks: (input) => ({ kind: 'shell', command: field(input, 'command') }),
  run: async (input, { sandbox, leftMs }) => {
    const { command } = BASH_INPUT.parse(input);
    const { code, out, err } = await sandbox.run([unixProgram('sh'), '-c', command], Math.min(BASH_MS, leftMs));
    const text = [out.trimEnd(), err.trimEnd(), ...(code === 0 ? [] : [`[exit ${code}]`])].filter(Boolean).join('\n');
    return say(upToLimit(text) || '[no output]');
  }
};

const SKILL_INPUT = z.object({
  skill: z.string().describe("The skill's name."),
  args: z.string().optional().describe('What to hand it.')
});

/** Whether a rule of the home's names this skill: `Skill`, `Skill(name)`, or a pattern of it, with or without the plugin. */
const namesSkill = (rule: string, name: string): boolean => {
  const [, body] = /^Skill(?:\((.*)\))?$/.exec(rule) ?? [];
  if (body === undefined) {
    return rule === 'Skill';
  }
  const pattern = new Bun.Glob(body.replace(/:\*$|\s+\*$/, ''));
  return [name, `${pluginName()}:${name}`].some((spelled) => pattern.match(spelled));
};

// The flag Claude Code keeps a model from starting a skill by, on the plugin's own and the home's alike.
const PERSON_ONLY = /^disable-model-invocation:\s*true\s*$/m;
const onlyTheOperator = (name: string): string => `Only the operator starts ${name}.`;

const skillTool: HandTool = {
  description: "Returns a skill's instructions, for you to follow with the tools you have.",
  inputSchema: SKILL_INPUT,
  isReadOnly: true,
  asks: () => ({ kind: 'other' }),
  run: async (input) => {
    const { skill, args = '' } = SKILL_INPUT.parse(input);
    const asked = skill.replace(/^\//, '');
    const name = asked.replace(new RegExp(`^${pluginName()}:`), '');
    const permissions = valueAt(effectiveSettings(FOLDERS.HOME), 'permissions');
    const held = ['deny', 'ask'].flatMap((list) => stringsOf(valueAt(permissions, list)));
    if (held.some((rule) => namesSkill(rule, name))) {
      throw new Error(onlyTheOperator(name));
    }
    // Named with the plugin in front, it is the plugin's own, whatever the home calls one of its skills.
    const folder = [
      ...(asked === name ? [join(FOLDERS.HOME, '.claude', 'skills', name)] : []),
      join(PLUGIN_SOURCE_ROOT, 'skills', name)
    ].find((path) => /^[\w-]+$/.test(name) && existsSync(join(path, 'SKILL.md')));
    if (!folder || !isReadableUnasked(join(folder, 'SKILL.md'))) {
      throw new Error(`There is no skill named ${skill}.`);
    }
    const text = readFileSync(join(folder, 'SKILL.md'), 'utf-8').replaceAll(
      '${CLAUDE_PLUGIN_ROOT}',
      PLUGIN_SOURCE_ROOT
    );
    if (PERSON_ONLY.test(/^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '')) {
      throw new Error(onlyTheOperator(name));
    }
    return say(
      [`Base directory for this skill: ${folder}`, text, ...(args ? [`ARGUMENTS: ${args}`] : [])].join('\n\n')
    );
  }
};

/** The host's own tools a job may ask for, by the names its instructions use. */
export const HAND_TOOLS: Readonly<Record<string, HandTool>> = {
  Read: readTool,
  Glob: globTool,
  Grep: grepTool,
  Write: writeTool,
  Edit: editTool,
  Bash: bashTool,
  Skill: skillTool
};
