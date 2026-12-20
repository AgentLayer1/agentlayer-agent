/**
 * Loaded before every test file (see `bunfig.toml`).
 *
 * Pins `AGENT_HOME` to a throwaway tree so no suite can ever resolve to the operator's real
 * brain and write session captures, compile state, or reports into it. `config` resolves paths
 * live, so a suite that wants its own home just sets `AGENT_HOME` itself — this is the floor,
 * not a constraint. It exists because the failure mode it prevents is silent: a test that writes
 * real knowledge looks exactly like a passing test.
 *
 * It pins the machine the same way: no `AGENT_*` or `GIT_*` variable from the launching shell, a git with no global or
 * system config, and stand-in host CLIs first on PATH, so a run from a session matches the gate's empty environment
 * and no suite waits on the real `claude`, `codex` or `agy` starting up, or shows a notification through `osascript`.
 *
 * Reads `process.env` directly rather than via `@/shared/env` because importing that module
 * self-loads the home's `secrets/.env` from whatever home is current — which is the thing this
 * file exists to pin first. `shared/naming.ts` is safe to import: side-effect-free, and it
 * owns the runtime-dir name this marks the home with, so the marker can't drift from the guards
 * (`isAgentHome`) that look for it.
 */
import { afterAll } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, resolve } from 'node:path';
import { HOME_MARKER_FILES, RUNTIME_DIR, TEST_HOME_VAR, pluginName } from './shared/naming';

Object.keys(process.env)
  .filter((key) => key.startsWith('AGENT_') || key.startsWith('GIT_'))
  .forEach((key) => delete process.env[key]);

// `mkdtemp`, never a fixed name: $TMPDIR is per-uid, so a stable path would be shared with any
// concurrent `bun test` run on this machine.
const home = mkdtempSync(resolve(tmpdir(), 'agentlayer-test-home-'));
mkdirSync(resolve(home, RUNTIME_DIR), { recursive: true });
writeFileSync(resolve(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
process.env.AGENT_HOME = home;
process.env[TEST_HOME_VAR] = home;

// Codex's data folder too, so no suite reads the operator's Codex config or runs a command against their install:
// `codex_setup` removes and adds the plugin there when its copy is stale.
const codex = mkdtempSync(resolve(tmpdir(), 'agentlayer-test-codex-'));
process.env.CODEX_HOME = codex;

const machine = mkdtempSync(resolve(tmpdir(), 'agentlayer-test-machine-'));
const gitConfig = resolve(machine, 'gitconfig');
writeFileSync(gitConfig, '[user]\n\tname = Test\n\temail = test@example.com\n');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
// No test reaches a remote: git refuses every transport but a local path, so a check that asks GitHub fails at once.
process.env.GIT_ALLOW_PROTOCOL = 'file';
// The per-user state folder too, so no dashboard rebuild in a test writes the machine's real sidebar roster.
process.env.AGENT_STATE_HOME = resolve(machine, 'state');

// An in-memory stand-in for the system secret store, so no suite reads or writes the operator's Keychain or Credential
// Manager. A suite that wants a store to fail replaces a method and puts it back.
const credentials = new Map<string, string>();
const credential = ({ service, name }: { service: string; name: string }): string => `${service}\u0000${name}`;
Object.assign(Bun, {
  secrets: {
    get: async (options) => credentials.get(credential(options)) ?? null,
    set: async (options) => {
      credentials.set(credential(options), options.value);
    },
    delete: async (options) => credentials.delete(credential(options))
  } satisfies typeof Bun.secrets
});

// `bun test` runs in UTC without exporting it, so a CLI a suite spawns would count days in the machine's zone.
process.env.TZ = 'UTC';

// Above every host's version floor. A suite that puts its own stand-ins on PATH puts them in front of these.
const bin = resolve(machine, 'bin');
mkdirSync(bin);
[
  ['claude', '2.9.999 (Claude Code)'],
  ['codex', 'codex-cli 9.999.0'],
  ['agy', '9.999.0'],
  ['osascript', '']
].forEach(([name, version]) => {
  if (process.platform === 'win32') {
    writeFileSync(resolve(bin, `${name}.cmd`), `@echo ${version}\r\n`);
    return;
  }
  writeFileSync(resolve(bin, name), `#!/bin/sh\necho "${version}"\n`);
  chmodSync(resolve(bin, name), 0o755);
});
process.env.PATH = [bin, process.env.PATH].join(delimiter);

// A preload-registered `afterAll` fires once for the whole run, not per file (verified), and
// `bun test` never runs `process.on('exit')` handlers — so this is the only hook that works here.
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(codex, { recursive: true, force: true });
  rmSync(machine, { recursive: true, force: true });
});
