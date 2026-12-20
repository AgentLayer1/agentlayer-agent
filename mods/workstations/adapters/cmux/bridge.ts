import type { EngineInterface, HookStream, ProcessSpawnChunk, ProcessSpawnResult } from 'claude-code';

import { fieldsOf, parseJson, textOf } from '../../../heartbeat/contract';
import { errorText } from '../../../shared/cli';
import { runCli } from '../../../shared/run-cli';
import { PAGE_CALLS, pageUrl, parseTake, type PageClick } from '../../page';
import { CMUX_BIN, cmux } from './cli';
import { activeFolder, activeWindow, dockMove, pageSurface, selectedWorkspace, windowOf } from './read';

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

// `selected` is the workspace its event names; without one, the workspace the operator is in now. Only the Dock of the
// window that holds it moves.
async function dockToThisHome($: EngineInterface, selected?: { folder: string; workspace: string | undefined }): Promise<void> {
  const [root, listed] = await Promise.all([$.session.root(), cmux($, ['--json', 'tree', '--all'])]);
  const tree = listed === null ? null : parseJson(listed);
  const window = (selected?.workspace ? windowOf(tree, selected.workspace) : undefined) ?? activeWindow(tree);
  const workspaces =
    selected === undefined ? await cmux($, ['--json', 'workspace', 'list', ...(window ? ['--window', window] : [])]) : null;
  const folder = selected?.folder ?? (workspaces === null ? undefined : activeFolder(tree, parseJson(workspaces)));
  const move = dockMove(tree, folder, root, window);
  if (move) {
    await browser($, move.ref, ['goto', move.url]);
  }
}

let generation = 0;
let follower: HookStream<ProcessSpawnChunk, ProcessSpawnResult> | undefined;

// cmux's workspace selections, as they happen, for as long as this bridge runs: leaving the loop ends the child.
async function followSelections($: EngineInterface, mine: number): Promise<void> {
  const events = $.process.spawn({
    argv: [CMUX_BIN, 'events', '--name', 'workspace.selected', '--reconnect', '--no-heartbeat', '--no-ack']
  });
  follower = events;
  const pending = { text: '' };
  for await (const { text } of events) {
    if (mine !== generation) {
      break;
    }
    const lines = `${pending.text}${text}`.split('\n');
    pending.text = lines.pop() ?? '';
    const selected = lines.map(selectedWorkspace).findLast((found) => found !== undefined);
    if (selected !== undefined) {
      await dockToThisHome($, selected).catch(() => undefined);
    }
  }
}

/** Runs the sidebar page's buttons from this runner tab in cmux; `stopBridge` or a later start ends it. */
export async function startBridge($: EngineInterface): Promise<void> {
  stopBridge();
  const mine = generation;
  const pass = async (): Promise<void> => {
    if (mine !== generation) {
      return;
    }
    const next = await passThenDelayMs($).catch(() => BRIDGE_LOOK_MS);
    if (mine === generation) {
      $.clock.after(next, () => void pass());
    }
  };
  $.clock.after(BRIDGE_START_AFTER_MS, () => void pass());
  void followSelections($, mine).catch(() => undefined);
  // A runner that starts while one of its home's workspaces is selected brings the Dock's sidebar to its page.
  void dockToThisHome($).catch(() => undefined);
}

/** Ends the bridge and its watch on workspace selections; a pass in flight finishes and schedules nothing more. */
export function stopBridge(): void {
  generation += 1;
  void follower?.return({ code: null, signal: null });
  follower = undefined;
}
