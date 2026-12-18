import { parseEnv } from '@/shared/dotenv-line';
import { ADAPTERS, parseSecretValue, type Location, type SecretRef, type SecretValue } from '@/shared/keystore/adapter';
import {
  fingerprintIndex,
  fingerprintsDir,
  readFingerprint,
  redactLength,
  textForms,
  writeFingerprint
} from '@/shared/keystore/fingerprints';
import { isRecord } from '@/shared/json-block';
import { addRedactor, isSensitiveKey } from '@/shared/log';
import { CLI_COMMAND, RUNTIME_DIR, TEST_HOME_VAR, ownDataDir, resolveEnv } from '@/shared/naming';
import { existingTarget, expandTilde, isInside } from '@/shared/paths';
import { homeAbove } from '@/shared/settings-env';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * The env gate: `shared/naming.ts` plus the home's secret store.
 *
 * Convention: a literal `process.env.<X>` / `process.env[x]` appears nowhere
 * else, bar `shared/naming.ts` (the side-effect-free naming layer this
 * sits on) and `shared/log.ts`. Everything else reads through `env()` (or a
 * helper here). A guard test enforces this — see `config.test.ts`.
 *
 * Why this lives apart from `config.ts`: config imports this module, so the
 * dependency only runs one way — and keeping the env gate at the bottom of the
 * stack means a tool (or its test) can read env without pulling the whole layout
 * in. Both resolve the agent home at read time rather than at import.
 *
 * Scoping, not segmentation: per-agent values — the home, code path, git
 * repos, DB credentials — are kept apart by WHERE they live (each HOME's own
 * `.claude/settings.local.json` env block and secrets store), not by special
 * resolution rules. Machine-wide `~/.claude/settings.json` env is only for
 * genuinely shared knobs (timezone, log level); putting a per-agent value there
 * under the shared name would hand it to every agent on the box.
 *
 * Robustness: `env()` triggers `loadSecretsEnv()` first, and that load is keyed on
 * the resolved secrets file, so secrets are populated from the CURRENT home no
 * matter who imported what, in what order. There is no import-order discipline to
 * forget. Importing this module loads secrets as a side effect — a module that
 * needs only a name imports `shared/naming.ts` instead.
 */

// Bun.main names the test file under `bun test`, even when the shell set NODE_ENV, and never does for
// the CLI, a hook or the server.
const TEST_FILE = /[._](test|spec)\.[cm]?[jt]sx?$/;

/**
 * Resolve the agent HOME: `AGENT_HOME` when set, else the nearest ancestor of
 * cwd (cwd included)
 * carrying this agent's data dir (`ownDataDir`, created at init), else
 * the same walk from the host's project dir. A bare cwd fallback anchors to
 * wherever the process happened to launch; for a session launched inside a code
 * repo that puts session captures, data-dir state, and logs INSIDE the repo, so
 * the walk-up refuses to anchor on anything that isn't this agent's scaffolded
 * home. The data dir (not SOUL.md) is the marker because it's agent-specific:
 * every sibling agent's home carries a SOUL.md, but only this agent's carries
 * the data dir, so neither walk can ever anchor on another agent's brain. Falls
 * back to cwd only when no home exists above either (the pre-init case). Any
 * resolved home is written back to `process.env.AGENT_HOME` (the canonical
 * name) so the dependency-free logger and child processes inherit it; the cwd
 * fallback is never written back.
 *
 * Why the second walk: cwd is the SHELL's cwd, and a long session `cd`s out of
 * the home into a repo or worktree and stays there. Every hook that fires
 * afterwards (SessionStart on compact/resume, PreCompact, SessionEnd) inherits
 * that cwd, resolves no home, and takes the pre-init path — the agent is told
 * to run init mid-session and the session capture silently skips. The host
 * exports the dir the session was LAUNCHED in, which doesn't roam, so it stands
 * in when cwd has wandered off. `CLAUDE_PROJECT_DIR` is Claude Code's spelling
 * (also set for stdio MCP servers); other harnesses set their own and get the
 * cwd walk until they're taught here.
 */
