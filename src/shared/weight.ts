import { CONTEXT, FILES, FOLDERS, staticContextFiles } from '@/config';
import { isRecord } from '@/shared/json-block';
import { readText } from '@/shared/text';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export interface Stack {
  files: { path: string; bytes: number }[];
  total: number;
  unresolved: string[];
  absent: string[];
}

const IMPORT_DEPTH = 5;

/**
 * `@path` tokens in prose, as the host reads them: fenced blocks (backtick or tilde, three or more, up to three
 * spaces indented, an unclosed one running to the end) and code spans are not imports. A token that resolves to a
 * file is an import whatever it looks like (`@README`); one that does not resolve is an import only when it looks
 * like a path, so a bare word such as `@Observable` in a task title is a mention rather than an unresolved import.
 */
const importsOf = (path: string): string[] => {
  const prose = readText(path)
    .replace(/^ {0,3}(([`~])\2{2,})[^\n]*\n[\s\S]*?^ {0,3}\1\2*[ \t]*$/gm, '')
    .replace(/^ {0,3}([`~])\1{2,}[\s\S]*$/m, '')
    .replace(/`[^`\n]*`/g, '');
  return [...prose.matchAll(/(?:^|[\s(\[])@([^\s`]+)/g)]
    .map((match) => match[1].replace(/[.,;:)\]]+$/, ''))
    .map((target) => ({
      target,
      resolved: target.startsWith('~/')
        ? join(homedir(), target.slice(2))
        : isAbsolute(target)
          ? target
          : resolve(dirname(path), target)
    }))
    .filter(({ target, resolved }) => existsSync(resolved) || /[/.~]/.test(target))
    .map(({ resolved }) => resolved);
};

/**
 * The globs a rule is scoped to, from a top-level `paths` in its leading YAML frontmatter; undefined for a rule that is
 * always loaded, as one whose frontmatter does not parse is.
 */
const scopeOf = (text: string): string[] | undefined => {
  if (!text.startsWith('---\n')) {
    return undefined;
  }
  try {
    const parsed: unknown = Bun.YAML.parse(text.slice(4).split('\n---')[0]);
    return isRecord(parsed) && 'paths' in parsed ? [parsed.paths].flat().map(String) : undefined;
  } catch {
    return undefined;
  }
};

export const isScoped = (text: string): boolean => scopeOf(text) !== undefined;

// One that can't be read never costs a session the others; whoever delivers it says so.
const textOrNone = (path: string): string => {
  try {
    return readText(path);
  } catch {
    return '';
  }
};

/**
 * The home's `.claude/rules/`, subfolders included, each with the globs it is scoped to, if any. One that can't be listed
 * comes back as itself, for whoever delivers it to say so, as for a rule that can't be read.
 */
export const homeRules = (): { readonly path: string; readonly scope?: readonly string[] }[] => {
  const dir = join(FOLDERS.HOME, '.claude', 'rules');
  if (!existsSync(dir)) {
    return [];
  }
  try {
    return readdirSync(dir, { recursive: true, encoding: 'utf-8' })
      .filter((name) => name.endsWith('.md'))
      .toSorted()
      .map((name) => ({ path: join(dir, name), scope: scopeOf(textOrNone(join(dir, name))) }));
  } catch {
    return [{ path: dir }];
  }
};

const unscopedRules = (): string[] =>
  homeRules()
    .filter(({ scope }) => scope === undefined)
    .map(({ path }) => path);

const stack = (roots: string[], followImports: boolean): Stack => {
  const seen = new Map<string, number>();
  const unresolved: string[] = [];
  const visit = (path: string, depth: number): void => {
    if (seen.has(path)) {
      return;
    }
    const stats = statSync(path, { throwIfNoEntry: false });
    if (!stats) {
      unresolved.push(path);
      return;
    }
    // An import naming a folder loads nothing.
    if (!stats.isFile()) {
      return;
    }
    seen.set(path, stats.size);
    if (followImports && depth < IMPORT_DEPTH) {
      importsOf(path).forEach((target) => visit(target, depth + 1));
    }
  };
  const absent = roots.filter((root) => !followImports && !existsSync(root));
  roots.filter((root) => !absent.includes(root)).forEach((root) => visit(root, 0));
  const files = [...seen].map(([path, bytes]) => ({ path, bytes }));
  return { files, total: files.reduce((sum, file) => sum + file.bytes, 0), unresolved, absent };
};

export const isOverBudget = ({ total }: Stack): boolean => total > CONTEXT.ALWAYS_LOADED_BUDGET;

/**
 * What a host that follows `@`-imports loads into every session: the bridge, what it imports, and the unscoped rules.
 */
export const importedStack = (): Stack => stack([FILES.CLAUDE, ...unscopedRules()], true);

/**
 * What a host without `@`-imports gets every session: the manual it reads natively, and the files and always-on
 * rules the hook injects.
 */
export const injectedStack = (): Stack => stack([FILES.AGENTS, ...staticContextFiles(), ...unscopedRules()], false);
