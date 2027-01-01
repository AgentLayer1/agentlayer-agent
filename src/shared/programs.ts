import { env } from '@/shared/env';
import { existsSync, readFileSync } from 'node:fs';
import { win32 } from 'node:path';

interface Machine {
  readonly platform?: NodeJS.Platform;
  readonly which?: (name: string) => string | null;
}

const onPath = (name: string): string | null => Bun.which(name, { PATH: env('PATH') ?? '' });

/**
 * A command as this computer can start it. On Windows npm installs a program as a `.cmd` file, which only a shell starts
 * and whose arguments a shell would read again, so the script it wraps is run with Node instead.
 */
export const startable = (
  [name, ...args]: readonly [string, ...string[]],
  { platform = process.platform, which = onPath }: Machine = {}
): [string, ...string[]] => {
  const found = platform === 'win32' ? which(name) : null;
  if (!found || !/\.(cmd|bat)$/i.test(found)) {
    return [found ?? name, ...args];
  }
  const script = /"%(?:~dp0|dp0%)\\?([^"%]+\.[cm]?js)"/.exec(readFileSync(found, 'utf-8'))?.[1];
  return script ? [which('node') ?? 'node', win32.join(win32.dirname(found), script), ...args] : [found, ...args];
};

/** A Unix program for a job's command: on Windows the one Git for Windows brings, which isn't on PATH. */
export const unixProgram = (
  name: 'sh' | 'grep',
  {
    platform = process.platform,
    which = onPath,
    exists = existsSync
  }: Machine & { exists?: (path: string) => boolean } = {}
): string => {
  if (platform !== 'win32') {
    return name === 'sh' ? '/bin/sh' : name;
  }
  const git = which('git') ?? '';
  const above = [
    win32.dirname(git),
    win32.dirname(win32.dirname(git)),
    win32.dirname(win32.dirname(win32.dirname(git)))
  ];
  const root = above.find((folder) => exists(win32.join(folder, 'usr', 'bin', 'grep.exe')));
  // `bin\sh.exe` sets up the PATH the other Unix programs are on; the one in `usr\bin` doesn't.
  return root ? win32.join(root, ...(name === 'sh' ? ['bin', 'sh.exe'] : ['usr', 'bin', 'grep.exe'])) : name;
};

/** What a Windows host that runs PowerShell is told about the skills' commands, which are written for bash. */
export const bashNote = (machine: Parameters<typeof unixProgram>[1] = {}): string => {
  const shell = unixProgram('sh', machine);
  return `Commands here run in PowerShell, and the skills' \`bash\` blocks are bash: write such a block to a temporary .sh file and run it with \`& '${shell}' <file>\`, its paths with forward slashes. Run a single \`git\`, \`gh\` or \`bun\` command as it is, so this home's rules can read it.`;
};
