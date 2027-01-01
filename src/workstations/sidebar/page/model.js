'use strict';

const DAY_MS = 86_400_000;

// Each lane's standing and word, as the plugin's mods/shared/lanes.ts has them (STANDING_OF, LANE_DETAIL).
const LANE = {
  'needs-you': { standing: 'needs', word: 'Needs you' },
  error: { standing: 'needs', word: 'Failed' },
  invalid: { standing: 'needs', word: 'File won’t load' },
  waiting: { standing: 'on', word: 'Waiting' },
  running: { standing: 'on', word: 'Running' },
  active: { standing: 'on', word: 'On' },
  pilot: { standing: 'on', word: 'Pilot' },
  proposed: { standing: 'off', word: 'Available' },
  paused: { standing: 'off', word: 'Paused' },
  retired: { standing: 'off', word: 'Retired' }
};
const laneOf = (job) => {
  const lane = LANE[job.group] || LANE.proposed;
  return job.needsAi && (job.group === 'active' || job.group === 'pilot') ? { ...lane, word: 'Needs AI' } : lane;
};
const LOOK_QUESTION = {
  'needs-you': ' what does it need from me?',
  error: ' why did its last run fail?',
  waiting: ' what is it waiting on, and is it me?'
};
const HEALTH = {
  live: { word: 'Live', c: 'mint' },
  checks: { word: 'Checks only', c: 'mint' },
  'no-runner': { word: 'No runner', c: 'orange' },
  stopped: { word: 'Stopped', c: 'red' },
  off: { word: 'Off', c: 'grey' }
};
// The heartbeat's health as mods/heartbeat/contract.ts healthOf reads it, with its TICK_STALE_MS.
const TICK_STALE_MS = 7 * 60_000;
const healthOf = (view, now) => {
  if (!view?.tickedAt || view.offAt) return 'off';
  if (!(now - Date.parse(view.tickedAt) <= TICK_STALE_MS)) return 'stopped';
  if (view.runner?.live === true) return 'live';
  return view.checks === true ? 'checks' : 'no-runner';
};
const SOON_DAYS = 7;
const HORIZONS = [
  { horizon: 'day', title: 'Today' },
  { horizon: 'week', title: 'This week' },
  { horizon: 'month', title: 'This month' },
  { horizon: 'year', title: 'This year' }
];

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_DATE = new Intl.DateTimeFormat('en-CA');
const isoOf = (ms) => ISO_DATE.format(ms);
const todayIso = () => isoOf(Date.now());
const parseIso = (iso) => iso.split('-').map((part) => parseInt(part, 10));
const pad = (n) => String(n).padStart(2, '0');

const daysUntil = (iso) => {
  if (!iso) return null;
  const [y, m, d] = parseIso(iso);
  const [ty, tm, td] = parseIso(todayIso());
  const days = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / DAY_MS);
  return Number.isNaN(days) ? null : days;
};
const shortDate = (iso) => {
  const [, m, d] = parseIso(iso);
  return `${d} ${MONTHS[m - 1]}`;
};
const dayWord = (iso) => {
  const days = daysUntil(iso);
  if (days === 0) return 'Today';
  if (days === -1) return 'Yesterday';
  if (days === 1) return 'Tomorrow';
  const [y, m, d] = parseIso(iso);
  return `${DAYS[new Date(y, m - 1, d).getDay()]} ${shortDate(iso)}${y === new Date().getFullYear() ? '' : ' ' + y}`;
};
const clock = (ms) => {
  const d = new Date(ms);
  return `${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
};
const when = (iso) => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return isoOf(ms) === todayIso() ? clock(ms) : dayWord(isoOf(ms));
};
const ago = (iso) => {
  const diff = Date.now() - Date.parse(iso);
  if (Number.isNaN(diff)) return '';
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < DAY_MS) return `${Math.round(diff / 3_600_000)}h ago`;
  return when(iso);
};
const until = (iso) => {
  const diff = Date.parse(iso) - Date.now();
  if (Number.isNaN(diff)) return '';
  if (diff <= 0) return 'overdue';
  if (diff < 3_600_000) return `in ${Math.max(1, Math.round(diff / 60_000))}m`;
  return when(iso);
};
// A due date in the dashboard's words and tone (src/work/due.ts).
const dueWord = (due) => {
  const days = daysUntil(due);
  if (days === null) return null;
  const text = days < 0 ? `overdue ${-days}d` : days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${days}d`;
  return { days, text, c: days < 0 ? 'red' : days <= SOON_DAYS ? 'orange' : 'grey' };
};

