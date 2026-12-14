import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_MARKER_FILES, pluginName, RUNTIME_DIR } from '@/shared/naming';
import { installDependencies } from './install';
import { installProfile } from './sandbox-profile';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'install-test-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A sandboxed shell can't nest a sandbox, so there the live test skips; the plugin's gate runs outside one.
const canSandbox =
  process.platform === 'darwin' &&
  Bun.spawnSync(['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true']).exitCode === 0;

const project = (name: string, pkg: object): string => {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
};

describe('the install profile', () => {
  const profile = installProfile({
    checkout: '/repo',
    scratch: '/scratch',
    extraWritable: ['/store'],
    home: '/Users/ada'
  });

  test('writes only the checkout, the scratch folder and the stores, and never the checkout’s .git', () => {
    expect(profile).toContain('(allow file-write* (subpath "/repo") (subpath "/scratch") (subpath "/store")');
    expect(profile).toContain('(deny file-write* (subpath "/repo/.git")');
    expect(profile.match(/\(allow file-write\*/g)).toHaveLength(1);
  });

  test('reaches HTTPS and DNS, nothing else on the network, and reads no keys', () => {
    expect(profile.match(/network-outbound \(remote ip/g)).toHaveLength(1);
    expect(profile).toContain('(remote ip "*:443")');
    expect(profile).toContain('(subpath "/Users/ada/.ssh")');
  });
});

describe('installDependencies', () => {
  test('refuses a folder holding the agent home, whose scripts could write all of it', async () => {
    const outer = project('outer', { name: 'outer' });
    const home = join(outer, 'home');
    mkdirSync(join(home, RUNTIME_DIR), { recursive: true });
    writeFileSync(join(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
    const previous = process.env.AGENT_HOME;
    process.env.AGENT_HOME = home;
    try {
      await expect(installDependencies({ checkout: outer })).rejects.toThrow('would let its scripts write all of');
    } finally {
      process.env.AGENT_HOME = previous;
    }
  });

  test('refuses a folder with no package.json', async () => {
    await expect(installDependencies({ checkout: root })).rejects.toThrow('with a package.json');
  });

  test.skipIf(!canSandbox)(
    "runs the install's scripts in the sandbox: they write the checkout, and nothing outside it",
    async () => {
      const outside = realpathSync(mkdtempSync(join(tmpdir(), 'install-outside-')));
      const escaped = join(outside, 'escaped.txt');
      const dir = project('confined', {
        name: 'confined',
        scripts: { postinstall: `echo in > inside.txt && (echo out > ${escaped} || true)` }
      });
      try {
        const result = await installDependencies({ checkout: dir });

        expect(result).toMatchObject({ packageManager: 'bun', confined: true, ok: true });
        expect(existsSync(join(dir, 'inside.txt'))).toBe(true);
        expect(existsSync(escaped)).toBe(false);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    },
    60_000
  );
});
