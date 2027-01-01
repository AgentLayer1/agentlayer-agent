import { spawn } from 'node:child_process';

// Not `start` on Windows: it's built into cmd, which also cuts a URL at its first `&`.
const OPENERS: Partial<Record<NodeJS.Platform, readonly [string, ...string[]]>> = {
  darwin: ['open'],
  win32: ['rundll32', 'url.dll,FileProtocolHandler']
};

/** Opens a URL in the operator's browser. One that can't start is ignored: the caller prints the URL too. */
export const openUrl = (url: string, platform: NodeJS.Platform = process.platform): void => {
  const [command, ...args] = OPENERS[platform] ?? ['xdg-open'];
  spawn(command, [...args, url], { detached: true, stdio: 'ignore' })
    .on('error', () => undefined)
    .unref();
};