const isShown = (laterUntil) => !laterUntil || Date.parse(laterUntil) <= Date.now();
const titleCase = (slug) => slug.replace(/-/g, ' ').replace(/^(pr\b|\w)/, (start) => start.toUpperCase());
// Each segment escaped on its own, so a `#` or `?` in a name stays part of the path.
const fileHref = (path) => 'file://' + String(path).split('/').map(encodeURIComponent).join('/');
const targetHref = (target) => (target.kind === 'page' ? target.url : fileHref(target.path));
const shellQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
const pctDone = ({ active, open, blocked, done }) => {
  const total = active + open + blocked + done;
  return total ? Math.round((done / total) * 100) : 0;
};
const matcher = (query) => {
  const needle = query.toLowerCase();
  return (...texts) => !needle || texts.join(' ').toLowerCase().includes(needle);
};

// The CLI lines and session prompts a button copies outside the app.
// Every value from the data is quoted: the operator pastes these into a shell.
const commandsFor = (entry) => {
  const session = (words) => `( cd ${shellQuote(entry.home)} && ${entry.launcher} ${shellQuote(entry.skill + words)} )`;
  const about = (job, ask) => session(`responsibilities About the ${job.name} responsibility:${ask}`);
  return {
    answer: (id, reply) => `${entry.cli} messages answer ${shellQuote(id)} ${typeof reply === 'number' ? reply : shellQuote('--text=' + reply)}`,
    decide: (choice, ...ids) => `${entry.cli} messages decide ${choice} ${ids.map(shellQuote).join(' ')}`,
    job: (verb, name) => `${entry.cli} responsibility ${verb} ${shellQuote(name)} --exact`,
    look: (job) => about(job, LOOK_QUESTION[job.group]),
    turnOn: (job) => about(job, ' turn it on.'),
    discuss: (ref) => session(`discuss ${ref}`)
  };
};
const run = (verb, id, label, line, main = false) => ({ verb, id, label, line, main });
const link = (label, href, main = false) => ({ verb: 'open', id: href, label, href, main });

// An item's choices fall on every message it shows, `also` included; its ids travel as one, spaced.
const messageActions = (data, item, also = []) => {
  const all = [item, ...also];
  const ids = all.map(({ id }) => id);
  const decide = (choice, label, main) => run(choice, ids.join(' '), label, data.commands.decide(choice, ...ids), main);
  return [
    // A question is answered by its own options; what rides with it starts from its own card, once it is settled.
    item.options ? null : decide('start', item.closesTask ? 'Close task' : also.length ? 'Start all' : 'Start', true),
    ...all.filter(({ draft }) => draft).map(({ draft }) => link('Open draft', fileHref(data.entry.home.replace(/\/$/, '') + '/' + draft))),
    isShown(item.laterUntil) ? decide('later', 'Later') : null,
    decide('dismiss', also.length ? 'Dismiss all' : 'Dismiss')
  ].filter(Boolean);
};
// What a card asks: each answer it offers with what the plugin does for it, the one its maker would choose marked, and
// room for the operator's own words.
const questionOf = (data, { id, options, pick }) => options && {
  id,
  options: options.map(({ label, does }, index) => ({
    does, ...run('answer', `${id} ${index + 1}`, label, data.commands.answer(id, index + 1), index + 1 === pick)
  })),
  own: (words) => run('answer', `${id} text:${encodeURIComponent(words)}`, 'Your answer', data.commands.answer(id, words))
};
// Every card of one job in a stack, taken up together in one session: two items or more, each holding only that job's.
const queuesOf = (data, items) => [...new Set(items.map(({ job }) => job))].flatMap((job) => {
  const cards = items.filter((item) => item.job === job && item.canStart);
  const ids = cards.flatMap(({ ids }) => ids);
  return job && cards.length > 1
    ? [run('start', ids.join(' '), `Start all ${ids.length} · ${data.titleOf(job)}`, data.commands.decide('start', ...ids), true)]
    : [];
});
const jobActions = (data, job) => {
  const { commands } = data;
  // Until its file loads there is no job to run or pause.
  if (job.group === 'invalid') return job.file ? [link('Open file', fileHref(job.file), true)] : [];
  const look = Boolean(LOOK_QUESTION[job.group]);
  const canRun = !(job.isHeartbeatJob || job.needsAi || job.isPaused || job.group === 'running' || job.group === 'proposed');
  const pause = job.isPaused ? 'resume' : 'pause';
  return [
    look ? run('look', job.name, 'Take a look', commands.look(job), true) : null,
    job.group === 'proposed' ? run('turn-on', job.name, 'Turn on', commands.turnOn(job), true) : null,
    canRun ? run('run', job.name, 'Run now', commands.job('run', job.name), !look) : null,
    job.group === 'proposed'
      ? null
      : job.group === 'error'
        ? run('clear', job.name, 'Clear', commands.job('clear', job.name))
        : run(pause, job.name, job.isPaused ? 'Resume' : 'Pause', commands.job(pause, job.name), job.isPaused),
    job.file ? link('Open file', fileHref(job.file)) : null
  ].filter(Boolean);
};
// A Discuss button's id is the ref it discusses, as the click grammar reads it.
const taskActions = (data, task) => [
  link('Open task', fileHref(task.path), true),
  run('discuss', `task:${task.id}`, 'Discuss', data.commands.discuss(`task:${task.id}`))
];
// A thread is talked through by its first task that is still open; one with none has nothing to open.
const threadActions = (data, { tasks }) =>
  data.entry.tasks.filter(({ id }) => tasks.includes(id)).slice(0, 1).flatMap((task) => taskActions(data, task));
