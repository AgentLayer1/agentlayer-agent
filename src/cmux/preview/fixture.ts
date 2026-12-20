import { join } from 'node:path';
import type { HeartbeatView } from '@/heartbeat/view';
import type { RunnerLock } from '../../../mods/heartbeat/contract';
import type { Proposal, ProposalLedger } from '@/proposals/ledger';
import { EMPTY_STATE, type ResponsibilityState } from '@/responsibilities/rules';
import { validate, type Fields } from '@/responsibilities/schema';
import { cardOf, type ResponsibilityCard } from '@/responsibilities/view';
import type { HomeState } from '../../sidebar/entry';
import type { RecentFile } from '../recent';
import { parseGoals } from '@/work/goals';
import { type Work, type WorkReport, type WorkTask } from '@/work/model';

export const NOVA_HOME = join('/Users', 'ada', 'Documents', 'Agents', 'Nova');
export const SCOUT_HOME = join('/Users', 'ada', 'Documents', 'Agents', 'Scout');

export const task = (
  project: string,
  id: string,
  title: string,
  status: string,
  priority: string,
  due = '',
  comments = 0
): WorkTask => ({
  id,
  title,
  project,
  status,
  priority,
  due,
  horizon: '',
  updated: '2026-11-08',
  closed: status === 'done' ? '2026-11-01' : '',
  assignee: [],
  dependsOn: [],
  blockedBy: '',
  issue: '',
  comments,
  archived: false,
  path: join('projects', project, 'tasks', `${id}.md`)
});

export const report = (
  date: string,
  time: string,
  title: string,
  category: string,
  skill: string,
  status: string
): WorkReport => ({
  date,
  time,
  title,
  path: join('reports', category, `${date}-${time.replace(':', '')}-${title.split(' ')[0]?.toLowerCase()}.md`),
  skill,
  status,
  category
});

export const closed = (project: string, count: number): WorkTask[] =>
  Array.from({ length: count }, (_unused, index) =>
    task(project, `${project}-done-${index}`, 'Done work', 'done', 'P3')
  );

export const project = (slug: string, hue: number, pages: Partial<Work['projects'][number]> = {}) => ({
  slug,
  hue,
  description: '',
  roadmap: '',
  dashboard: '',
  attention: '',
  pins: [],
  issuesRepo: '',
  ...pages
});

// The goal blocks as the goals skill writes them into TASKS.md. The week was set for the week before the clock's.
export const NOVA_GOALS = `<!-- GOALS:START -->
## Daily Goals — 2026-11-09

1. Ship the invoice export to staging (ac-101)

## Weekly Goals — Week of Monday, 2026-11-02

1. acme-app: the invoice export in customers' hands (ac-101) — exported files open in the accounting tool for two customers
2. garden-shop: the spring range photographed (gs-202) — every product has three photos

_Set Monday for a full week._

## Monthly Goals

_November 2026 · set 2026-11-01 · acme first_

1. **Acme's invoices go out on their own** _(success: by 11-30 every invoice is exported without a manual step)_ · added 11-05: the release notes ride along
2. **The garden shop's spring range is live** _(success: by 11-30 the range is listed with photos)_

_Not doing in November: the blog redesign._

## Yearly Goals

_2026 theme: Make the shop run itself · planned 2026-01-05_

- **Q3** ✅ — 🧾 Checkout rebuilt: the old flow is gone
- **Q4** — 🧾 Invoices without hands _(check: by 12-31 no invoice needs a manual step)_
- **Q1 2027** — 🌱 Spring launch _(check: by 03-31 the range sells online)_

_Foundations: the books closed every month._
<!-- GOALS:END -->`;

/**
 * An invented home with a roadmap and three projects: one at work (with its own roadmap and pins), one blocked, one
 * quiet. The fixture's clock reads 9 Nov 2026, so the due dates cover overdue, tomorrow and later.
 */
