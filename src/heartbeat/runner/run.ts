import { FOLDERS } from '@/config';
import type { Seen } from '@/heartbeat/decide';
import { readRunner, readView } from '@/heartbeat/view';
import type { EngineRun, HostAdapter } from '@/hosts/contract';
import { pageReaderInstalled } from '@/browser/deps';
import { SEARCH_KEYS } from '@/browser/web-search';
import { agentDisplayName } from '@/shared/agent-name';
import { isDeclared } from '@/shared/env';
import { log as baseLog } from '@/shared/log';
import { CLI_PATH, PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { runOwnScript } from '@/shared/own-script';
import { messageOf } from '@/shared/utils';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MINUTE_MS, clockOf, parseAnswer, parseJson } from '../../../mods/heartbeat/contract';
import type { Answer, Run } from '../../../mods/types';
import { startJob } from './job';
import { beatLock, dropLock, holdsLock, takeLock } from './lock';
import { endedLine, nextLine, startedLine } from './said';

const log = baseLog.with('heartbeat');

// A pulse this late means the machine slept: one missed period, and a minute's grace.
const SLEPT_MS = 2 * MINUTE_MS;

// One that hangs would leave the lock beating over a heartbeat that does nothing.
const TICK_TIMEOUT_MS = 2 * MINUTE_MS;

// The Mac app gives a runner ten seconds to let its lock go: the tick under way gets half of these, the last one the rest.
const LEAVING_MS = 9_000;

type Ends = NonNullable<Seen['ended']>;

export interface RunnerDeps {
  readonly host: HostAdapter;
  /** Starts the runner's token, so whatever started it knows its own. */
  readonly id: string;
  readonly every: number;
  readonly now?: () => number;
  /** One `heartbeat tick`; null when it failed. */
  readonly tick?: (seen: Seen, stop: AbortSignal) => Promise<Answer | null>;
  readonly start?: (run: Run, holds: () => boolean) => EngineRun;
  /** Takes each line for whoever watches the runner's window. */
  readonly say?: (line: string) => void;
}

/** `heartbeat tick` in a process of its own, as Claude's runner asks it, so the rules are one and always the newest. */
const tickOnce = async (seen: Seen, signal: AbortSignal): Promise<Answer | null> => {
  const { isOk, out, why } = await runOwnScript([CLI_PATH, 'heartbeat', 'tick'], {
    cwd: FOLDERS.HOME,
    env: { ...process.env, AGENT_HOME: FOLDERS.HOME },
    timeoutMs: TICK_TIMEOUT_MS,
    stdin: JSON.stringify(seen),
    signal
  });
  const answer = isOk ? parseAnswer(out) : null;
  if (!answer) {
    log.warn(`the tick failed: ${why}`);
  }
  return answer;
};


const inboxWaits = (): boolean => {
  try {
    return readdirSync(FOLDERS.INBOX).some((name) => name.endsWith('.json'));
  } catch {
    return false;
  }
};

/** The plugin's version on disk, never this process's own, which stays what it was when it started. */
const versionOnDisk = (): unknown => {
  try {
    const manifest = parseJson(readFileSync(resolve(PLUGIN_SOURCE_ROOT, '.claude-plugin', 'plugin.json'), 'utf-8'));
    return typeof manifest === 'object' && manifest !== null ? Reflect.get(manifest, 'version') : undefined;
  } catch {
    return undefined;
  }
};

// Codex's own search isn't there for a job like this, so it searches with the plugin's, which needs a key.
const hasWeb = (): boolean => SEARCH_KEYS.some(isDeclared) && pageReaderInstalled();

const STAY = { on: 'on', lost: 'lost', updated: 'updated' } as const;
type Stay = (typeof STAY)[keyof typeof STAY];

export interface Runner {
  /**
   * One beat, then a tick when there is news and the jobs it hands over; whether the runner should go on. Called again
   * while a slow tick still runs, it only beats.
   */
  readonly pulse: () => Promise<Stay>;
  /** Resolves when a job next ends, so its end is recorded without waiting for the minute. */
  readonly nextEnd: () => Promise<void>;
  /** Ends the jobs, records them, and lets the lock go; `isOff` says the heartbeat stops on purpose. */
  readonly leave: (isOff: boolean) => Promise<void>;
}