export function agentHomePath(): string {
  if (TEST_FILE.test(Bun.main) && !resolveEnv(TEST_HOME_VAR)) {
    throw new Error(
      "bun test ran without the plugin's test preload, so it would resolve a real agent home. Run it from the plugin checkout: ( cd <checkout> && bun test <paths> )"
    );
  }
  const fromVar = resolveEnv('AGENT_HOME');
  if (fromVar) {
    const expanded = expandTilde(fromVar);
    process.env.AGENT_HOME = expanded;
    return expanded;
  }
  const projectDir = resolveEnv('CLAUDE_PROJECT_DIR');
  const home = homeAbove(process.cwd()) ?? (projectDir ? homeAbove(expandTilde(projectDir)) : undefined);
  if (!home) {
    return process.cwd();
  }
  process.env.AGENT_HOME = home;
  return home;
}

/**
 * True when `path` is this agent's scaffolded home — marked by a
 * `HOME_MARKER_FILES` state file inside its data dir, which no sibling agent's
 * home (and no runtime side effect) creates. The bare data dir stopped being
 * the marker after it proved forgeable: a hook firing in a foreign repo made
 * the pre-init logger plant the data dir's `logs/` there, and once the dir existed
 * every later hook resolved that repo as the home and captured sessions into
 * it. Guards use this to fail loud instead of writing into a repo or another
 * agent's tree. A marker whose `version.json` records another plugin is that
 * plugin's home, not this one's (`isOwnDataDir`).
 */
export const isAgentHome = (path: string): boolean => ownDataDir(expandTilde(path)) !== undefined;

/**
 * `<HOME>/<data-dir>/secrets/.env`, resolved live so a test that sets AGENT_HOME is honoured;
 * null outside this agent's home, where no store is proven to be its own.
 */
export const secretsEnvFile = (): string | null => {
  const dataDir = ownDataDir(agentHomePath());
  return dataDir ? resolve(dataDir, 'secrets', '.env') : null;
};

const MIN_SCRUB = 12;

const readEnvLinesIfAny = (file: string): Record<string, string> => {
  try {
    return parseEnv(readFileSync(file, 'utf-8'));
  } catch {
    return {};
  }
};

const gatedSecretsDir = (): string => resolve(agentHomePath(), RUNTIME_DIR, 'secrets');

/**
 * Parse a standalone `.env` file into a plain map — for callers that inject
 * scoped secrets into a *child* process's env WITHOUT polluting this process's
 * `process.env` (which would leak them into the global secret inventory and
 * every other tool). The browser-flows dispatcher uses it to hand one flow its
 * own credentials, so they never travel as tool params through the conversation.
 * Returns `{}` when the file is absent or unreadable — the normal case for a
 * flow that needs no secrets. Never throws. Values are raw: the caller must not
 * log them.
 *
 * Guard: this reader can NEVER touch the agent's own secret store
 * (`<HOME>/<data-dir>/secrets/`). That dir holds the agent's operational keys
 * (GitHub, Google, DB URLs); a flow-scoped loader must not be a path back into
 * it. Any path resolving inside it returns `{}` — those secrets flow only
 * through `env()`, never this seam. Fails closed: if the gate itself can't be
 * resolved, nothing is read.
 */
export function readEnvFile(path: string): Record<string, string> {
  // Compared as real paths, so a symlink into the store is refused like the store itself.
  const resolved = existingTarget(resolve(path));
  try {
    if (isInside(resolved, existingTarget(gatedSecretsDir()))) {
      return {};
    }
  } catch {
    return {}; // can't establish the gate (unreadable manifest) — read nothing
  }
  return readEnvLinesIfAny(resolved);
}

/** Each key of the loaded `secrets/.env`, as its line reads: a value, a reference, or a broken reference. */
let entries = new Map<string, SecretValue>();
/** One read per referenced key per load, shared by every caller that asks while it runs or after it lands. */
let reads = new Map<string, Promise<string>>();
/** The values this process read from an adapter, so `scrubValues` can redact them. */
let resolved = new Map<string, string>();
let loadedFrom: string | null | undefined;