export const NOVA: Work = {
  agent: { name: 'Nova', emoji: '🦉', colors: { primary: '#2F7FC1', accent: '#E0664A' } },
  roadmap: 'roadmap.html',
  projects: [
    project('acme-app', 210, {
      roadmap: join('projects', 'acme-app', 'roadmap.html'),
      dashboard: join('projects', 'acme-app', 'dashboard.html'),
      pins: [
        { title: 'Launch checklist', icon: '✅', path: join('projects', 'acme-app', 'launch-checklist.md') },
        { title: 'Pricing page', icon: '📊', path: join('reports', 'plans', 'pricing.html') }
      ]
    }),
    project('blog', 40),
    project('garden-shop', 120)
  ],
  tasks: [
    task('acme-app', 'ac-103', 'Write the release notes', 'open', 'P2', '2026-12-01'),
    task('garden-shop', 'gs-201', 'Wait on the supplier price list', 'blocked', 'P2'),
    task('acme-app', 'ac-101', 'Ship the invoice export', 'active', 'P1', '2026-11-07', 3),
    task('garden-shop', 'gs-202', 'Photograph the spring range', 'open', 'P3'),
    task('acme-app', 'ac-102', 'Fix the checkout total', 'open', 'P0', '2026-11-10'),
    ...closed('acme-app', 5),
    ...closed('garden-shop', 4),
    ...closed('blog', 2)
  ],
  reports: [
    report('2026-11-09', '08:30', 'Morning brief — Mon 9 Nov', 'briefings', 'briefing', 'findings'),
    report('2026-11-09', '07:10', 'Checkpoints — 4 sessions', 'radar', 'attention', ''),
    report('2026-11-08', '21:00', 'Evening wrap — Sun 8 Nov', 'briefings', 'briefing', 'clean'),
    report('2026-11-02', '14:20', 'Pricing page plan', 'plans', '', 'draft'),
    { date: '2026-11-01', time: '09:00', title: 'A line with no link', path: '', skill: '', status: '', category: '' }
  ],
  pins: [{ title: 'Support playbook', icon: '🛟', path: join('reports', 'plans', 'support-playbook.md') }],
  goals: parseGoals(NOVA_GOALS),
  tasksSummary: {
    text: 'Checkout fixes lead this week: a total bug due tomorrow and an overdue invoice export. Launch waits on both.',
    writtenAt: '2026-11-09T08:00:00.000Z'
  },
  malformed: []
};

/**
 * An invented home with no projects or roadmap.
 */
export const SCOUT: Work = {
  agent: { name: 'Scout', emoji: '🐢', colors: { primary: '#C7354B', accent: '#C99A2E' } },
  roadmap: '',
  projects: [],
  tasks: [],
  reports: [],
  goals: [],
  tasksSummary: null,
  pins: [],
  malformed: []
};

export const NOW = 1_794_218_400;

export const proposal = (id: string, title: string, fields: Partial<Proposal> = {}): Proposal => ({
  id,
  source: `test:${id}`,
  title,
  trigger: '',
  quote: '',
  detail: '',
  reach: '',
  estimate: '5m',
  due: '',
  prompt: `Work on: ${title}. Touch nothing outside the home.`,
  folder: '',
  workspace: '',
  responsibility: '',
  createdAt: '2026-11-09T08:00:00Z',
  state: 'waiting',
  laterUntil: '',
  decidedAt: '',
  ...fields
});

// An hour after the fixture's clock, so a Later card shows once the clock moves past it.
export const LATER_UNTIL = new Date((NOW + 60 * 60) * 1000).toISOString();

/**
 * Nova's proposals: two waiting, one put off until after the clock, one already started; its heartbeat is the Morning
 * brief tab in its own workspace.
 */
