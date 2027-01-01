import type { HeartbeatView, ViewCard } from '@/heartbeat/view';
import type { Health, HealthInput } from '../../mods/heartbeat/contract';
import type { Group, Standing, Tone } from '../../mods/shared/lanes';

/** What the Heartbeats page's renderer is built with: the rules and words it shares with the rest of the plugin. */
export interface HeartbeatPageConfig {
  readonly laneOrder: readonly Group[];
  readonly laneDetail: Readonly<Record<Group, string>>;
  readonly laneTone: Readonly<Record<Group, Tone>>;
  readonly standingOf: Readonly<Record<Group, Standing>>;
  readonly standings: readonly Standing[];
  readonly standingLabel: Readonly<Record<Standing, string>>;
  readonly outcomeTone: Readonly<Record<string, string>>;
  readonly timeZone: string;
  readonly agent: string;
  /** How to start the heartbeat in this home's host. */
  readonly start: string;
  /** The app a report opens in (`{path}` stands for it), or '' to open it as a file. */
  readonly markdownUrl: string;
}

/** The page's parts the renderer redraws: the stat strip and each tab's panel. */
export interface HeartbeatPageParts {
  readonly strip: string;
  readonly now: string;
  readonly jobs: string;
  readonly runs: string;
}

export interface HeartbeatPageRenderer {
  readonly healthOf: (view: HeartbeatView, now: number) => Health;
  readonly newer: (embedded: HeartbeatView, loaded: unknown) => HeartbeatView;
  readonly parts: (view: HeartbeatView, now: number, details: Readonly<Record<string, string>>) => HeartbeatPageParts;
}

/**
 * The Heartbeats page's renderer, judging health by `healthOf` (mods/heartbeat/contract.ts's). The dashboard build draws the
 * page with it, and the page ships its source and `healthOf`'s to redraw itself from the live view, so neither may reach
 * anything outside its own body.
 */
