import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from '../../../src/shared/home-files';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TIMEOUT_MS = 15_000;

type Verdict = { kind: 'accepted' } | { kind: 'refused'; said: string } | { kind: 'unchecked'; why: string };

/**
 * Whether Codex accepts the config lines made for a home. It refuses a whole config over one path or value it can't
 * read, and a session there would not start. Asked of a throwaway home and Codex folder, before the real one is written,
 * and of the plugin's own lines alone: the operator's may name files only their own home has.
 */
export const askCodex = (config: string, profile: string): Verdict => {
  const codex = Bun.which('codex', { PATH: process.env.PATH ?? '' });
  if (!codex) {
    return { kind: 'unchecked', why: "the codex command wasn't found" };
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-check-')));
  const [bare, home, codexHome] = ['bare', 'home', 'codex'].map((name) => join(root, name)) as [string, string, string];
  const run = (cwd: string, args: string[]) => {
    const proc = Bun.spawnSync([codex, 'sandbox', ...args, '--', 'echo', 'ok'], {
      cwd,
      env: { ...process.env, CODEX_HOME: codexHome },
      stdin: 'ignore',
      timeout: TIMEOUT_MS
    });
    return { code: proc.exitCode, said: proc.stderr.toString().trim().split('\n').at(-1) ?? '' };
  };
  try {
    [bare, join(home, '.codex'), codexHome].forEach((folder) => mkdirSync(folder, { recursive: true }));
    writeFileSync(join(home, '.codex', 'config.toml'), config);
    writeFileSync(join(codexHome, 'config.toml'), `[projects.${JSON.stringify(home)}]\ntrust_level = "trusted"\n`);
    if (run(bare, []).code !== 0) {
      return { kind: 'unchecked', why: "Codex can't start its sandbox here" };
    }
    const { code, said } = run(home, ['-P', profile]);
    if (code === null) {
      return { kind: 'unchecked', why: `Codex gave no answer in ${TIMEOUT_MS / 1_000} seconds` };
    }
    return code === 0 ? { kind: 'accepted' } : { kind: 'refused', said: said || 'it gave no reason' };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
