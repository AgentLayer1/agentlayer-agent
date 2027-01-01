/**
 * What the first setup's answers put in the home's wiring, written in one call. Codex lets neither the agent's shell nor
 * its file tools write `.claude/`, and asking the operator to approve each file's contents would show them JSON instead of
 * what they answered. The host shows these few values and asks once; the plugin turns them into files.
 */
import { FOLDERS } from '@/config';
import { readSettingsFile } from '@/home/settings-scope';
import { isRecord, stringsOf } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { isInside, resolvedPath } from '@/shared/paths';
import { writeFileAtomic, writeJsonAtomic } from '@/shared/utils';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';

const SCHEMA = 'https://json.schemastore.org/claude-code-settings.json';
/** The language rules every home starts with; the Xcode ones belong to their pack. */
const RULES = ['typescript', 'swift'];

export interface SetupAnswers {
  readonly agentName: string;
  readonly homeTimezone: string;
  /** The Claude model they picked or typed; absent when Claude Code isn't used here. */
  readonly model?: string;
  /** Their main code repository. */
  readonly codePath?: string;
}

export interface SavedAnswers {
  /** What was written, relative to the home. */
  readonly written: readonly string[];
  /** The folder outside the home the agent may now write, when there is one. */
  readonly grants?: string;
}

const isTimezone = (zone: string): boolean => {
  try {
    return Boolean(new Intl.DateTimeFormat('en-US', { timeZone: zone }));
  } catch {
    return false;
  }
};

const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/**
 * The folder the agent gets for code: the one the repository sits in, so its worktrees and sibling repositories are in
 * reach, or the repository alone when that would hand over the operator's whole user folder, or more.
 */
export const codeRootOf = (codePath: string, home: string, userHome: string): string | undefined => {
  const [repo, agent, user] = [codePath, home, userHome].map(resolvedPath) as [string, string, string];
  if (repo === agent || isInside(repo, agent)) {
    return undefined;
  }
  const parent = dirname(repo);
  const holdsUser = parent === user || isInside(user, parent);
  return holdsUser || isInside(agent, parent) ? repo : parent;
};

const problemWith = (
  { agentName, homeTimezone, model, codePath }: SetupAnswers,
  home: string,
  userHome: string
): string | null => {
  if (!agentName.trim() || /[\r\n{}]/.test(agentName)) {
    return `"${agentName}" won't work as the agent's name`;
  }
  if (!isTimezone(homeTimezone)) {
    return `${homeTimezone} isn't a timezone, such as Asia/Kuala_Lumpur`;
  }
  if (model !== undefined && !/^[\w.:[\]-]+$/.test(model)) {
    return `"${model}" isn't a model's name`;
  }
  if (codePath === undefined) {
    return null;
  }
  if (!isAbsolute(codePath) || !isFolder(codePath)) {
    return `${codePath} isn't a folder on this computer`;
  }
  const [repo, user] = [resolvedPath(codePath), resolvedPath(userHome)];
  return repo === user || isInside(user, repo) || isInside(resolvedPath(home), repo)
    ? `${codePath} holds more than code: name the repository itself`
    : null;
};

/** The main checkouts beside a repository. A worktree's `.git` is a file, and there can be dozens. */
const reposIn = (root: string, codePath: string): string[] => {
  const found = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .filter((path) => isFolder(join(path, '.git')))
    .toSorted();
  return found.length ? found : [codePath];
};

const withListed = (holder: unknown, key: string, entry: string): Record<string, unknown> => {
  const record = isRecord(holder) ? holder : {};
  return { ...record, [key]: [...new Set([...stringsOf(record[key]), entry])] };
};

/**
 * Writes the answers, keeping everything else the files hold. The bridge and the rules are written only where there are
 * none, so running setup again never replaces an edited one.
 */
export const saveSetupAnswers = (
  answers: SetupAnswers,
  home: string = FOLDERS.HOME,
  userHome: string = homedir()
): SavedAnswers => {
  const problem = problemWith(answers, home, userHome);
  if (problem) {
    throw new Error(`${problem}; nothing was written.`);
  }
  const claude = join(home, '.claude');
  const [sharedPath, localPath] = [join(claude, 'settings.json'), join(claude, 'settings.local.json')];
  // Both are read before either is written: one that doesn't parse stops the whole call.
  const [shared, local] = [readSettingsFile(sharedPath), readSettingsFile(localPath)];
  const { agentName, homeTimezone, model, codePath } = answers;
  const root = codePath === undefined ? undefined : codeRootOf(codePath, home, userHome);
  const sandbox = isRecord(local.sandbox) ? local.sandbox : {};

  writeJsonAtomic(sharedPath, { $schema: SCHEMA, ...shared, ...(model ? { model } : {}) });
  writeJsonAtomic(localPath, {
    ...local,
    env: {
      ...(isRecord(local.env) ? local.env : {}),
      AGENT_HOME_TIMEZONE: homeTimezone,
      ...(codePath === undefined
        ? {}
        : {
            AGENT_CODE_PATH: codePath,
            AGENT_GIT_REPOS: (root && root !== resolvedPath(codePath) ? reposIn(root, codePath) : [codePath]).join(',')
          })
    },
    ...(root === undefined
      ? {}
      : {
          permissions: withListed(local.permissions, 'additionalDirectories', root),
          sandbox: { ...sandbox, filesystem: withListed(sandbox.filesystem, 'allowWrite', root) }
        })
  });

  const template = (...parts: string[]): string =>
    readFileSync(join(PLUGIN_SOURCE_ROOT, 'templates', ...parts), 'utf-8');
  const bridge = template('CLAUDE.md')
    .replaceAll('{{KNOWLEDGE_IMPORT}}', '../knowledge')
    .replaceAll('{{PROJECTS_IMPORT}}', '../projects')
    .replaceAll('{{AGENT_NAME}}', agentName.trim());
  const missing = [
    { path: join(claude, 'CLAUDE.md'), text: bridge },
    ...RULES.map((name) => ({ path: join(claude, 'rules', `${name}.md`), text: template('rules', `${name}.md`) }))
  ].filter(({ path }) => !existsSync(path));
  missing.forEach(({ path, text }) => writeFileAtomic(path, text));

  return {
    written: [sharedPath, localPath, ...missing.map(({ path }) => path)].map((path) => relative(home, path)),
    ...(root === undefined ? {} : { grants: root })
  };
};