/** Takes the heartbeat for this process, or says who has it. */
export const openRunner = ({
  host,
  id,
  every,
  now = Date.now,
  tick = tickOnce,
  start = (run, holds) => startJob(run, { host, holds, now }),
  say = () => undefined
}: RunnerDeps): Runner | { taken: string } => {
  const at = new Date(now()).toISOString();
  const token = `${id}@${now().toString(36)}`;
  const standing = takeLock(
    { token, session: id, title: `${agentDisplayName()} · ${host.title}`, since: at, beatAt: at, every },
    now
  );
  if (standing) {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      taken: `${standing.title} already runs this heartbeat, since ${clockOf(standing.since, zone)}. Turn it off there first.`
    };
  }

  const jobs = new Map<string, EngineRun>();
  const version = versionOnDisk();
  const holds = (): boolean => holdsLock(token, now);
  let ends: Ends = [];
  let attached: readonly string[] = [];
  let nextAt = 0;
  let pulsedAt = 0;
  let revision = 0;
  let hasSlept = false;
  let isLeaving = false;
  let ticking: Promise<unknown> | undefined;
  let stopTick = new AbortController();
  let heard = Promise.withResolvers<void>();
  /** The job each run not yet said to have ended is for. */
  const names = new Map<string, string>();
  let saidNext: string | undefined;

  const sayEnds = (sent: Ends): void => {
    const view = readView();
    sent.forEach(({ agentId }) => {
      const job = names.get(agentId);
      if (job !== undefined && names.delete(agentId)) {
        say(endedLine(job, view, now()));
      }
    });
  };

  const sayNext = (): void => {
    const line = jobs.size === 0 ? nextLine(readView(), now()) : undefined;
    if (line !== undefined && line !== saidNext) {
      saidNext = line;
      say(line);
    }
  };

  const begin = (run: Run): void => {
    // The run's own id names its worker: a runner never starts one twice.
    const job = start(run, holds);
    jobs.set(run.id, job);
    names.set(run.id, run.job);
    saidNext = undefined;
    say(startedLine(run.job, now()));
    void job.ended.then(({ reason, answer }) => {
      jobs.delete(run.id);
      ends = [...ends, { agentId: run.id, reason, answer }];
      heard.resolve();
      heard = Promise.withResolvers<void>();
    });
  };

  const stopJobs = async (ids: readonly string[], reason: string): Promise<void> => {
    await Promise.all(
      ids.flatMap((run) => {
        const job = jobs.get(run);
        job?.stop(reason);
        return job ? [job.ended] : [];
      })
    );
  };

  const ask = async (isOff = false): Promise<Answer | null> => {
    const [sent, slept, told] = [ends, hasSlept, [...jobs.keys()]];
    const known = [...new Set([...told, ...sent.map(({ agentId }) => agentId)])];
    const answer = await tick({
      token,
      agents: told,
      attached: known.map((run) => ({ runId: run, agentId: run })),
      ended: sent,
      ...(slept ? { slept: true } : {}),
      ...(hasWeb() ? {} : { noWeb: true }),
      ...(isOff ? { off: true } : {})
    }, stopTick.signal).catch((error: unknown) => {
      log.warn(`the tick failed: ${messageOf(error)}`);
      return null;
    });
    if (!answer?.runner) {
      nextAt = now() + MINUTE_MS;
      return null;
    }
    ends = ends.filter((end) => !sent.includes(end));
    attached = told;
    hasSlept = slept ? false : hasSlept;
    revision = answer.revision;
    nextAt = Date.parse(answer.nextAt) || now() + MINUTE_MS;
    sayEnds(sent);
    return answer;
  };

  // Another tick since this runner's own can leave model work waiting, which only the runner's tick starts.
  const waitsForUs = (): boolean => {
    const view = readView();
    return view !== null && view.waiting.length > 0 && view.revision > revision;
  };

  const hasNews = (): boolean =>
    hasSlept ||
    now() >= nextAt ||
    ends.length > 0 ||
    [...jobs.keys()].some((run) => !attached.includes(run)) ||
    inboxWaits() ||
    waitsForUs();

  const tickAndStart = async (isStale: boolean): Promise<void> => {
    const answer = await ask();
    if (!answer) {
      return;
    }
    await stopJobs(
      [...jobs.keys()].filter((run) => !answer.runs.some((item) => item.id === run)),
      'dropped'
    );
    // A sleep, a takeover or an update can land while the tick runs, and then nothing new starts here.
    if (isLeaving || isStale || hasSlept || now() - pulsedAt > SLEPT_MS || !holds()) {
      return;
    }
    answer.runs.filter((run) => run.runner === token && run.prompt && !run.agentId && !jobs.has(run.id)).forEach(begin);
    sayNext();
  };

  const pulse = async (): Promise<Stay> => {
    const time = now();
    hasSlept = hasSlept || (pulsedAt > 0 && time - pulsedAt > SLEPT_MS);
    pulsedAt = time;
    if (!beatLock(token, now)) {
      await stopJobs([...jobs.keys()], 'lost');
      return STAY.lost;
    }
    const isStale = version !== undefined && versionOnDisk() !== version;
    if (isStale && jobs.size === 0 && ends.length === 0) {
      return STAY.updated;
    }
    if (!ticking && hasNews()) {
      ticking = tickAndStart(isStale).finally(() => {
        ticking = undefined;
      });
      await ticking;
    }
    return STAY.on;
  };

  const leave = async (isOff: boolean): Promise<void> => {
    isLeaving = true;
    const underWay = stopTick;
    const late = setTimeout(() => underWay.abort(), LEAVING_MS / 2);
    const finish = async (): Promise<void> => {
      await Promise.all([ticking?.catch(() => undefined), stopJobs([...jobs.keys()], 'off')]);
      if (isOff && readRunner()?.token === token) {
        stopTick = new AbortController();
        await ask(true);
      }
    };
    // Whatever hangs, the lock goes in time: what it held up ends with this process.
    try {
      await Promise.race([finish(), Bun.sleep(LEAVING_MS)]);
    } finally {
      clearTimeout(late);
      stopTick.abort();
      dropLock(token);
    }
  };

  return { pulse, leave, nextEnd: () => heard.promise };
};

