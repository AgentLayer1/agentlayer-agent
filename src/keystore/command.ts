import { claudeSubscriptionOf, FOLDERS } from '@/config';
import { AGENT_FUNCTION_TEMPLATE, agentCommand, refreshLauncher } from '@/hosts/adapters/claude/launcher';
import { deleteKey, moveToFile, plainValues, reasonOf, storeKeys, type Moved } from '@/keystore/keys';
import { CLAUDE_TOKEN, isKeyName, isStorable, secret, secretsEnvFile, secretStatus } from '@/shared/env';
import { log } from '@/shared/log';
import { ADAPTERS, isAdapterName, type Location } from '@/keystore/registry';
import { CLI_COMMAND } from '@/shared/naming';
import { homedir } from 'node:os';
import { basename } from 'node:path';

/**
 * `keys set|move|delete|list`, run in the operator's own terminal: the agent's shell reaches neither the file nor the
 * secret store. A value is typed without echo, or piped in, and never printed.
 */

const USAGE = `Usage:
  ${CLI_COMMAND} keys set <KEY>                     type the value (hidden), or pipe it in
  ${CLI_COMMAND} keys move <KEY>... [--to=system]   move plain values from .env into the secret store
  ${CLI_COMMAND} keys move <KEY>... --to=file       move stored values back into .env as plain text
  ${CLI_COMMAND} keys delete <KEY>                  remove the key from .env and the secret store
  ${CLI_COMMAND} keys list                          where each key lives; never values`;

/** A typed value without echo, or a piped one without the line ending the pipe adds. */
export const readValue = async (prompt: string): Promise<string> => {
  const input = process.stdin;
  if (!input.isTTY) {
    return (await Bun.stdin.text()).replace(/\r?\n$/, '');
  }
  const typed: string[] = [];
  try {
    input.setRawMode(true);
    input.setEncoding('utf8');
    process.stderr.write(prompt);
    for await (const chunk of input) {
      const chars = [...String(chunk)];
      const end = chars.findIndex((char) => char === '\r' || char === '\n' || char === '\u0003');
      (end === -1 ? chars : chars.slice(0, end)).forEach((char) =>
        char === '\u007f' || char === '\b' ? typed.pop() : typed.push(char)
      );
      if (chars[end] === '\u0003') {
        throw new Error('Cancelled; nothing was stored.');
      }
      if (end !== -1) {
        break;
      }
    }
  } finally {
    input.setRawMode(false);
    process.stderr.write('\n');
  }
  return typed.join('');
};

const notStorable = (keys: readonly string[]): string[] =>
  keys
    .filter((key) => !isStorable(key))
    .map((key) => `${key}: it isn't a secret the agent reads from the secret store, so it stays in .env`);

/**
 * Without the home's launcher, `agent` passes `.env.claude.json` to Claude Code as it is, and so does an older
 * `agent()`: a stored token would reach Claude Code as its reference. So storing the token writes the launcher first,
 * and waits until the shell profile has the `agent()` that runs it.
 */
const readyForStoredToken = (keys: readonly string[], userDir: string, home: string): void => {
  if (!keys.includes(CLAUDE_TOKEN)) {
    return;
  }
  const { older } = agentCommand(userDir);
  if (older.length > 0) {
    throw new Error(
      `The agent() in ${older.join(', ')} can't start Claude Code with a stored ${CLAUDE_TOKEN}. Replace it with the one in ${AGENT_FUNCTION_TEMPLATE}, open a new terminal, then run this again. Nothing was stored.`
    );
  }
  refreshLauncher(home);
};

const merged = (results: readonly Moved[]): Moved => ({
  moved: results.flatMap((result) => result.moved),
  failed: results.flatMap((result) => result.failed)
});

const report = ({ moved, failed }: Moved, to: Location): number => {
  const where = to === 'file' ? 'In the file as plain text now' : 'In the secret store now';
  console.log(
    moved.length > 0 ? `${where}: ${moved.join(', ')}. Start a new session so the agent reads them.` : 'Nothing moved.'
  );
  failed.forEach((line) => console.log(`  ${line}`));
  return failed.length > 0 ? 1 : 0;
};

