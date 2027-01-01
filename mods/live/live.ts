import type { EngineInterface, On, SessionState } from 'claude-code';

import { cliArgv } from '../shared/cli';
import { repeat } from '../shared/repeat';
import { listen } from './answers';

// A long turn changes no state; saying so every few minutes keeps it from reading as stopped (the list's ten minutes).
const BEAT_MS = 5 * 60_000;
const REPORT_TIMEOUT_MS = 15_000;

let beating: { cancel: () => void } | undefined;

const stateOf = ({ status, waitingFor }: SessionState): string =>
  status === 'busy'
    ? 'working'
    : status === 'idle'
      ? 'idle'
      : waitingFor === 'permission prompt' || waitingFor === 'sandbox request'
        ? 'needs-permission'
        : 'waiting-input';

// A session anywhere else on the machine reports nothing; the look is in-process, so it costs no process.
async function isInHome($: EngineInterface): Promise<boolean> {
  const root = await $.session.root();
  return $.fs.stat(`${root}/.state/version.json`).then(
    () => true,
    () => false
  );
}

async function report($: EngineInterface, state: string): Promise<void> {
  if (!(await isInHome($))) {
    return;
  }
  const [id, root] = await Promise.all([$.session.id(), $.session.root()]);
  await $.process
    .run(cliArgv($.plugin.root, ['session-state', `--session-id=${id}`, `--state=${state}`]), { cwd: root, timeoutMs: REPORT_TIMEOUT_MS })
    .catch(() => undefined);
}

// Reports go out one after another, so a slow one never lands after the state that followed it.
let reported: Promise<void> = Promise.resolve();
const publish = ($: EngineInterface, state: string): void => {
  reported = reported.then(() => report($, state));
};

/** Each change in what this session is doing goes to the home's live list, for the dashboard's Live now. */
export const registerLive = (on: On): void => {
  // One opened again rests before its first turn, and no change of state says so.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e);
    listen($, await isInHome($));
    return result;
  });

  on('session.state', async ($, e, next) => {
    const state = stateOf(e);
    beating?.cancel();
    listen($, state === 'idle' && (await isInHome($)));
    beating = state === 'working' ? repeat($, BEAT_MS, () => publish($, 'working')) : undefined;
    publish($, state);
    return next(e);
  });
};