const NOVA_LEDGER: ProposalLedger = {
  proposals: [
    proposal('p-a1', 'Reply to the supplier', {
      trigger: 'The supplier wrote two hours ago',
      quote: 'Can you confirm the spring order by Friday?',
      detail: 'Drafts the reply with the quantities from the price list.',
      reach: 'Drafts the email and sends nothing.',
      due: 'due Fri'
    }),
    proposal('p-a2', 'Reproduce the rounding bug', {
      trigger: 'A new issue came in this morning',
      detail: 'Runs the checkout with the totals from the issue.',
      reach: 'Reads the repo and posts nothing.',
      estimate: '15m'
    }),
    proposal('p-a3', 'Tidy the release notes', {
      trigger: 'The release is next week',
      detail: 'Groups the changes by area.',
      reach: 'Edits one draft.',
      state: 'waiting',
      laterUntil: LATER_UNTIL,
      decidedAt: '2026-11-08T20:00:00Z'
    }),
    proposal('p-a4', 'Run the sync', { state: 'started', decidedAt: '2026-11-09T09:00:00Z' })
  ]
};

const NOVA_HEARTBEAT: RunnerLock = {
  token: 'nova-heartbeat',
  session: 'w-nova-s2',
  title: 'nova-heartbeat',
  since: '2026-11-09T08:00:00Z',
  beatAt: '2026-11-09T09:59:00Z',
  every: 55,
  place: { cmux: { surfaceId: 'w-nova-s2-surface', workspaceId: 'w-nova' } }
};

/** The view of a tick a moment before the fixture is read, with `runner` live, so a heartbeat draws live at any clock. */
export const liveViewOf = (runner: RunnerLock): HeartbeatView => ({
  v: 1,
  tickedAt: new Date().toISOString(),
  revision: 0,
  runner: { title: runner.title, session: runner.session, beatAt: runner.beatAt, live: true },
  running: [],
  waiting: [],
  next: [],
  today: { runs: 0, cap: 40, notes: { sent: 0, cap: 3 }, refreshedAt: '' },
  jobs: { 'needs-you': [], on: [], off: [] },
  recent: [],
  inbox: { waiting: 0, rejected: 0 }
});

// A project's files carry its slug, the folder after projects/.
export const changed = (date: string, time: string, title: string, kind: string, ...path: string[]): RecentFile => ({
  path: join(...path),
  kind,
  project: path[0] === 'projects' ? (path[1] ?? '') : '',
  date,
  time,
  title
});

/**
 * What Nova changed lately, newest first: a task and a report the work model titles, a project roadmap, the profile,
 * and the memory index a week back.
 */
const NOVA_RECENT: RecentFile[] = [
  changed('2026-11-09', '09:40', 'ac-101', 'task', 'projects', 'acme-app', 'tasks', 'ac-101.md'),
  changed('2026-11-09', '08:30', 'morning', 'briefings', 'reports', 'briefings', '2026-11-09-0830-morning.md'),
  changed('2026-11-08', '17:05', 'Acme roadmap', 'roadmap', 'projects', 'acme-app', 'roadmap.html'),
  changed('2026-11-08', '11:20', 'Profile', 'knowledge', 'knowledge', 'user', 'profile.md'),
  changed('2026-11-03', '21:00', 'Memory', 'memory', 'knowledge', 'memory', 'index.md')
];

// A responsibility as the CLI loads it, on the fixture's day.
const duty = (name: string, fields: Fields, state: Partial<ResponsibilityState>, nextDueAt?: string): ResponsibilityCard => {
  const loaded = validate(name, { owns: `${name} is kept`, 'done-when': 'kept', schedule: 'every 3h', review: '2027-01-10', ...fields }, 'Do it.', [
    { kind: 'home', path: join(NOVA_HOME, 'extensions', 'responsibilities', `${name}.md`) }
  ]);
  return cardOf(loaded, { ...EMPTY_STATE, ...state }, '2026-11-10', nextDueAt);
};

