import type { EngineInterface } from 'claude-code';

import { fieldsOf, parseJson, textOf } from '../../../heartbeat/contract';
import { errorText } from '../../../shared/cli';
import { runCli } from '../../../shared/run-cli';
import { PAGE_CALLS, pageUrl, parseTake, type PageClick } from '../../page';
import { cmux } from './cli';
import { pageSurface } from './read';
import { cmuxLocate } from './workstation';

// How long one wait for a click lasts; the page counts the runner as gone after 45 seconds without hearing from it.
const BRIDGE_WAIT_MS = 20_000;
const BRIDGE_LOOK_MS = 10_000;
const BRIDGE_START_AFTER_MS = 1_000;

function browser($: EngineInterface, ref: string, args: string[], timeoutMs?: number): Promise<string | null> {
  return cmux($, ['browser', '--surface', ref, ...args], timeoutMs);
}

async function runClick($: EngineInterface, click: PageClick): Promise<{ ok: boolean; line: string }> {
  try {
    const said = fieldsOf(parseJson(await runCli($, ['workstations', 'sidebar', 'act', click.line])));
    const status = textOf(said.status);
    return { ok: status !== undefined && status !== 'failed', line: textOf(said.line) ?? 'Done.' };
  } catch (error) {
    return { ok: false, line: `Didn't work: ${errorText(error)}` };
  }
}

// Each pass checks in with a take, which hands over one click and only on this home's page; with none, it waits for one.
async function passThenDelayMs($: EngineInterface): Promise<number> {
  const [root, tree] = await Promise.all([$.session.root(), cmux($, ['--json', 'tree', '--all'])]);
  const page = pageUrl(root);
  const ref = tree === null ? null : pageSurface(parseJson(tree), page);
  const taken = ref ? parseTake((await browser($, ref, ['eval', PAGE_CALLS.take(page)])) ?? '') : null;
  if (!ref || !taken) {
    return BRIDGE_LOOK_MS;
  }
  if (taken.click) {
    const result = await runClick($, taken.click);
    await browser($, ref, ['eval', PAGE_CALLS.answer({ doc: taken.doc, n: taken.click.n, ...result })]);
    return 0;
  }
  const started = await $.clock.now();
  const wait = ['wait', '--function', PAGE_CALLS.pending, '--timeout-ms', String(BRIDGE_WAIT_MS)];
  if ((await browser($, ref, wait, BRIDGE_WAIT_MS + 5_000)) === null) {
    // A wait that ends long before its timeout was refused, not idle: take again later rather than at once.
    return (await $.clock.now()) - started < BRIDGE_WAIT_MS / 2 ? BRIDGE_LOOK_MS : 0;
  }
  return 0;
}

let generation = 0;

/**
 * Runs the sidebar page's buttons from this runner tab when it is inside cmux; `cmuxStopBridge` or a later start ends
 * it. It starts at once, so a stop that lands straight after still ends it, and its first pass finds out whether there
 * is cmux to bridge.
 */
export function cmuxStartBridge($: EngineInterface): void {
  cmuxStopBridge();
  const mine = generation;
  const pass = async (first: boolean): Promise<void> => {
    if (mine !== generation || (first && (await cmuxLocate($)) === undefined)) {
      return;
    }
    const next = await passThenDelayMs($).catch(() => BRIDGE_LOOK_MS);
    if (mine === generation) {
      $.clock.after(next, () => void pass(false));
    }
  };
  $.clock.after(BRIDGE_START_AFTER_MS, () => void pass(true));
}

/** Ends the bridge; a pass in flight finishes and schedules nothing more. */
export function cmuxStopBridge(): void {
  generation += 1;
}