/**
 * Loads `<HOME>/<data-dir>/secrets/.env` into `process.env` (secrets win over
 * inherited values) so every process that reads env gets the keys, while ad-hoc
 * Bash spawned by Claude never does. Failure-tolerant — never throws. An absent
 * file is the normal case (homes without secrets / pre-migration).
 *
 * Keyed on the resolved file, not a boolean: a plain "already ran" latch made the
 * FIRST import decide which home's secrets the process uses forever, so anything
 * that set `AGENT_HOME` afterwards silently got the wrong store (or none) and the
 * per-read calls below could never correct it. Re-keying makes loading genuinely
 * order-independent, which is what every caller here already assumes.
 *
 * Switching homes drops the keys the previous store injected, so its values can't
 * leak into the new one. Only keys this function set are removed — but note that a
 * same-named value inherited from the shell was already overwritten, so it does not
 * come back. Homes don't change mid-process outside tests.
 *
 * A `@secret:<adapter>` line never reaches `process.env`: `secret()` reads its value from the adapter.
 */
export function loadSecretsEnv(): void {
  const file = secretsEnvFile();
  if (loadedFrom === file) return;
  for (const key of entries.keys()) {
    delete process.env[key];
  }
  entries = new Map();
  reads = new Map();
  resolved = new Map();
  loadedFrom = file;
  for (const [key, value] of Object.entries(file ? readEnvLinesIfAny(file) : {})) {
    const parsed = parseSecretValue(value);
    entries.set(key, parsed);
    if (parsed.kind === 'plain') {
      process.env[key] = value;
    } else {
      delete process.env[key]; // a same-named value from the shell never stands in for an unread or broken reference
    }
  }
}

/**
 * How long a tool waits on a store before it fails with the reason: a dialog nobody answers (a background subagent, the
 * heartbeat) must not hold the call forever. The next read asks again. It ends inside a heartbeat check's 45 s, so the
 * check can name the key it couldn't read.
 */
const STORE_WAIT_MS = 30_000;

/** A stored key that couldn't be read: its store failed or held nothing, or its line is broken. Names the key, never a value. */
export class SecretUnreadable extends Error {}

const readReference = async (key: string, ref: SecretRef, file: string): Promise<string> => {
  const where = `the ${ref.adapter} secret store`;
  let value: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    value = await Promise.race([
      ADAPTERS[ref.adapter].get(agentHomePath(), key),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer in ${STORE_WAIT_MS / 1000} seconds; a password dialog may be waiting`)),
          STORE_WAIT_MS
        );
      })
    ]);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new SecretUnreadable(`${key} couldn't be read from ${where}${reason ? `: ${reason}` : ''}`);
  } finally {
    clearTimeout(timer);
  }
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new SecretUnreadable(
      `${key} has no value in ${where}. Store one with \`${CLI_COMMAND} keys set ${key} --home="${agentHomePath()}"\` in a terminal.`
    );
  }
  if (entries.get(key) === ref) {
    resolved.set(key, trimmed);
    try {
      writeFingerprint(fingerprintsDir(file), key, trimmed);
    } catch {
      // Best effort: a missing fingerprint only means a hook can't redact this value until the next read writes one.
    }
  }
  return trimmed;
};

/**
 * Read one secret: the trimmed value from `secrets/.env` or the environment, or, for a key whose line is a `@secret:`
 * reference, the value its adapter holds, read on the first call and shared by every call after it. Undefined when
 * the key has no line and no value; rejects with the reason when a reference can't be read, so a caller never mistakes
 * an unread secret for an unset one. Hooks never call it: a store can answer with a system dialog.
 */
export const secret = (key: string): Promise<string | undefined> => {
  loadSecretsEnv();
  const entry = entries.get(key);
  const file = loadedFrom;
  if (entry?.kind === 'invalid') {
    return Promise.reject(new SecretUnreadable(`${key} has no value: ${entry.reason}.`));
  }
  if (entry?.kind !== 'ref' || !file) {
    return Promise.resolve(resolveEnv(key));
  }
  const known = reads.get(key);
  if (known) {
    return known;
  }
  const read = readReference(key, entry, file);
  reads.set(key, read);
  read.catch(() => {
    if (reads.get(key) === read) {
      reads.delete(key); // a cancelled dialog or a locked store is asked again on the next read
    }
  });
  return read;
};

/** True when the key's line is a `@secret:` reference, readable or broken. */
const isReference = (key: string): boolean => (entries.get(key)?.kind ?? 'plain') !== 'plain';

const declared = (key: string): boolean => isReference(key) || resolveEnv(key) !== undefined;

/** True when the key has a value or a reference to one, without reading a store. */
export const isDeclared = (key: string): boolean => {
  loadSecretsEnv();
  return declared(key);
};

