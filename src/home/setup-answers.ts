/**
 * What the first setup's answers put in the home's wiring, written in one call. Codex lets neither the agent's shell nor
 * its file tools write `.claude/`, and asking the operator to approve each file's contents would show them JSON instead of
 * what they answered. The host shows these few values and asks once; the plugin turns them into files.
 */
import { FOLDERS } from '@/config';
import { readSettingsFile } from '@/home/settings-scope';
import { isRecord, stringsOf, valueAt } from '@/shared/json-block';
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
  /** Their main code repository. */
  readonly codePath?: string;
  /** What the agent may write of it: the repository alone, or the folder it sits in. */
  readonly writableFolder?: string;
}

export interface SavedAnswers {
  /** What was written, relative to the home. */
  readonly written: readonly string[];
  /** The folder outside the home the agent may now write, when there is one. */
  readonly grants?: string;
  /** Folders it could write until now, which the answer before this one may have granted. */
  readonly removed?: readonly string[];
}

const isTimezone = (zone: string): boolean => {
  try {
    return Boolean(new Intl.DateTimeFormat('en-US', { timeZone: zone }));
  } catch {
    return false;
  }
};

const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Whether a folder is the operator's own or the agent's, or holds one of them. */
const holdsMore = (folder: string, home: string, userHome: string): boolean =>
  [home, userHome].map(resolvedPath).some((kept) => folder === kept || isInside(kept, folder));

/** The folder the agent gets for code; undefined when the code is in its home, which it writes already. */
const grantOf = ({ codePath, writableFolder }: SetupAnswers, home: string): string | undefined =>
  codePath === undefined || isInside(codePath, resolvedPath(home)) ? undefined : (writableFolder ?? codePath);

/**
 * Why a folder can't be granted as it was written, or null. The operator approves what they are shown, so a link, which
 * leads elsewhere, is refused, and so are the folders where programs keep sign-ins and what starts by itself.
 */
const unshowable = (path: string, userHome: string): string | null => {
  const real = resolvedPath(path);
  if (real !== path) {
    return `${path} leads to ${real}: name that folder itself`;
  }
  if (path.includes(',') || path !== path.trim()) {
    return `${path} has a comma in its name, or a space at one end, which the list of repositories can't hold`;
  }
  const isPrivate = path.split(/[\\/]/).some((part) => part.startsWith('.')) || isInside(path, join(userHome, 'Library'));
  return isPrivate ? `${path} is where programs keep their own settings, not code` : null;
};

const problemWith = (
  { agentName, homeTimezone, codePath, writableFolder }: SetupAnswers,
  home: string,
  userHome: string
): string | null => {
  if (!agentName.trim() || /[\r\n{}]/.test(agentName)) {
    return `"${agentName}" won't work as the agent's name`;
  }
  if (!isTimezone(homeTimezone)) {
    return `${homeTimezone} isn't a timezone, such as Asia/Kuala_Lumpur`;
  }
  if (codePath === undefined) {
    return writableFolder === undefined ? null : `${writableFolder} needs the repository it is for`;
  }
  if (!isAbsolute(codePath) || !isFolder(codePath)) {
    return `${codePath} isn't a folder on this computer`;
  }
  const hidden = [codePath, ...(writableFolder ? [writableFolder] : [])]
    .map((path) => unshowable(path, resolvedPath(userHome)))
    .find((why) => why !== null);
  if (hidden) {
    return hidden;
  }
  if (holdsMore(codePath, home, userHome)) {
    return `${codePath} holds more than code: name the repository itself`;
  }
  if (writableFolder === undefined) {
    return null;
  }
  if (![codePath, dirname(codePath)].includes(writableFolder)) {
    return `${writableFolder} is neither ${codePath} nor the folder it sits in`;
  }
  return holdsMore(writableFolder, home, userHome)
    ? `${writableFolder} holds more than code: give the repository alone`
    : null;
};

/** The main checkouts beside a repository. A worktree's `.git` is a file, and there can be dozens. */
const reposIn = (root: string, codePath: string): string[] => {
  const found = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .filter((path) => isFolder(join(path, '.git')) && !path.includes(','))
    .toSorted();
  return found.length ? found : [codePath];
};

