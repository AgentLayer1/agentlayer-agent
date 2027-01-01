import { existsSync, readdirSync } from 'node:fs';
import type { BrowserContext, BrowserContextOptions, BrowserType } from 'playwright';
import { log } from '@/shared/log';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { readable } from '@/shared/readable';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AcquiredContext {
  context: BrowserContext;
  close: () => Promise<void>;
}

/**
 * The playwright chromium, checked for its binary. `PLAYWRIGHT_BROWSERS_PATH=0` is set by whatever
 * launches the server (the Claude manifest, the home's Codex registration) so playwright resolves the
 * browser inside the plugin's own `node_modules/playwright/.local-browsers/`, the postinstall location.
 */
export async function getChromium(): Promise<BrowserType> {
  let chromium: BrowserType;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw new Error(
      `playwright package is not installed. Run \`( cd "${PLUGIN_SOURCE_ROOT}" && bun install )\` from a normal terminal.`
    );
  }
  if (!hasBinary(chromium)) {
    throw new Error(
      "Chromium binary is missing — the plugin's postinstall didn't complete. " +
        `Run \`( cd "${PLUGIN_SOURCE_ROOT}" && PLAYWRIGHT_BROWSERS_PATH=0 bunx playwright install chromium )\` from a normal terminal (outside Claude Code) so the download bypasses the sandbox.`
    );
  }
  return chromium;
}

const hasBinary = (chromium: BrowserType): boolean => {
  const binaryPath = chromium.executablePath();
  return Boolean(binaryPath) && existsSync(binaryPath);
};

/** Whether playwright's Chromium is installed, without launching anything. */
export const chromiumInstalled = (): boolean => {
  try {
    const { chromium } = require('playwright') as typeof import('playwright');
    return hasBinary(chromium);
  } catch {
    return false;
  }
};

/**
 * Whether the Chromium the servers use is there, for a process that isn't one: looks for its folder, since playwright
 * places the browser by an environment variable only the servers are given.
 */
export const pageReaderInstalled = (): boolean =>
  ['playwright', 'playwright-core'].some((name) => {
    try {
      return readdirSync(join(PLUGIN_SOURCE_ROOT, 'node_modules', name, '.local-browsers')).some((entry) =>
        entry.startsWith('chromium')
      );
    } catch {
      return false;
    }
  });

// On a fresh Linux/WSL2 distro chromium's system libs (libnss3, libgbm1, libasound2) are missing; `playwright install-deps`
// fixes it but needs sudo, so postinstall can't run it.
const MISSING_DEPS_RE = /shared librar|missing dependencies|libnss|libgbm|libatk|libasound/i;

// Under bun, chromium's DevTools pipe now and then breaks at startup: chromium exits cleanly and Playwright waits out
// its whole 180s launch timeout. A healthy launch takes seconds, so time out early and launch again; three attempts
// stay inside the host's 120s MCP tool budget.
const LAUNCH_TIMEOUT_MS = 20_000;
const LAUNCH_ATTEMPTS = 3;

const isTimeout = (err: unknown): boolean => err instanceof Error && err.name === 'TimeoutError';

const launchWithRetry = async <T>(launchFn: (timeout: number) => Promise<T>, attempt: number): Promise<T> => {
  try {
    return await launchFn(LAUNCH_TIMEOUT_MS);
  } catch (err) {
    if (!isTimeout(err) || attempt >= LAUNCH_ATTEMPTS) {
      throw err;
    }
    log.warn(`chromium launch timed out (attempt ${attempt}/${LAUNCH_ATTEMPTS}), retrying`);
    return launchWithRetry(launchFn, attempt + 1);
  }
};

/**
 * Wrap any chromium launch (`launch` or `launchPersistentContext`), passing it the launch timeout to use. A timed-out
 * launch is retried, and a missing-system-libs failure on Linux/WSL2 rethrows with the install-deps fix.
 */
export async function withBrowserLaunch<T>(launchFn: (timeout: number) => Promise<T>): Promise<T> {
  try {
    return await launchWithRetry(launchFn, 1);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (process.platform === 'linux' && MISSING_DEPS_RE.test(message)) {
      throw new Error(
        'Chromium launched but is missing system libraries (libnss3, libgbm1, libasound2, …). ' +
          'On Linux/WSL2 these are not installed by default. Run once from a normal terminal:\n' +
          `  sudo "${PLUGIN_SOURCE_ROOT}/node_modules/.bin/playwright" install-deps chromium\n` +
          `Original error: ${message}`
      );
    }
    throw err;
  }
}

const isReadable = (url: string): boolean => {
  try {
    return Boolean(readable(fileURLToPath(url)));
  } catch {
    return false;
  }
};

/**
 * Holds every file a page on disk loads to the home's Read rules, not only the page asked for. For those pages alone:
 * with any route in place Playwright answers a web page's CORS preflights itself, which would hide a real failure.
 */
export const holdFilesToReadRules = (context: BrowserContext): Promise<unknown> =>
  context.route(
    (url) => url.protocol === 'file:',
    (route) => (isReadable(route.request().url()) ? route.continue() : route.abort())
  );

export const acquireContext = async (
  chromium: BrowserType,
  options?: BrowserContextOptions
): Promise<AcquiredContext> => {
  const browser = await withBrowserLaunch((timeout) => chromium.launch({ headless: true, timeout }));
  try {
    const context = await browser.newContext(options);
    return { context, close: () => browser.close() };
  } catch (error) {
    await browser.close().catch(() => {});
    throw error;
  }
};