const declaredKeys = (): string[] => {
  loadSecretsEnv();
  return [...new Set([...Object.keys(process.env), ...entries.keys()])].filter(declared);
};

interface SecretStatus {
  name: string;
  location: Location;
  problem?: string;
}

/** The agent's own Claude token, which only Claude Code reads, from `.env.claude.json` beside `.env`. */
export const CLAUDE_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';

const tokenIn = (file: string): unknown => {
  try {
    const settings: unknown = JSON.parse(readFileSync(file, 'utf-8'));
    return isRecord(settings) && isRecord(settings.env) ? settings.env[CLAUDE_TOKEN] : undefined;
  } catch {
    return undefined;
  }
};

/** Where `.env.claude.json`'s token lives, if it has one. Never loaded into the env. */
const claudeTokenStatus = (): SecretStatus[] => {
  const value = loadedFrom ? tokenIn(resolve(dirname(loadedFrom), '.env.claude.json')) : undefined;
  if (typeof value !== 'string') {
    return [];
  }
  const entry = parseSecretValue(value);
  const problem = entry.kind === 'invalid' ? entry.reason : value.trim() ? '' : 'its value is empty';
  return [
    { name: CLAUDE_TOKEN, location: entry.kind === 'ref' ? entry.adapter : 'file', ...(problem ? { problem } : {}) }
  ];
};

/** Each key of `secrets/.env`, then the Claude token, and where its value lives, without reading a store. Never a value. */
export const secretStatus = (): SecretStatus[] => {
  loadSecretsEnv();
  return [
    ...[...entries].map(([name, entry]): SecretStatus => {
      const problem =
        entry.kind === 'invalid'
          ? entry.reason
          : entry.kind === 'plain' && !resolveEnv(name)
            ? 'its line is empty'
            : '';
      return { name, location: entry.kind === 'ref' ? entry.adapter : 'file', ...(problem ? { problem } : {}) };
    }),
    ...claudeTokenStatus()
  ];
};

loadSecretsEnv();

/**
 * Read one environment value through the gate. Trimmed, or `undefined` when
 * unset/blank. A key whose `secrets/.env` line is a `@secret:` reference throws: read it with `secret()`.
 */
export const env = (key: string): string | undefined => {
  loadSecretsEnv();
  if (isReference(key)) {
    throw new Error(`${key} is a @secret: reference in secrets/.env; read it with \`await secret('${key}')\`.`);
  }
  return resolveEnv(key);
};

/** `process.env` without the keys the secret store loaded, for a child process the store isn't meant for. */
export const envWithoutSecrets = (): NodeJS.ProcessEnv => {
  loadSecretsEnv();
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !entries.has(key)));
};
export interface DbConnection {
  name: string;
  envKey: string;
}

const DB_ENV_PREFIX = 'AGENT_DB_';

/** The grammar every key name the `keys` CLI and the secret store accept follows: capitals, digits and underscores. */
export const isKeyName = (key: string): boolean => /^[A-Z][A-Z0-9_]*$/.test(key);

/**
 * A key the keys CLI may keep in a secret store: a secret the plugin reads with `secret()`, or the agent's own Claude
 * token, which its launcher reads. Everything else stays in the file, read by `env()` (a site URL, a username) or by something besides the plugin (a remote MCP server's launch
 * wrapper sources `MCP_<NAME>_TOKEN` from the file).
 */
export const isStorable = (key: string): boolean =>
  isKeyName(key) && ((key.startsWith(DB_ENV_PREFIX) && key.length > DB_ENV_PREFIX.length) || isSensitiveKey(key));

/** The env key a free-form connection name resolves to: `AGENT_DB_<NAME>`. */
export const dbEnvKeyFor = (name: string): string => `${DB_ENV_PREFIX}${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

/** The env key a named connection of `prefix` lives under: `<PREFIX>_<NAME>`, normalised like `AGENT_DB_<NAME>`. */
export const suffixedKey = (prefix: string, name: string): string => `${prefix}_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

/** Every named connection of `prefix` that holds a value (`<PREFIX>_<NAME>`), name lowercased, sorted. */
export const namedKeys = (prefix: string): DbConnection[] => {
  const start = `${prefix}_`;
  return declaredKeys()
    .filter((key) => key.startsWith(start) && key.length > start.length)
    .map((envKey) => ({ name: envKey.slice(start.length).toLowerCase(), envKey }))
    .sort((first, second) => first.name.localeCompare(second.name));
};