export const NOVA_RESPONSIBILITIES: ResponsibilityCard[] = [
  duty(
    'support-queue',
    { title: 'Keep the support queue moving', status: 'pilot', 'schedule-text': 'Every three hours' },
    { state: 'waiting', waitingOn: 'a reply from acme on ticket 214', waitingSince: '2026-11-10T01:20:00Z', lastRunAt: '2026-11-10T01:20:00Z' },
    '2026-11-10T04:20:00Z'
  ),
  duty(
    'tasks',
    { title: 'Keep the tasks moving', category: 'planning', status: 'active', handler: 'tasks', schedule: 'heartbeat', 'schedule-text': "Every 55 minutes (the heartbeat's interval) while you're around" },
    { lastRunAt: '2026-11-10T00:05:00Z', lastLine: 'Proposed 2: Ship the exporter fix; Close the load test', history: [{ at: '2026-11-10T00:05:00Z', outcome: 'changed', line: 'Proposed 2' }] }
  ),
  duty('changelog', { title: 'Keep the changelog current', category: 'engineering', status: 'paused' }, {}),
  duty('release-notes', { title: 'Draft the release notes', category: 'engineering', status: 'proposed' }, {})
];

export const NOVA_STATE: Partial<HomeState> = {
  proposals: NOVA_LEDGER,
  heartbeat: NOVA_HEARTBEAT,
  view: liveViewOf(NOVA_HEARTBEAT),
  recent: NOVA_RECENT,
  responsibilities: NOVA_RESPONSIBILITIES
};

/**
 * Scout's one proposal, with no heartbeat to start it from.
 */
const SCOUT_LEDGER: ProposalLedger = {
  proposals: [
    proposal('p-b1', 'Audit the dark mode colours', {
      trigger: 'Two screens failed the contrast check',
      detail: 'Lists each failing colour pair.',
      reach: 'Writes one report.'
    })
  ]
};

export const SCOUT_STATE: Partial<HomeState> = { proposals: SCOUT_LEDGER };

const session = (
  workspace: string,
  id: string,
  title: string,
  status: 'idle' | 'working' | 'needs_input' | 'ended',
  directory: string,
  minutesAgo: number
) => ({
  tab: {
    id: `${workspace}-${id}-panel`,
    surfaceId: `${workspace}-${id}-surface`,
    title,
    focused: false,
    pinned: false,
    hasUnread: false,
    directory
  },
  agent: {
    id: `${workspace}-${id}`,
    kind: 'claude',
    name: 'Claude Code',
    status,
    lastActivityAt: NOW - minutesAgo * 60,
    sinceEpoch: NOW - minutesAgo * 60,
    title,
    panelId: `${workspace}-${id}-panel`,
    directory
  }
});

const workspace = (
  id: string,
  title: string,
  directory: string,
  selected: boolean,
  sessions: ReturnType<typeof session>[]
) => ({
  id,
  title,
  selected,
  pinned: false,
  index: 0,
  directory,
  ports: [],
  portCount: 0,
  unread: 0,
  status: 'working',
  tabs: sessions.map((item) => item.tab),
  tabCount: sessions.length,
  agents: sessions.map((item) => item.agent)
});

const CODE_REPO = join('/Users', 'ada', 'Developer', 'acme-app');
const DOWNLOADS = join('/Users', 'ada', 'Downloads');

/**
 * cmux's data for the fixture: Nova's own workspace (selected), a code repo where Scout is working,
 * and a session outside any home.
 */
export const CMUX_DATA = {
  workspaces: [
    workspace('w-nova', 'Nova', NOVA_HOME, true, [
      session('w-nova', 's1', 'Support sweep', 'needs_input', NOVA_HOME, 4),
      session('w-nova', 's2', 'Morning brief', 'idle', NOVA_HOME, 30)
    ]),
    workspace('w-code', 'acme-app', CODE_REPO, false, [
      session('w-code', 's3', 'Fix the checkout total', 'working', SCOUT_HOME, 2)
    ]),
    workspace('w-other', 'Downloads', DOWNLOADS, false, [
      session('w-other', 's4', 'Rename the photos', 'idle', DOWNLOADS, 10)
    ])
  ],
  clock: { hour: 10, minute: 0, second: 0, weekday: 1, epoch: NOW }
};

export const selecting = (id: string) => ({
  ...CMUX_DATA,
  workspaces: CMUX_DATA.workspaces.map((item) => ({ ...item, selected: item.id === id }))
});
