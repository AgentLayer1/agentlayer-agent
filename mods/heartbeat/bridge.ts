import type { EngineInterface } from 'claude-code';

import { fieldsOf, textOf } from './contract';
import { CMUX_BIN, runCli } from './host';
import { pageSurface, parseClicks, type PageClick } from './page';

// How long one wait for a click lasts; the page counts the runner as gone after 45 seconds without hearing from it.
export const BRIDGE_WAIT_MS = 20_000;
// How soon the runner looks again for its page when it isn't open, or a pass failed.
export const BRIDGE_LOOK_MS = 10_000;
const CALL_MS = 5_000;
const PAGE = 'dashboard.sidebar.html';

// A cmux call's output, or null when it failed, timed out or cmux isn't there.
async function cmux($: EngineInterface, args: readonly string[], timeoutMs = CALL_MS): Promise<string | null> {
  const ran = await $.process.run([CMUX_BIN, ...args], { timeoutMs }).catch(() => null);
  return ran?.exitCode === 0 ? ran.stdout.trim() : null;
}

function browser($: EngineInterface, ref: string, ...args: string[]): Promise<string | null> {
  return cmux($, ['browser', '--surface', ref, ...args]);
}

// The address the dashboard rebuild gives the page, as cmux reports it.
const pageUrl = (root: string): string => `file://${encodeURI(`${root.replace(/\/$/, '')}/${PAGE}`)}`;

// One click run once in this home by the CLI, which says how it went.
async function runClick($: EngineInterface, click: PageClick): Promise<{ ok: boolean; line: string }> {
  try {
    const said = fieldsOf(JSON.parse(await runCli($, ['cmux', 'act', 'line' in click ? click.line : `open ${click.open}`])));
    const status = textOf(said.status);
    return { ok: status !== undefined && status !== 'failed', line: textOf(said.line) ?? 'Done.' };
  } catch (error) {
    return { ok: false, line: `Didn't work: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * One wait for clicks on this home's sidebar page, wherever cmux shows it: the page hears the runner is there, the
 * clicks it hands over run in order and each gets its answer. How long until the next pass.
 */
export async function bridgePass($: EngineInterface): Promise<number> {
  const [root, tree] = await Promise.all([$.session.root(), cmux($, ['--json', 'tree', '--all'])]);
  const ref = tree === null ? null : pageSurface(JSON.parse(tree), pageUrl(root));
  if (!ref || (await browser($, ref, 'eval', 'agentlayerBridge.attach()')) === null) {
    return BRIDGE_LOOK_MS;
  }
  const waited = await cmux(
    $,
    ['browser', '--surface', ref, 'wait', '--function', 'agentlayerBridge.pending()', '--timeout-ms', String(BRIDGE_WAIT_MS)],
    BRIDGE_WAIT_MS + CALL_MS
  );
  if (waited === null) {
    return 0;
  }
  const clicks = parseClicks((await browser($, ref, 'eval', 'agentlayerBridge.take()')) ?? '');
  await clicks.reduce(
    (done, click) =>
      done.then(async () => {
        const answer = { n: click.n, ...(await runClick($, click)) };
        await browser($, ref, 'eval', `agentlayerBridge.answer(${JSON.stringify(answer)})`);
      }),
    Promise.resolve()
  );
  return 0;
}

let generation = 0;

/**
 * Starts the runner's bridge beside its pulse, in a tab inside cmux: the sidebar page's buttons run here while this
 * tab is the runner. It reads none of the runner's state, so it never waits on a tick; a later start or `stopBridge`,
 * which every way out of being the runner calls, ends it.
 */
export async function startBridge($: EngineInterface): Promise<void> {
  generation += 1;
  const mine = generation;
  if (!(await $.env.get('CMUX_SURFACE_ID'))) {
    return;
  }
  const pass = async (): Promise<void> => {
    if (mine !== generation) {
      return;
    }
    const next = await bridgePass($).catch(() => BRIDGE_LOOK_MS);
    if (mine === generation) {
      $.clock.after(next, () => void pass());
    }
  };
  // A second after the pulse starts, so its first beat and tick go first.
  $.clock.after(1_000, () => void pass());
}

/** Ends the bridge; a pass in flight finishes and schedules nothing more. */
export function stopBridge(): void {
  generation += 1;
}