export const heartbeatPage = (
  config: HeartbeatPageConfig,
  healthOf: (view: HealthInput | null, now: number) => Health
): HeartbeatPageRenderer => {
  const MINUTE = 60_000;
  const esc = (raw: string): string =>
    raw.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
  const dayOf = (ms: number): string => new Date(ms).toLocaleDateString('sv-SE', { timeZone: config.timeZone });
  const clock = (iso: string, now: number): string => {
    const at = Date.parse(iso);
    const time = new Date(at).toLocaleTimeString('en-GB', { timeZone: config.timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
    return dayOf(at) === dayOf(now)
      ? time
      : `${new Date(at).toLocaleDateString('en-US', { timeZone: config.timeZone, month: 'short', day: 'numeric' })} ${time}`;
  };
  const minutes = (from: string, to: number): number => Math.max(0, Math.floor((to - Date.parse(from)) / MINUTE));
  const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null && !Array.isArray(value);
  const isView = (value: unknown): value is HeartbeatView => {
    if (!isObject(value) || Reflect.get(value, 'v') !== 1 || typeof Reflect.get(value, 'tickedAt') !== 'string') {
      return false;
    }
    const jobs: unknown = Reflect.get(value, 'jobs');
    return (
      isObject(Reflect.get(value, 'today')) &&
      isObject(jobs) &&
      config.standings.every((standing) => Array.isArray(Reflect.get(jobs, standing))) &&
      ['running', 'waiting', 'next'].every((key) => Array.isArray(Reflect.get(value, key)))
    );
  };
  const tickedMs = (view: HeartbeatView): number => Date.parse(view.tickedAt) || 0;
  // openerAttrs' rule: the opener app unless it's an HTML page, else the file in a new tab.
  const reportLink = (path: string): string =>
    config.markdownUrl && !path.endsWith('.html')
      ? `<a href="${esc(config.markdownUrl.replace('{path}', encodeURIComponent(path)))}">report</a>`
      : `<a href="${esc(`file://${path.split('/').map(encodeURIComponent).join('/')}`)}" target="_blank">report</a>`;

  // Ties keep the embedded view: the build made it after the tick it names.
  const newer = (embedded: HeartbeatView, loaded: unknown): HeartbeatView =>
    isView(loaded) && tickedMs(loaded) > tickedMs(embedded) ? loaded : embedded;

  const section = (title: string, right: string, body: string): string =>
    `<div class="section"><h2>${esc(title)}<i></i>${right ? `<span class="right">${esc(right)}</span>` : ''}</h2>${body}</div>`;
  const hint = (text: string): string => `<div class="hint">${esc(text)}</div>`;
  const row = (left: string, body: string, chip = ''): string =>
    `<div class="row" data-row><span class="dim nowrap" style="flex:none;min-width:86px">${left}</span>${chip}<span class="grow">${body}</span></div>`;
  const statusChip = (label: string, tone: string): string => `<span class="chip status${tone ? ` ${tone}` : ''}">${esc(label)}</span>`;
  const tile = (num: string, label: string, tone: string, caption = ''): string =>
    `<div class="stat${tone ? ` ${tone}` : ''}"><div class="top"><span class="num">${esc(num)}</span><span class="lab">${esc(label)}</span></div>${
      caption ? `<div class="cap">${esc(caption)}</div>` : ''
    }</div>`;

  const healthLook = (health: Health, view: HeartbeatView, now: number) => {
    const last = view.tickedAt ? clock(view.tickedAt, now) : '';
    if (health === 'live') {
      return { icon: '💓', label: 'live', tone: 'good', line: `Live · last tick ${last}` };
    }
    if (health === 'checks') {
      return { icon: '💓', label: 'checks only', tone: 'good', line: `Checks only, with no AI · last tick ${last}` };
    }
    if (health === 'no-runner') {
      return {
        icon: '⏸',
        label: 'no runner',
        tone: 'warn',
        line: `Ticking with no runner tab · last tick ${last}${view.waiting.length ? ` · ${view.waiting.length} waiting` : ''}`
      };
    }
    if (health === 'stopped') {
      return { icon: '💔', label: 'stopped', tone: 'bad', line: `Stopped at ${last}` };
    }
    return {
      icon: '○',
      label: 'off',
      tone: '',
      line: view.offAt ? `Off · turned off at ${clock(view.offAt, now)}` : 'Off · no heartbeat has ticked in this home'
    };
  };

  const strip = (view: HeartbeatView, now: number): string => {
    const health = healthLook(healthOf(view, now), view, now);
    const needsYou = view.jobs['needs-you'].length;
    return `<div class="statstrip">${[
      tile(health.icon, health.label, health.tone, view.tickedAt ? `last tick ${clock(view.tickedAt, now)}` : ''),
      tile(String(view.running.length), 'running', view.running.length ? 'good' : ''),
      tile(String(view.waiting.length), 'waiting', view.waiting.length ? 'warn' : ''),
      tile(String(needsYou), 'need you', needsYou ? 'bad' : ''),
      tile(`${view.today.runs}/${view.today.cap}`, 'runs today', '')
    ].join('')}</div>`;
  };

  const nowPanel = (view: HeartbeatView, now: number): string => {
    const health = healthOf(view, now);
    const look = healthLook(health, view, now);
    const runner = view.runner
      ? row(`beat ${esc(clock(view.runner.beatAt, now))}`, `Runner tab <span class="tid">${esc(view.runner.title)}</span>`)
      : row('runner', health === 'checks' ? 'None needed for checks' : 'No runner tab holds the heartbeat');
    const hints: Readonly<Record<Health, string>> = {
      live: '',
      checks: `Work that needs a model is off. To turn it on, switch the heartbeat to Claude or Codex in the Mac app, or ${esc(config.start)}.`,
      'no-runner': `Work that needs a model waits until a runner comes back: ${esc(config.start)}.`,
      stopped: `To start it, ${esc(config.start)}, or add the cron line.`,
      off: `To start it, ${esc(config.start)}, or add the cron line.`
    };
    const restart = hints[health] ? hint(hints[health]) : '';
    const running = view.running.map((run) =>
      row(
        `since ${esc(clock(run.startedAt, now))}`,
        `<span class="tid">${esc(run.job)}</span> <span class="dim">· ${esc(run.trigger)} · ${minutes(run.startedAt, now)}m of ${Math.round(
          (Date.parse(run.deadlineAt) - Date.parse(run.startedAt)) / MINUTE
        )}m</span>`,
        statusChip('running', 'clean')
      )
    );
    // A row with no time carries its chip where the time would be, so it lines up with the rows that have one.
    const waiting = view.waiting.map((job) => row(statusChip('waiting', 'findings'), `<span class="tid">${esc(job)}</span>`));
    const next = view.next.map((item) => row(esc(clock(item.at, now)), `<span class="tid">${esc(item.job)}</span>`));
    const today = [
      row('runs', `${view.today.runs} of ${view.today.cap} today`),
      row('notes', `${view.today.notes.sent} of ${view.today.notes.cap} today`),
      ...(view.today.refreshedAt ? [row('brain', `refreshed ${esc(clock(view.today.refreshedAt, now))}`)] : []),
      row('inbox', `${view.inbox.waiting} waiting · ${view.inbox.rejected} rejected`)
    ];
    return [
      section('Health', look.label, `${row(statusChip(look.label, look.tone === 'good' ? 'clean' : look.tone === 'warn' ? 'findings' : look.tone === 'bad' ? 'critical' : ''), esc(look.line))}${runner}${restart}`),
      section('Running', running.length ? String(running.length) : '', running.length ? running.join('') : hint('Nothing running.')),
      ...(waiting.length ? [section('Waiting', String(waiting.length), waiting.join(''))] : []),
      section('Next', '', next.length ? next.join('') : hint('Nothing scheduled.')),
      section('Today', '', today.join(''))
    ].join('');
  };

  const card = (job: ViewCard, now: number, details: Readonly<Record<string, string>>): string => {
    const tone = config.laneTone[job.group];
    const detail = config.laneDetail[job.group];
    const since = job.waitingSince ?? job.runningSince;
    return `<details class="task resp" data-row data-cat="${esc(job.group)}" data-job="${esc(job.name)}"><summary><span class="lanedot tone-${tone}" aria-hidden="true">${esc(
      job.dot
    )}</span><span class="tid nowrap">${esc(job.name)}</span>${detail ? `<span class="lanechip tone-${tone}">${esc(detail)}</span>` : ''}<span class="ttl">${esc(
      `${job.line}${since ? ` since ${clock(since, now)}` : ''}`
    )}</span>${job.nextDueAt ? `<span class="meta">next ${esc(clock(job.nextDueAt, now))}</span>` : ''}<span class="caret" aria-hidden="true">▸</span></summary><div class="taskbody">${
      (Object.hasOwn(details, job.name) ? details[job.name] : undefined) ?? `<div class="resp-title">${esc(job.title)}</div>`
    }</div></details>`;
  };

  const jobsPanel = (view: HeartbeatView, now: number, details: Readonly<Record<string, string>>): string => {
    const groups = config.standings.map((standing) => {
      const cards = config.laneOrder.flatMap((lane) =>
        config.standingOf[lane] === standing ? view.jobs[standing].filter((job) => job.group === lane) : []
      );
      return cards.length
        ? `<h3 class="group">${esc(config.standingLabel[standing])} · ${cards.length}</h3>${cards.map((job) => card(job, now, details)).join('')}`
        : '';
    });
    const body = groups.join('');
    return section(
      'Responsibilities',
      '',
      body || hint(`No responsibilities yet. Add one in extensions/responsibilities/, or ask ${config.agent || 'the agent'} to take one on.`)
    );
  };

  const runsPanel = (view: HeartbeatView, now: number): string =>
    section(
      'Latest runs',
      view.recent.length ? `last ${view.recent.length}` : '',
      view.recent.length
        ? view.recent
            .map(
              (run) =>
                `<div class="row resp-run" data-row><span class="dim nowrap" style="flex:none;min-width:86px">${esc(clock(run.at, now))}</span><span class="tid nowrap">${esc(
                  run.job
                )}</span>${statusChip(run.outcome, config.outcomeTone[run.outcome] ?? '')}<span class="grow">${esc(run.line)}</span>${
                  run.report ? reportLink(run.report) : ''
                }</div>`
            )
            .join('')
        : hint('No runs yet.')
    );

  return {
    healthOf,
    newer,
    parts: (view, now, details) => ({
      strip: strip(view, now),
      now: nowPanel(view, now),
      jobs: jobsPanel(view, now, details),
      runs: runsPanel(view, now)
    })
  };
};