/** The key names and the one flag the verb takes; anything else is a usage error rather than a silent default. */
const parse = (verb: string, args: readonly string[]): { keys: string[]; to: Location } => {
  const keys = args.filter((arg) => !arg.startsWith('--'));
  const flags = args.filter((arg) => arg.startsWith('--') && !arg.startsWith('--home='));
  const toFlag = verb === 'move' ? flags.find((flag) => flag.startsWith('--to=')) : undefined;
  const to = toFlag?.slice('--to='.length) ?? 'system';
  const bad = keys.some((key) => !isKeyName(key)) || flags.some((flag) => flag !== toFlag);
  if (bad || keys.length === 0 || (verb !== 'move' && keys.length > 1) || !(to === 'file' || isAdapterName(to))) {
    // Never echoes what it didn't understand: a value pasted there by mistake would land on screen.
    throw new Error(USAGE);
  }
  // Logged only now: every word left is a verb, a key name or the one flag, never a value.
  log.with('cli').info(`keys ${verb} ${keys.join(' ')}${toFlag ? ` ${toFlag}` : ''}`);
  return { keys, to };
};

/**
 * Undefined when a stored key reads, else why not. Only Claude Code reads the Claude token, so it's read from the store
 * directly; every other key goes through `secret()`, which also writes the fingerprint a hook redacts it by.
 */
const readsBack = (home: string, name: string, location: Exclude<Location, 'file'>): Promise<string | undefined> =>
  name === CLAUDE_TOKEN
    ? ADAPTERS[location]
        .get(home, name)
        .then((value) => (value?.trim() ? undefined : 'the store holds no value'), reasonOf)
    : secret(name).then(() => undefined, reasonOf);

export const runKeys = async (
  verb: string | undefined,
  args: readonly string[],
  userDir = homedir()
): Promise<number> => {
  const file = secretsEnvFile();
  if (!file) {
    throw new Error(`${FOLDERS.HOME} isn't an agent home. Run this from the home, or pass --home=PATH.`);
  }
  const home = FOLDERS.HOME;
  // The Claude token lives in the settings `agent` starts Claude Code with; every other key in `.env`.
  const fileFor = (key: string): string => (key === CLAUDE_TOKEN ? claudeSubscriptionOf(home) : file);
  const byFile = (keys: readonly string[]): [string, string[]][] => [...Map.groupBy(keys, fileFor)];
  switch (verb) {
    case 'set': {
      const { keys } = parse(verb, args);
      const [key = ''] = keys;
      const refused = notStorable(keys);
      if (refused.length > 0) {
        throw new Error(refused.join('\n'));
      }
      readyForStoredToken(keys, userDir, home);
      const value = await readValue(`Value for ${key} (hidden, Enter to finish): `);
      if (!value.trim()) {
        throw new Error('The value is empty; nothing was stored.');
      }
      return report(await storeKeys(fileFor(key), home, { [key]: value }), 'system');
    }
    case 'move': {
      const { keys, to } = parse(verb, args);
      if (to === 'file') {
        const results = await Promise.all(byFile(keys).map(([target, named]) => moveToFile(target, home, named)));
        return report(merged(results), to);
      }
      readyForStoredToken(keys, userDir, home);
      const results = await Promise.all(
        byFile(keys.filter(isStorable)).map(async ([target, named]) => {
          const { values, failed } = plainValues(target, named);
          const moved = await storeKeys(target, home, values, to);
          return { moved: moved.moved, failed: [...failed, ...moved.failed] };
        })
      );
      return report(merged([{ moved: [], failed: notStorable(keys) }, ...results]), to);
    }
    case 'delete': {
      const [key = ''] = parse(verb, args).keys;
      const stored = await deleteKey(fileFor(key), home, key);
      console.log(`${key} removed from ${basename(fileFor(key))}${stored ? ' and the secret store' : ''}.`);
      return 0;
    }
    case 'list': {
      if (args.some((arg) => !arg.startsWith('--home='))) {
        throw new Error(USAGE);
      }
      log.with('cli').info('keys list');
      // Reading each stored key here, in the operator's terminal, is the check that it still reads, and writes the
      // fingerprint a hook redacts it by.
      const rows = await Promise.all(
        secretStatus().map(async ({ name, location, problem }) => {
          const unread = problem ?? (location === 'file' ? undefined : await readsBack(home, name, location));
          return { name, location, unread };
        })
      );
      rows.forEach(({ name, location, unread }) =>
        console.log(`${name}  ${location}  ${unread ? `no value: ${unread}` : 'ok'}`)
      );
      return rows.some(({ unread }) => unread) ? 1 : 0;
    }
    default:
      throw new Error(USAGE);
  }
};