type Left = Exclude<Stay, 'on'>;

const LEFT: Readonly<Record<Left, string>> = {
  lost: 'Another runner took the heartbeat, or its lock was removed, so this one stopped.',
  updated: 'The plugin was updated, so this runner stopped. Start it again to run the new version.'
};

/** `heartbeat run`: holds the heartbeat until it is stopped, loses the lock, or the plugin is updated. */
export const runHere = async (deps: RunnerDeps): Promise<number> => {
  const runner = openRunner({ say: console.log, ...deps });
  if ('taken' in runner) {
    console.error(runner.taken);
    return 1;
  }
  const { promise: stopped, resolve: stop } = Promise.withResolvers<'stop'>();
  (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).forEach((signal) => process.on(signal, () => stop('stop')));
  console.log(`${agentDisplayName()}'s heartbeat runs here on ${deps.host.title}. Ctrl-C turns it off.`);

  // A loop, since this lives for days and a call that awaits the next would keep every one before it.
  const live = async (): Promise<Left | 'stop'> => {
    while (true) {
      // Set before the pulse, so the next beat comes on time however long its tick takes.
      const [due, ended] = [Bun.sleep(MINUTE_MS), runner.nextEnd()];
      const pulsed = runner.pulse().catch((error: unknown) => {
        log.warn(`a beat failed, and the next one tries again: ${messageOf(error)}`);
      });
      const stay = await Promise.race([pulsed, due, stopped]);
      if (stay && stay !== STAY.on) {
        return stay;
      }
      if (await Promise.race([due, ended, stopped])) {
        return 'stop';
      }
    }
  };
  const why = await live();
  await runner.leave(why === 'stop');
  if (why === 'stop') {
    console.log('The heartbeat is off.');
    return 0;
  }
  console.error(LEFT[why]);
  return why === 'updated' ? 0 : 1;
};