const goalActions = (data, horizon, goal) => {
  const ref = `goal:${horizon}:${goal.number}`;
  return [run('discuss', ref, 'Discuss', data.commands.discuss(ref), true)];
};
const projectActions = (project) => [
  project.roadmap ? link('Roadmap', project.roadmap, true) : null,
  project.dashboard ? link('Dashboard', project.dashboard) : null,
  project.folder ? link('Folder', project.folder) : null
].filter(Boolean);

const makerOf = (message) => {
  if (message.kind === 'note') return { key: 'note', icon: 'note' };
  const job = message.item.responsibility;
  if (message.item.options) return { key: job || 'question', icon: 'ask' };
  if (!job) return { key: 'proposal', icon: 'sparkles' };
  if (job === 'tasks') return { key: 'tasks', icon: 'checklist' };
  return { key: job, icon: 'cycle' };
};

const dataOf = (entry) => {
  const jobs = entry.responsibilities || [];
  const messages = [
    ...(entry.proposals || []).map((item) => ({ kind: 'proposal', item })),
    ...(entry.notes || []).map((item) => ({ kind: 'note', item }))
  ]
    .map((message) => ({ ...message, maker: makerOf(message) }))
    .sort((a, b) => Date.parse(b.item.at) - Date.parse(a.item.at));
  const tasksByProject = new Map();
  entry.tasks.forEach((task) => tasksByProject.set(task.project, [...(tasksByProject.get(task.project) || []), task]));
  return {
    entry,
    commands: commandsFor(entry),
    messages,
    tasksByProject,
    titleOf: (name) => jobs.find((job) => job.name === name)?.title || titleCase(name),
    categoryOf: (name) => jobs.find((job) => job.name === name)?.category || ''
  };
};

// The heartbeat as its own view file says now, when the page has it; else as the feed last said.
const homeOf = (data, view) => {
  const hb = data.entry.heartbeatState;
  const health = view ? healthOf(view, Date.now()) : hb.health;
  return {
    health,
    look: HEALTH[health] || HEALTH.off,
    // The page reads the view each tick writes, so the last tick is what it knows; the runner's minute beats stay in
    // its lock, which the page can't load.
    checkedAt: view?.tickedAt || hb.beatAt || ''
  };
};

// One item per task or pull request: a card that asks leads, else its newest proposal, else its newest note, and the
// rest ride on it
// (src/messages/subject.ts folds the dashboard's the same way).
const bySubject = (messages) => messages.flatMap((message) => {
  const { about } = message.item;
  const same = about ? messages.filter(({ item }) => item.about === about) : [message];
  const lead = same.find(({ item }) => item.options) || same.find(({ kind }) => kind === 'proposal') || same[0];
  return message === lead ? [{ ...message, also: same.filter((other) => other !== lead) }] : [];
});

const inboxOf = (data) => ({
  shown: bySubject(data.messages.filter((m) => isShown(m.item.laterUntil))),
  later: data.messages.filter((m) => !isShown(m.item.laterUntil))
});

const jobsOf = (data) => {
  const list = data.entry.responsibilities || [];
  const byNext = (a, b) => (Date.parse(a.nextDueAt || '') || Infinity) - (Date.parse(b.nextDueAt || '') || Infinity);
  const standing = (name) => list.filter((job) => laneOf(job).standing === name);
  return { needs: standing('needs'), on: standing('on').sort(byNext), off: standing('off') };
};

const dueCountsOf = (entry) => {
  const days = entry.tasks.map((task) => daysUntil(task.due)).filter((n) => n !== null);
  return { overdue: days.filter((n) => n < 0).length, week: days.filter((n) => n >= 0 && n <= SOON_DAYS).length };
};

const goalsOf = (data) => {
  const { theme, blocks } = data.entry.goals;
  const weekday = (new Date().getDay() + 6) % 7;
  return {
    theme,
    horizons: HORIZONS.map((horizon) => {
      const block = blocks.find((b) => b.horizon === horizon.horizon);
      const days = block?.date ? daysUntil(block.date) : null;
      const pastDay = horizon.horizon === 'day' && days !== 0;
      const goals = pastDay ? [] : block?.goals || [];
      const staleWeek = horizon.horizon === 'week' && days !== null && days < -weekday;
      return { ...horizon, goals, note: staleWeek && goals.length ? `Set for the week of ${shortDate(block.date)}` : block?.caption || '' };
    })
  };
};