/** Every DB connection configured in `secrets/.env` as `AGENT_DB_<NAME>`, name lowercased. */
export const dbConnections = (): DbConnection[] => namedKeys('AGENT_DB');

/** The catch-all GitHub token, used for any owner without a key of its own. */
export const GITHUB_TOKEN_KEY = 'GITHUB_TOKEN';

const GITHUB_OWNER_PREFIX = `${GITHUB_TOKEN_KEY}_`;

/** True for `GITHUB_TOKEN` and every per-owner `GITHUB_TOKEN_<OWNER>` key. */
export const isGitHubTokenKey = (key: string): boolean => key === GITHUB_TOKEN_KEY || key.startsWith(GITHUB_OWNER_PREFIX);

/** The env key an owner's token lives under: `GITHUB_TOKEN_<OWNER>`. Logins are letters, digits and single hyphens, so owners never collide. */
export const githubTokenKeyFor = (owner: string): string =>
  `${GITHUB_OWNER_PREFIX}${owner.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

/** Names of the per-owner GitHub token keys that hold a value, sorted. */
export const githubTokenKeys = (): string[] => {
  return declaredKeys()
    .filter((key) => key.startsWith(GITHUB_OWNER_PREFIX))
    .sort();
};

interface Known {
  name: string;
  form: string;
}

const formsOf = (values: Iterable<readonly [string, string]>): Known[] =>
  [...values].flatMap(([name, value]) => textForms(value).map((form) => ({ name, form })));

const printsOf = (file: string | null | undefined, names: readonly string[]): Map<number, Map<string, string>> =>
  fingerprintIndex(new Map(file ? names.map((name) => [name, readFingerprint(fingerprintsDir(file), name)]) : []));

/** Replaces each known form and each fingerprinted stretch with `<REDACTED:KEY>`, one length at a time, longest first. */
const redact = (
  text: string,
  known: readonly Known[],
  prints: ReadonlyMap<number, ReadonlyMap<string, string>>
): string =>
  [...new Set([...known.map(({ form }) => form.length), ...prints.keys()])]
    .filter((length) => length >= MIN_SCRUB)
    .sort((first, second) => second - first)
    .reduce((out, length) => {
      const literal = known
        .filter(({ form }) => form.length === length)
        .reduce((acc, { name, form }) => (acc.includes(form) ? acc.replaceAll(form, `<REDACTED:${name}>`) : acc), out);
      const byHash = prints.get(length);
      return byHash ? redactLength(literal, length, byHash) : literal;
    }, text);

/**
 * Exact-match redaction for what the brain keeps (session captures, captured notes). Replaces every value in
 * `secrets/.env` (≥12 chars, to avoid scrubbing short common strings), as written and JSON-escaped, with
 * `<REDACTED:KEY_NAME>`, longest first so a value inside another can't expose the rest. The file is read on every call,
 * so a key added since the process started is covered too. A key whose line is a `@secret:` reference is matched by
 * the value this process read (still in use until a restart) and by its current fingerprint, which is how a hook
 * redacts a value it never reads. `settings.local.json` is NOT scrubbed: by design it holds only private, non-secret
 * config.
 */
export function scrubValues(text: string): string {
  loadSecretsEnv();
  const lines = Object.entries(loadedFrom ? readEnvLinesIfAny(loadedFrom) : {}).map(
    ([name, value]) => [name, value, parseSecretValue(value).kind] as const
  );
  const plain = lines.flatMap(([name, value, kind]) => (kind === 'plain' ? [[name, value] as const] : []));
  const refs = lines.flatMap(([name, , kind]) => (kind === 'ref' ? [name] : []));
  return redact(text, formsOf([...plain, ...resolved]), printsOf(loadedFrom, refs));
}

/**
 * The logger's share: only values behind `@secret:` lines, which never enter `process.env` for it to mask, read by this
 * process or matched by fingerprint. A home with plain keys only logs exactly as before.
 */
const scrubStored = (text: string): string => {
  loadSecretsEnv();
  const refs = [...entries.keys()].filter(isReference);
  return refs.length === 0 && resolved.size === 0 ? text : redact(text, formsOf(resolved), printsOf(loadedFrom, refs));
};

addRedactor(scrubStored);