/** `holder` with the code grant in one of its lists set to `grant`, in place of the ones an earlier answer gave. */
const withGrant = (
  holder: unknown,
  key: string,
  grant: string | undefined,
  earlier: readonly string[]
): Record<string, unknown> => {
  const record = isRecord(holder) ? holder : {};
  const kept = stringsOf(record[key]).filter((path) => !earlier.includes(path) && path !== grant);
  const list = [...kept, ...(grant ? [grant] : [])];
  return list.length > 0 || key in record ? { ...record, [key]: list } : record;
};

/**
 * Writes the answers, keeping everything else the files hold. A rule is written only where there is none, and a
 * `CLAUDE.md` that doesn't import the manual yet gets the bridge below its own text, so running setup again never replaces
 * an edited one.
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
  const { agentName, homeTimezone, codePath } = answers;
  const root = grantOf(answers, home);
  const sandbox = isRecord(local.sandbox) ? local.sandbox : {};
  const env = isRecord(local.env) ? local.env : {};
  const before = typeof env.AGENT_CODE_PATH === 'string' ? env.AGENT_CODE_PATH : '';
  const earlier = before ? [before, resolvedPath(before)].flatMap((path) => [path, dirname(path)]) : [];
  const listed = [
    ...stringsOf(valueAt(local, 'permissions', 'additionalDirectories')),
    ...stringsOf(valueAt(sandbox, 'filesystem', 'allowWrite'))
  ];
  // An earlier answer that gave a whole folder brought in the ones in it; any other is the operator's.
  const answered = earlier.filter((path) => listed.includes(path));
  const ownRepos = (typeof env.AGENT_GIT_REPOS === 'string' ? env.AGENT_GIT_REPOS.split(',') : [])
    .map((path) => path.trim())
    .filter((path) => path && !earlier.includes(path) && !answered.includes(dirname(path)));
  const removed =
    codePath === undefined ? [] : [...new Set(listed)].filter((path) => earlier.includes(path) && path !== root);

  writeJsonAtomic(sharedPath, { $schema: SCHEMA, ...shared });
  writeJsonAtomic(localPath, {
    ...local,
    env: {
      ...env,
      AGENT_HOME_TIMEZONE: homeTimezone,
      ...(codePath === undefined
        ? {}
        : {
            AGENT_CODE_PATH: codePath,
            AGENT_GIT_REPOS: [
              ...new Set([...(root && root !== codePath ? reposIn(root, codePath) : [codePath]), ...ownRepos])
            ].join(',')
          })
    },
    ...(codePath === undefined || (root === undefined && earlier.length === 0)
      ? {}
      : {
          permissions: withGrant(local.permissions, 'additionalDirectories', root, earlier),
          sandbox: { ...sandbox, filesystem: withGrant(sandbox.filesystem, 'allowWrite', root, earlier) }
        })
  });

  const template = (...parts: string[]): string =>
    readFileSync(join(PLUGIN_SOURCE_ROOT, 'templates', ...parts), 'utf-8');
  const bridge = template('CLAUDE.md').replaceAll('{{AGENT_NAME}}', agentName.trim());
  const bridgePath = join(claude, 'CLAUDE.md');
  const ownBridge = existsSync(bridgePath) ? readFileSync(bridgePath, 'utf-8') : undefined;
  const missing = [
    ...(ownBridge?.includes('@../AGENTS.md') ? [] : [{ path: bridgePath, text: ownBridge ? `${ownBridge.trimEnd()}\n\n${bridge}` : bridge }]),
    ...RULES.map((name) => ({ path: join(claude, 'rules', `${name}.md`), text: template('rules', `${name}.md`) })).filter(
      ({ path }) => !existsSync(path)
    )
  ];
  missing.forEach(({ path, text }) => writeFileAtomic(path, text));

  return {
    written: [sharedPath, localPath, ...missing.map(({ path }) => path)].map((path) => relative(home, path)),
    ...(root === undefined ? {} : { grants: root }),
    ...(removed.length > 0 ? { removed } : {})
  };
};
