import { describe, expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { HEALTH, healthOf } from '../../mods/heartbeat/contract';
import { buildView, viewRunner, type HeartbeatView } from '@/heartbeat/view';
import { EMPTY_BOOK } from '@/responsibilities/ledger';
import { EMPTY_STATE } from '@/responsibilities/rules';
import { validate, type Fields } from '@/responsibilities/schema';
import { cardOf } from '@/responsibilities/view';
import { escapeHtml } from '@/shared/html';
import { THEME_BLOCK } from '@/shared/theme';
import type { StatusSnapshot, TaskRef } from './collect';
import type { HeartbeatPageRenderer } from './heartbeat-page';
import type { Note } from '@/notes/ledger';
import type { Proposal } from '@/proposals/ledger';
import { buildAttentionView } from './attention';
import { readAttentionData } from './attention-data';
import { inboxCards } from './inbox';
// html-render is pure by design (see its header), so this suite needs no filesystem or HOME.
import { PAGES, renderDashboardHtml } from './html-render';

const emptyAttention = buildAttentionView({
  project: '',
  home: '/tmp/home',
  tasks: [],
  goals: { daily: [], weekly: [], monthly: [] },
  roadmaps: [],
  pins: [],
  snapshot: null,
  self: new Set(['user']),
  operator: 'Alex',
  today: '2026-06-15',
  generatedAt: '09:00',
  markdownUrl: 'obsidian://open?path={path}',
  projectHues: {},
  timeZone: 'UTC'
});

const heartbeatView = (overrides: Partial<HeartbeatView> = {}): HeartbeatView => ({
  ...buildView({
    tickedAt: '',
    book: EMPTY_BOOK,
    cards: [],
    runner: null,
    needsRunner: () => false,
    day: '2026-06-11',
    refreshedAt: '',
    notesSent: 0,
    inbox: { waiting: 0, rejected: 0 },
    reportsRoot: '/home/ada/reports'
  }),
  ...overrides
});

const taskRef = (overrides: Partial<TaskRef> = {}): TaskRef => ({
  id: 'lo-001',
  title: 'A perfectly normal task',
  priority: 'P1',
  project: 'life-os',
  status: 'active',
  due: '2026-06-30',
  updated: '2026-06-10',
  dependsOn: [],
  blockedBy: '',
  issue: '',
  comments: 0,
  path: 'projects/life-os/tasks/lo-001-a-perfectly-normal-task.md',
  ...overrides
});

const makeSnapshot = (overrides: Partial<StatusSnapshot> = {}): StatusSnapshot => ({
  runtime: {
    version: '0.1.4',
    pluginName: 'agentlayer',
    home: '/tmp/home',
    pluginRoot: '/tmp/plugin',
    timezone: 'Asia/Kuala_Lumpur',
    date: 'Thu 11 Jun',
    isoDate: '2026-06-11',
    time: '10:00',
    generatedAt: '2026-06-11T10:00:00+08:00',
    lastSync: '2026-06-11T09:30:00+08:00',
    baselineVersion: '0.1.4',
    upgradeState: 'current',
    releasesBehind: 0,
    history: { state: 'off', gitDir: null, lastCommit: null }
  },
  markdownUrl: 'obsidian://open?path={path}',
  projectHues: {},
  surfaces: [],
  pinned: [],
  persona: {
    name: 'Kevin',
    kind: 'AI assistant (Claude Code plugin)',
    vibe: 'Sharp but approachable, slightly funny.',
    emoji: '🍌',
    colors: { primary: '#B456A8', accent: '#3BAA70' },
    avatar: 'assets/oppi-avatar.png',
    bio: 'A personal AI assistant that runs as a Claude Code plugin.',
    identitySections: [{ title: 'Core Role', lines: ['General-purpose personal assistant'] }],
    soulSections: [{ title: 'Vibe', lines: ['Concise by default. Walls of text are a crime.'] }]
  },
  responsibilities: [],
  heartbeat: { view: heartbeatView(), script: '.state/cache/heartbeat.js', cmux: false },
  live: [],
  operator: {
    name: 'Alex',
    timezone: 'Asia/Kuala_Lumpur',
    currentTimezone: '',
    avatar: 'knowledge/user/assets/avatar.jpg',
    headline: 'Software engineer and founder with 20+ years of experience.',
    profileSections: [{ title: 'Identity', lines: ['Full name: Alex Chen', 'Location: New York, USA'] }],
    facets: [{ name: 'profile', description: 'bio, identity, family', bytes: 1024, href: 'knowledge/user/profile.md' }]
  },
  skills: {
    count: 2,
    details: [
      {
        name: 'sync',
        description: 'End-to-end refresh of every derived view.',
        custom: false,
        auto: false,
        playbooks: []
      },
      {
        name: 'status',
        description: 'Command-center overview of the whole agent.',
        custom: false,
        auto: true,
        playbooks: ['morning', 'evening']
      }
    ]
  },
  mcp: {
    toolCount: 3,
    toolDetails: [
      { name: 'mcp__agentlayer__dashboard', description: 'Rebuild TASKS.md + the Agent OS dashboard.' },
      { name: 'mcp__agentlayer__task_scan', description: 'Resolve cross-task state.' },
      {
        name: 'mcp__agentlayer__db_list',
        description: 'List the Postgres connections.',
        dbConnections: [
          { name: 'app', host: 'localhost', port: '5432', database: 'app_dev' },
          { name: 'analytics', host: 'db.example.com', port: '6543', database: 'analytics' }
        ]
      }
    ]
  },
  tasksSummary: {
    text: 'Shipping the partner portal while the paperwork waits on the bank.',
    writtenAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
  },
  goals: {
    theme: { label: '2026 theme', text: 'Partners first' },
    blocks: [
      {
        horizon: 'month',
        date: '',
        caption: 'June 2026',
        notes: ['Not doing in June: the redesign.'],
        goals: [
          {
            number: 1,
            label: '',
            mark: '',
            title: 'Ship the partner onboarding flow',
            check: 'two partners onboard without help',
            detail: '',
            project: ''
          }
        ]
      },
      {
        horizon: 'year',
        date: '',
        caption: '',
        notes: [],
        goals: [
          { number: 1, label: 'Q3', mark: '✅', title: 'Launch the beta', check: '', detail: '', project: '' },
          { number: 2, label: 'Q4', mark: '', title: 'First customer', check: '', detail: '', project: '' }
        ]
      }
    ]
  },
  memoryThreads: ['ab-005 vendor portal blocked on a signing rule', 'Acme Corp = primary client'],
  memoryDecisions: ['Spec v2.4→v2.5: vendor list trimmed'],
  memoryLearnings: ['One approval is not blanket commit license.'],
  memoryPending: ['ab-014 supplier contract awaiting legal review.'],
  memoryDailyFiles: [
    { name: '2026-06-10', href: 'knowledge/memory/2026-06-10.md', summary: 'ab-016 decided; spec reworked.' }
  ],
  sessions: [
    {
      id: 'abc12345',
      firstSeen: '2026-06-11',
      lastSeen: '2026-06-11',
      time: '09:12',
      turns: 13,
      cwd: '~/Documents/Agents/Kevin',
      briefing: 'Morning sync and vendor portal work',
      isCommand: false
    },
    {
      id: 'cmd00001',
      firstSeen: '2026-06-11',
      lastSeen: '2026-06-11',
      time: '09:45',
      turns: 4,
      cwd: '/tmp/elsewhere',
      briefing: '/agentlayer:sync morning',
      isCommand: true
    }
  ],
  news: [
    {
      date: '2026-06-11',
      title: 'Claude Fable 5 released',
      url: 'https://example.com/fable',
      source: 'Anthropic, Jun 9'
    },
    {
      date: '2026-06-11',
      title: 'NEEP Category-I EP salary RM20K/mo confirmed',
      url: '',
      source: 'MOHA, Jun 9'
    }
  ],
  lint: {
    date: '2026-06-11T09:02:20+08:00',
    errors: 0,
    warnings: 1,
    suggestions: 2,
    issues: [{ severity: 'WARNING', text: 'memory/2026-06-07.md is sparse' }],
    present: true
  },
  cli: [
    {
      section: 'Groups',
      entries: [{ cmd: 'status', desc: 'Rebuild the Agent OS dashboard at <HOME>/dashboard.html' }]
    }
  ],
  hooks: { count: 1, entries: [{ event: 'SessionStart', command: 'cli.ts session-start' }] },
  mods: {
    features: [
      {
        id: 'stamps',
        title: 'Stamp commands',
        summary: 'Stamps a note without a model turn.',
        where: 'slash commands',
        commands: [{ name: 'stamp', description: 'Stamp a note', argumentHint: '<note>' }],
        tools: ['stamp_stats']
      }
    ],
    floor: '9.9.9',
    lastSeen: { version: '0.1.4', date: '2026-06-10' }
  },
  knowledge: {
    concepts: 1,
    conceptDetails: [
      {
        name: 'flywheel-model',
        description: 'Projects cross-pollinate into deeper skills',
        href: 'knowledge/concepts/flywheel-model.md'
      }
    ],
    facets: [{ name: 'profile', bytes: 1024 }],
    memoryDaily: 3,
    memoryIndexBytes: 2048,
    activeThreads: 2,
    learnings: 4,
    inboxItems: 0,
    feedbackBytes: 512,
    totalBytes: 100_000,
    sessionsWeek: [
      { label: 'Fri', bytes: 0 },
      { label: 'Sat', bytes: 100 },
      { label: 'Sun', bytes: 0 },
      { label: 'Mon', bytes: 2000 },
      { label: 'Tue', bytes: 300 },
      { label: 'Wed', bytes: 0 },
      { label: 'Thu', bytes: 50 }
    ]
  },
  compile: {
    ingested: 10,
    sessionFiles: 10,
    pending: 0,
    lastCompiled: '2026-06-11T01:00:00Z',
    totalCostUsd: 1.23
  },
  tasks: {
    active: 1,
    blocked: 1,
    stale: 0,
    overdue: 0,
    projects: 1,
    byProject: [
      {
        project: 'life-os',
        open: 1,
        active: 1,
        blocked: 1,
        total: 3,
        done: 5,
        updatedAt: '2026-06-10',
        description: 'Agentic personal AI operating system.',
        roadmap: '',
        dashboard: '',
        attention: '',
        pins: []
      }
    ],
    overdueList: [],
    staleList: [],
    activeList: [taskRef()],
    queue: [
      taskRef(),
      taskRef({ id: 'lo-002', title: 'Due today task', due: '2026-06-11', status: 'open', priority: 'P2' }),
      taskRef({
        id: 'lo-003',
        title: 'Blocked task',
        due: '',
        status: 'blocked',
        blockedBy: 'Awaiting legal review'
      })
    ],
    touchedToday: [taskRef({ id: 'lo-002', title: 'Due today task', updated: '2026-06-11' })],
    pathById: {},
    malformed: []
  },
  context: {
    staticImports: [
      { label: 'SOUL.md', bytes: 100, present: true, group: 'identity' },
      { label: 'knowledge/index.md', bytes: 200, present: true, group: 'knowledge' }
    ],
    staticBytes: 300,
    alwaysLoadedBytes: 300,
    alwaysLoadedBudget: 1000,
    dynamic: {
      date: '2026-06-11',
      entries: [{ label: 'session tail', bytes: 500, status: 'loaded' }],
      bytes: 500
    },
    rules: [
      {
        name: 'typescript',
        level: 'project',
        paths: ['**/*.ts', '**/*.tsx'],
        bytes: 459,
        path: '.claude/rules/typescript.md'
      }
    ]
  },
  settings: {
    layers: [
      { label: 'project', path: '/tmp/home/.claude/settings.json', present: true, allow: 5, deny: 1, envCount: 1 }
    ],
    allow: 5,
    deny: 1,
    env: [{ key: 'ACME_API_KEY', value: '••••abcd', scope: 'workspace' }],
    secrets: [
      { name: 'PERPLEXITY_API_KEY', present: true, location: 'file' },
      { name: 'google/tokens', present: false, location: 'file' }
    ],
    enabledPlugins: ['agentlayer@agentlayer'],
    plugin: { ref: 'agentlayer@agentlayer', marketplace: 'agentlayer', sourceType: 'github', sourcePath: 'a/b' }
  },
  logs: {
    path: '/tmp/home/.state/logs/app.log',
    bytes: 1000,
    warnings: 0,
    errors: 0,
    totalWarnings: 3,
    totalErrors: 1,
    lastError: null,
    tail: '2026-06-11T01:00:00Z INFO [system] all quiet'
  },
  reports: [
    {
      date: '2026-06-11',
      time: '09:04',
      title: 'Morning brief',
      href: 'reports/briefings/2026-06-11-0904-morning.md',
      skill: 'briefing',
      status: 'findings',
      category: 'briefings',
      updated: { date: '2026-06-11', time: '09:04' }
    }
  ],
  reportsTotal: 12,
  radarLatest: null,
  attention: emptyAttention,
  inbox: { cli: `AGENT_HOME='/tmp/home' bun "/tmp/plugin/src/cli.ts"`, cards: [] },
  changelog: [],
  health: { overdue: 0, pendingCompiles: 0, logErrors: 0, missingImports: 0, malformedTasks: 0, ok: true },
  ...overrides
});

/** Every stat tile that counts something names a section that exists, so clicking it lands there. */
const expectTilesLand = (html: string): void => {
  const tiles = [...html.matchAll(/data-nav="([^"]+)"[^>]*><div class="top"><span class="num">([^<]+)</g)];
  expect(tiles.length).toBeGreaterThan(0);
  const missing = tiles
    .map(([, nav, num]) => ({ section: nav.split('/')[2], count: parseInt(num, 10) }))
    .filter(({ section, count }) => section && count > 0 && !html.includes(`id="${section}"`));
  expect(missing).toEqual([]);
};

describe('renderDashboardHtml', () => {
  test('a report row names its status in a coloured badge', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('<span class="chip status findings">findings</span>');
    expect(html).not.toContain('🟠');
  });

  test('renders every page, nav items for visible ones, and one document shell', () => {
    const html = renderDashboardHtml(makeSnapshot());
    for (const item of PAGES) {
      expect(html).toContain(`data-page="${item.id}"`);
      // Hidden pages get no sidebar item (profile routes via the operator card).
      const hasNavItem = html.includes(`class="nav-item" data-nav="${item.id}"`);
      expect(hasNavItem).toBe(!('hidden' in item && item.hidden));
    }
    expect(html.match(/<!doctype html>/g)?.length).toBe(1);
    // Healthy snapshots show the green badge; it routes to the Status page.
    expect(html).toContain('class="badge ok" data-nav="status"');
    expect(html).toContain('all nominal');
    expect(html).toContain('Good morning, Alex');
  });

  test('today page surfaces goals, due-today work, blockers, and the activity trail', () => {
    const html = renderDashboardHtml(
      makeSnapshot({
        radarLatest: {
          date: '2026-06-16',
          time: '08:59',
          title: 'Checkpoints',
          href: 'reports/radar/2026-06-16-0859-checkpoints.md',
          html: '<p>digest</p>',
          sessions: [
            {
              title: 'Add report writing to the checkpoint skill',
              timeAgo: '10m ago',
              summary: 'The anchor session for the radar feature.',
              resume: 'claude --resume 46417511-9cd9-4170-83a6-fa05f62e7e72',
              meta: '<div class="rmeta-row"><span class="rmeta-tag">🔗</span> <a href="obsidian://x">lo-001</a> A task</div>'
            }
          ]
        }
      })
    );
    expect(html).toContain('Ship the partner onboarding flow');
    expect(html).toContain('Due today task');
    expect(html).toContain('Awaiting legal review');
    expect(html).toContain('Ongoing');
    expect(html).toContain('Tasks touched');
    // The Ongoing feed's Sessions group now comes from the radar digest, with
    // the session's tasks/plans + resume grouped in a .radar-meta box.
    expect(html).toContain('Add report writing to the checkpoint skill');
    expect(html).toContain('claude --resume 46417511-9cd9-4170-83a6-fa05f62e7e72');
    expect(html).toContain('<div class="radar-meta">');
    expect(html).toContain('>lo-001</a> A task');
  });

  test("today opens on Attention, drawn with the attention page's lanes and stylesheet, and the Plan tab is gone", () => {
    const task = (id: string, horizon: string, status: 'active' | 'open' = 'active', due = '') => ({
      id,
      title: `Attention task ${id}`,
      project: 'life-os',
      status,
      priority: 'P1',
      due,
      horizon,
      updated: '2026-06-01',
      closed: '',
      assignee: ['user'],
      dependsOn: [],
      blockedBy: '',
      issue: '',
      comments: 0,
      archived: false,
      path: `projects/life-os/tasks/${id}.md`
    });
    const attention = buildAttentionView({
      project: '',
      home: '/tmp/home',
      tasks: [
        task('lo-101', '2026-06-15'),
        task('lo-102', '2026-06-12', 'open'),
        task('lo-103', '', 'open', '2026-03-24')
      ],
      goals: { daily: [], weekly: ['Ship the radar'], monthly: [] },
      roadmaps: [],
      pins: [],
      snapshot: {
        fetchedAt: '2026-06-15T08:30:00Z',
        groups: [
          { label: 'My pull requests', empty: 'None open.', items: [], unavailable: "GitHub can't read 2 repos" }
        ]
      },
      self: new Set(['user']),
      operator: 'Alex',
      today: '2026-06-15',
      generatedAt: '09:00',
      markdownUrl: 'obsidian://open?path={path}',
      projectHues: {},
      timeZone: 'UTC'
    });
    const html = renderDashboardHtml(makeSnapshot({ attention }));
    const today = html.slice(html.indexOf('data-page="today"'), html.indexOf('data-page="tasks"'));
    expect(today).toContain('<button class="subtab active" data-subtab="attention">Attention</button>');
    expect(today).not.toContain('data-subtab="plan"');
    expect(today).toContain('data-nav="today/attention/attention-carried"');
    expect(today).toContain(
      '<div class="stat"><div class="top"><span class="num">0</span><span class="lab">milestones</span>'
    );
    expect(today).not.toContain('data-nav="today/attention/attention-roadmap"');
    expectTilesLand(html);
    expect(today).toContain(
      '<div class="attentionview"><div class="lanes"><section id="attention-today" class="now today'
    );
    expect(today).toContain('<li class="row" data-row data-cat="life-os"><span class="mark">1</span>');
    expect(today).toContain('Attention task lo-101');
    expect(today).toContain('from Fri 12');
    expect(today).toContain('GitHub can&#39;t read 2 repos');
    expect(today).toContain('pulled 08:30');
    expect(today).toContain('<span class="lab">due, not planned</span></div><div class="cap">83d overdue</div>');
    expect(readAttentionData(html)?.lanes.today.map((item) => item.id)).toEqual(['lo-101']);
    expect(html).toContain('.attentionview .lanes {');
    expect(html).not.toContain('{{ATTENTION_CSS}}');
  });

  describe("Today's Inbox", () => {
    const NOW = new Date('2026-06-11T10:00:00+08:00');
    const proposal = (overrides: Partial<Proposal> = {}): Proposal => ({
      id: 'p-1',
      source: 'check:updates',
      responsibility: 'updates',
      title: 'Update the plugin',
      trigger: 'A new release is out',
      quote: '',
      detail: 'Runs the upgrade and stops.',
      reach: 'The home only.',
      estimate: '5m',
      due: '',
      prompt: 'Upgrade, then stop.',
      folder: '',
      workspace: '',
      createdAt: '2026-06-11T08:00:00+08:00',
      state: 'waiting',
      laterUntil: '',
      decidedAt: '',
      ...overrides
    });
    const note: Note = {
      id: 'n-1',
      at: '2026-06-10T21:15:00+08:00',
      source: 'site:install-snippet',
      lens: 'drift',
      title: 'The install line changed',
      body: 'The site shows the old command.',
      sources: [],
      next: 'Update the snippet on the home page',
      state: 'waiting',
      decidedAt: '',
      laterUntil: '',
      folder: '',
      workspace: ''
    };
    const todayOf = (proposals: Proposal[], notes: Note[]): string => {
      const html = renderDashboardHtml(
        makeSnapshot({
          inbox: { cli: `AGENT_HOME='/tmp/home' bun "/tmp/plugin/src/cli.ts"`, cards: inboxCards({ proposals }, { notes }, NOW) }
        })
      );
      return html.slice(html.indexOf('data-page="today"'), html.indexOf('data-page="tasks"'));
    };

    test('draws a waiting proposal and a note after Today, each with its badge, summary, time and three commands', () => {
      const today = todayOf([proposal()], [note]);
      const lane = today.slice(today.indexOf('<section id="attention-inbox"'), today.indexOf('</section>', today.indexOf('id="attention-inbox"')));
      expect(today.indexOf('id="attention-today"')).toBeLessThan(today.indexOf('id="attention-inbox"'));
      expect(lane).toContain('<h2>Inbox</h2><span class="count">2</span>');
      expect(lane).toContain('<span class="chip">updates</span>Update the plugin</span><span class="meta"><span>08:00</span>');
      expect(lane).toContain('<div class="summary">A new release is out</div>');
      expect(lane).toContain('<span class="chip">Note</span>The install line changed</span><span class="meta"><span>Jun 10 21:15</span>');
      expect(lane).toContain('<div class="summary">Update the snippet on the home page</div>');
      expect(lane.indexOf('Update the plugin')).toBeLessThan(lane.indexOf('The install line changed'));
      const cli = escapeHtml(`AGENT_HOME='/tmp/home' bun "/tmp/plugin/src/cli.ts"`);
      ['p-1', 'n-1'].forEach((id) =>
        ['start', 'later', 'dismiss'].forEach((choice) =>
          expect(lane).toContain(`<code>${cli} messages decide ${choice} ${id}</code>`)
        )
      );
    });

    test('a card put off with Later stays out until its time', () => {
      const today = todayOf([proposal({ laterUntil: '2026-06-12T08:00:00+08:00' })], [note]);
      expect(today).toContain('<h2>Inbox</h2><span class="count">1</span>');
      expect(today).not.toContain('Update the plugin');
      expect(today).not.toContain('messages decide start p-1');
    });

    test("a card's agent-written text is escaped", () => {
      const today = todayOf([proposal({ title: '<img src=x onerror=alert(1)>', trigger: '"quoted" & <b>bold</b>', responsibility: '<i>x</i>' })], []);
      expect(today).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(today).toContain('&quot;quoted&quot; &amp; &lt;b&gt;bold&lt;/b&gt;');
      expect(today).toContain('<span class="chip">&lt;i&gt;x&lt;/i&gt;</span>');
      expect(today).not.toContain('<img src=x');
      expect(today).not.toContain('<b>bold</b>');
    });

    test('an empty inbox leaves the lane out, as an empty roadmap or pin list does', () => {
      const today = todayOf([], []);
      expect(today).not.toContain('attention-inbox');
      expect(today).not.toContain('messages decide');
    });
  });

  test('tasks agenda leads with what is in flight, lists each task once, and its stats open the right tab', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(base);
    const tasksPage = html.slice(html.indexOf('data-page="tasks"'), html.indexOf('data-page="projects"'));
    expect(tasksPage).toContain('▶ In flight');
    expect(tasksPage).toContain('data-nav="tasks/stuck/stuck-blocked"');
    expectTilesLand(html);
    base.tasks.activeList.forEach((ref) => {
      const agenda = tasksPage.slice(0, tasksPage.indexOf('data-subpanel="attention"'));
      expect(agenda.split(`>${ref.id}</a>`).length - 1).toBe(1);
    });
  });

  test('brain page carries threads, decisions, concepts, and the memory tab', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('ab-005 vendor portal blocked on a signing rule');
    expect(html).toContain('Spec v2.4→v2.5: vendor list trimmed');
    expect(html).toContain('Projects cross-pollinate into deeper skills');
    expect(html).toContain('One approval is not blanket commit license.');
    expect(html).toContain('ab-014 supplier contract awaiting legal review.');
    expect(html).toContain(`obsidian://open?path=${encodeURIComponent('/tmp/home/knowledge/memory/2026-06-10.md')}`);
  });

  test('brain context tab renders path-scoped rules with glob and level chips', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('Path-scoped rules');
    expect(html).toContain('<code>**/*.tsx</code>');
    // rule level chip + the clickable project-relative link
    expect(html).toContain('chip lvl');
    expect(html).toContain(`obsidian://open?path=${encodeURIComponent('/tmp/home/.claude/rules/typescript.md')}`);
  });

  test('system page lists secret keys by name with a presence status, never values', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('Secrets');
    expect(html).toContain('PERPLEXITY_API_KEY');
    expect(html).toContain('● set');
    expect(html).toContain('google/tokens');
    expect(html).toContain('○ not set');
    expect(html).toContain('1 set · values never shown');
  });

  test('profile page renders the operator with avatar, profile sections, and facets', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('data-page="profile"');
    expect(html).toContain('src="knowledge/user/assets/avatar.jpg"');
    expect(html).toContain('Software engineer and founder with 20+ years of experience.');
    expect(html).toContain('Full name: Alex Chen');
    expect(html).toContain('bio, identity, family');
    expect(html).toContain(`obsidian://open?path=${encodeURIComponent('/tmp/home/knowledge/user/profile.md')}`);
  });

  test('operator card stacks home and current timezone when traveling, plain when not', () => {
    const homeOnly = renderDashboardHtml(makeSnapshot());
    expect(homeOnly).not.toContain('🏠');
    expect(homeOnly).toContain('Asia/Kuala_Lumpur');

    const snap = makeSnapshot();
    snap.operator.currentTimezone = 'America/New_York';
    const traveling = renderDashboardHtml(snap);
    expect(traveling).toContain('🏠 Asia/Kuala_Lumpur');
    expect(traveling).toContain('✈️ America/New_York');
  });

  test('daily memory renders as rows with manifest summaries', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('ab-016 decided; spec reworked.');
  });

  test("the sidebar banner carries the agent's own name and emoji", () => {
    const base = makeSnapshot();
    const renamed = renderDashboardHtml({ ...base, persona: { ...base.persona, name: 'Scout', emoji: '🦉' } });
    expect(renamed).toContain('===SCOUT=== 🦉');
    expect(renamed).not.toContain('===OPPI===');
    const noEmoji = renderDashboardHtml({ ...base, persona: { ...base.persona, name: 'Scout', emoji: '' } });
    expect(noEmoji).toContain('===SCOUT=== 🐙');
    const unfilled = renderDashboardHtml({
      ...base,
      persona: { ...base.persona, name: 'Scout', emoji: '{{AGENT_EMOJI}}' }
    });
    expect(unfilled).toContain('===SCOUT=== 🐙');
  });

  test('the sidebar banner wears the agent’s colors', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml({
      ...base,
      persona: { ...base.persona, colors: { primary: '#2F7FC1', accent: '#E0664A' } }
    });
    expect(html).toContain('<pre class="wordmark" style="color: #2F7FC1">');
    expect(html).toContain('<div class="tagline" style="color: #E0664A">');
  });

  test('persona page renders Kevin from IDENTITY/SOUL, not file names', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('src="assets/oppi-avatar.png"');
    expect(html).toContain('Sharp but approachable, slightly funny.');
    expect(html).toContain('A personal AI assistant that runs as a Claude Code plugin.');
    expect(html).toContain('Concise by default. Walls of text are a crime.');
  });

  test('sessions page lists captured sessions with briefings', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('Morning sync and vendor portal work');
    expect(html).toContain('13 turns');
  });

  test('capabilities page lists skills and tools with descriptions', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('/agentlayer:sync');
    expect(html).toContain('End-to-end refresh of every derived view.');
    expect(html).toContain('<div class="tname"><span class="good">dashboard</span></div>');
    expect(html).toContain('Rebuild TASKS.md + the Agent OS dashboard.');
  });

  test('db tool tile shows a connection-count chip and embeds names for the modal', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('2 databases');
    expect(html).toContain('class="chip db-chip"');
    expect(html).toContain('data-dbconns=');
    expect(html).toContain('&quot;name&quot;:&quot;app&quot;');
    expect(html).toContain('&quot;name&quot;:&quot;analytics&quot;');
  });

  test('a db tool with zero connections shows a non-clickable 0-databases chip', () => {
    const snap = makeSnapshot();
    snap.mcp.toolDetails = [
      { name: 'mcp__agentlayer__db_list', description: 'List the Postgres connections.', dbConnections: [] }
    ];
    const html = renderDashboardHtml(snap);
    expect(html).toContain('0 databases');
    expect(html).toContain('class="chip db-empty"');
    expect(html).not.toContain('class="chip db-chip"');
  });

  test('mods tab shows each feature with its commands and tools, and whether the module was seen here', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('Mods · 1');
    expect(html).toContain('Stamp commands');
    expect(html).toContain('/stamp &lt;note&gt;');
    expect(html).toContain('stamp_stats');
    expect(html).toContain('Claude Code 9.9.9 or newer');
    expect(html).toContain('Loaded on this machine, last on 2026-06-10 (v0.1.4).');
  });

  test('mods evidence says when the module last loaded on an older version, or never', () => {
    const older = makeSnapshot();
    older.mods = { ...older.mods, lastSeen: { version: '0.1.3', date: '2026-06-01' } };
    expect(renderDashboardHtml(older)).toContain('Last loaded on 2026-06-01 on v0.1.3, not yet on v0.1.4.');
    const never = makeSnapshot();
    never.mods = { ...never.mods, lastSeen: null };
    expect(renderDashboardHtml(never)).toContain('Not seen loading on this machine yet.');
  });

  test('reflexes carry an info tooltip explaining what each hook does', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('class="tip"');
    expect(html).toContain('wakes up with continuity');
  });

  test('environment always lists AGENT_HOME and shows "not set" when empty, with an info tooltip', () => {
    const html = renderDashboardHtml(
      makeSnapshot({
        settings: { ...makeSnapshot().settings, env: [{ key: 'AGENT_HOME', value: '', scope: 'user' }] }
      })
    );
    expect(html).toContain('AGENT_HOME');
    expect(html).toContain('<span class="dim">not set</span>');
    expect(html).toContain('The agent home directory');
  });

  test('markdown files open through Obsidian URIs', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain(
      `obsidian://open?path=${encodeURIComponent('/tmp/home/projects/life-os/tasks/lo-001-a-perfectly-normal-task.md')}`
    );
    expect(html).toContain(
      `obsidian://open?path=${encodeURIComponent('/tmp/home/reports/briefings/2026-06-11-0904-morning.md')}`
    );
    expect(html).toContain(
      `obsidian://open?path=${encodeURIComponent('/tmp/home/knowledge/concepts/flywheel-model.md')}`
    );
  });

  test('work page renders project cards with progress and description', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('class="projcard"');
    expect(html).toContain('Agentic personal AI operating system.');
    expect(html).toContain('☑ 5 / 8');
    expect(html).toContain('63%');
  });

  test('a project card links its own roadmap when the project keeps one', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        tasks: {
          ...base.tasks,
          byProject: [{ ...base.tasks.byProject[0], roadmap: 'projects/life-os/roadmap.html' }]
        }
      })
    );
    expect(html).toContain(
      `<a href="obsidian://open?path=${encodeURIComponent('/tmp/home/projects/life-os/roadmap.html')}">Roadmap</a>`
    );
    expect(html).toMatch(
      /<summary>[\s\S]*?<span class="proj-link">🗺️ <a [^>]+>Roadmap<\/a><\/span>[\s\S]*?<\/summary>/
    );
  });

  test('a project card links its own attention page when it has one', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        tasks: {
          ...base.tasks,
          byProject: [{ ...base.tasks.byProject[0], attention: 'projects/life-os/attention.html' }]
        }
      })
    );
    expect(html).toContain(
      `<a href="obsidian://open?path=${encodeURIComponent('/tmp/home/projects/life-os/attention.html')}">Attention</a>`
    );
  });

  test('a project card counts its pins when collapsed and lists them above its tasks when open', () => {
    const base = makeSnapshot();
    const pin = { title: 'Migration plan', icon: '📐', path: 'reports/plans/migration.md' };
    const html = renderDashboardHtml(
      makeSnapshot({ tasks: { ...base.tasks, byProject: [{ ...base.tasks.byProject[0], pins: [pin] }] } })
    );
    expect(html).toMatch(/<summary>[\s\S]*?📌 1<\/span>[\s\S]*?<\/summary>/);
    expect(html).toContain(
      `<div class="proj-tasks"><h3 class="group">📌 Pinned · 1</h3><div class="row" data-row data-cat="pinned"><span style="flex:none">📐</span><span class="grow"><a href="obsidian://open?path=${encodeURIComponent('/tmp/home/reports/plans/migration.md')}">Migration plan</a></span></div><h3 class="group">▶ Active`
    );
  });

  test("a project's README hue colors its card and chips instead of its name's hash", () => {
    const html = renderDashboardHtml(makeSnapshot({ projectHues: { 'life-os': 121 } }));
    expect(html).toContain(
      '<span class="proj-dot" style="background:hsl(121, 55%, 62%)"></span><span class="proj-name">life-os</span>'
    );
  });

  test('a project card without a roadmap renders no roadmap link', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).not.toContain('class="proj-link"');
  });

  test('system logs tab carries the scrollable tail', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('class="logtail"');
    expect(html).toContain('all quiet');
  });

  test('log tail offers all/warn/error level filters with per-line levels', () => {
    const html = renderDashboardHtml(
      makeSnapshot({
        logs: {
          path: '/tmp/home/.state/logs/app.log',
          bytes: 1000,
          warnings: 1,
          errors: 1,
          totalWarnings: 3,
          totalErrors: 1,
          lastError: null,
          tail: [
            '2026-06-11T01:00:00Z INFO [system] booted',
            '2026-06-11T01:00:01Z WARN [system] slow',
            '2026-06-11T01:00:02Z ERROR [system] boom',
            '    at stack continuation',
            '' // trailing newline from the log file
          ].join('\n')
        }
      })
    );
    expect(html).toContain('data-catfilter="warn"');
    expect(html).toContain('data-catfilter="error"');
    expect(html).toContain('class="logline lvl-warn" data-row data-cat="warn"');
    expect(html).toContain('class="logline lvl-error" data-row data-cat="error"');
    // continuation line inherits the preceding ERROR level
    expect(html).toContain('class="logline lvl-error" data-row data-cat="error">    at stack continuation');
    // newest entry first: the latest ERROR renders above the earliest INFO
    expect(html.indexOf('boom')).toBeLessThan(html.indexOf('booted'));
    // but a stack trace stays beneath the message it belongs to
    expect(html.indexOf('boom')).toBeLessThan(html.indexOf('at stack continuation'));
    // the trailing newline must not render as a blank row atop the newest entry
    expect(html).not.toContain('>&nbsp;</div>');
  });

  test('escapes snapshot-derived strings everywhere they render', () => {
    const hostile = 'Fix <script>alert("x")</script> & co';
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        operator: { ...base.operator, name: '<b>Alex</b>' },
        tasks: {
          ...base.tasks,
          activeList: [
            taskRef({ title: hostile, blockedBy: '<img src=x onerror=alert(1)>', issue: 'javascript:alert(1)' })
          ],
          queue: [taskRef({ title: hostile, path: 'projects/x/tasks/"onmouseover="alert(1)' })]
        }
      })
    );
    expect(html).not.toContain(hostile);
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>Alex</b>');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('Fix &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co');
  });

  test('loads zero external resources; outbound links open new tabs', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain(THEME_BLOCK);
    // No auto-loaded remote resources — scripts, stylesheets, images, fonts.
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link [^>]*href="https?:/);
    expect(html).not.toMatch(/src="https?:/);
    expect(html).not.toMatch(/url\(\s*['"]?https?:/);
    expect(html).not.toMatch(/@import/);
    // Every external anchor (news, profile links) opens in a new tab.
    const external = html.match(/<a [^>]*href="https?:[^>]*>/g) ?? [];
    expect(external.length).toBeGreaterThan(0);
    external.forEach((anchor) => expect(anchor).toContain('target="_blank"'));
  });

  test('today carries goals, news, and the commands feed', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('<div class="gtitle">First customer</div>');
    expect(html).toContain('href="https://example.com/fable"');
    // Link-less headlines render as plain text, never as empty anchors.
    expect(html).toContain('NEEP Category-I EP salary RM20K/mo confirmed');
    expect(html).not.toContain('href=""');
    expect(html).toContain('⚡ Commands · 1');
  });

  test('unset goals show the playbook that sets them', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('No goals set for today, run goals day.');
    expect(html).toContain('No goals set for this week, run goals week.');
  });

  test("today's goals fill the Today card; another day's leave it empty", () => {
    const base = makeSnapshot();
    const day = (date: string) =>
      renderDashboardHtml(
        makeSnapshot({
          goals: {
            theme: null,
            blocks: [
              {
                horizon: 'day',
                date,
                caption: '',
                notes: [],
                goals: [
                  {
                    number: 1,
                    label: '',
                    mark: '',
                    title: 'Reconciliation signed off',
                    check: '',
                    detail: '',
                    project: 'acme'
                  }
                ]
              }
            ]
          }
        })
      );
    const html = day(base.runtime.isoDate);
    expect(html).toContain('<div class="gtitle">Reconciliation signed off</div>');
    expect(html).toContain('<span class="chip proj">');
    expect(html).not.toContain('No goals set for today');
    expect(day('2020-01-01')).toContain('No goals set for today, run goals day.');
  });

  test('Attention opens on the tasks summary, in the goals theme’s banner with its age, and shows none when none is written', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain(
      '<div class="goaltheme"><span class="glabel">Tasks at a glance · 2h ago</span><span class="gtheme">Shipping the partner portal while the paperwork waits on the bank.</span></div><div data-filterbox>'
    );
    expect(renderDashboardHtml(makeSnapshot({ tasksSummary: null }))).not.toContain('Tasks at a glance');
  });

  test('a goal reads as its headline, what counts as done, and its block’s notes; a scored quarter steps back', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('<span class="gtheme">Partners first</span>');
    expect(html).toContain(
      '<div class="gtitle">Ship the partner onboarding flow</div><div class="gcheck"><span class="glabel">Done when</span>two partners onboard without help</div>'
    );
    expect(html).toContain('<p>Not doing in June: the redesign.</p>');
    expect(html).toContain('<div class="goal past">');
  });

  test('a router skill lists its playbooks under its tile', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('Skills · 2 · 2 playbooks');
    expect(html).toContain(
      '<div class="tplays"><span class="chip">morning</span><span class="chip">evening</span></div>'
    );
  });

  test('today feed spans the last 24h: yesterday in, two days ago out', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        sessions: [
          ...base.sessions,
          {
            id: 'late00001',
            firstSeen: '2026-06-10',
            lastSeen: '2026-06-10',
            time: '23:40',
            turns: 7,
            cwd: '~/Documents/Agents/Kevin',
            briefing: '/agentlayer:sync evening',
            isCommand: true
          },
          {
            id: 'old000001',
            firstSeen: '2026-06-09',
            lastSeen: '2026-06-09',
            time: '',
            turns: 3,
            cwd: '~/Documents/Agents/Kevin',
            briefing: '/agentlayer:briefing pulse',
            isCommand: true
          }
        ]
      })
    );
    const today = html.slice(html.indexOf('data-page="today"'), html.indexOf('data-page="tasks"'));
    // The command feed still spans the 24h window: yesterday in, two days ago out.
    expect(today).toContain('/agentlayer:sync evening');
    expect(today).not.toContain('/agentlayer:briefing pulse');
    // Feed rows carry timestamps; yesterday's rows wear a stacked day label
    // under the time so times stay column-aligned.
    expect(today).toContain('09:45');
    expect(today).toContain('23:40<span style="display:block;font-size:10px">yesterday</span>');
  });

  test('resumed sessions wear a since-chip explaining their old briefing', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        sessions: [
          ...base.sessions,
          {
            id: 'longrun01',
            firstSeen: '2026-05-28',
            lastSeen: '2026-06-11',
            time: '08:02',
            turns: 405,
            cwd: '~/Documents/Agents/Kevin',
            briefing: 'A briefing from two weeks ago',
            isCommand: false
          }
        ]
      })
    );
    expect(html).toContain('↩ since 2026-05-28');
  });

  test('persona interleaves identity and soul sections, identity first', () => {
    const html = renderDashboardHtml(makeSnapshot());
    const personaPage = html.slice(html.indexOf('data-page="persona"'), html.indexOf('data-page="system"'));
    expect(personaPage.indexOf('Core Role')).toBeGreaterThan(-1);
    expect(personaPage.indexOf('Core Role')).toBeLessThan(personaPage.indexOf('>Vibe<'));
    expect(personaPage).toContain('>Files<');
    expect(personaPage).not.toContain('Identity files');
  });

  test('brain lint tab and capabilities commands tab render', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('memory/2026-06-07.md is sparse');
    expect(html).toContain('Rebuild the Agent OS dashboard at &lt;HOME&gt;/dashboard.html');
    expect(html).toContain('class="chip auto"');
  });

  const heartbeatSnapshot = () => {
    const agreement = (name: string, fields: Fields) =>
      validate(name, { title: `Own ${name}`, owns: `${name} is kept`, 'done-when': 'done', schedule: 'every 2h', ...fields }, 'Do it.', []);
    const waiting = cardOf(
      agreement('pr-replies', { status: 'pilot', commands: ['pnpm test'] }),
      {
        ...EMPTY_STATE,
        state: 'waiting',
        waitingOn: 'your push of 9284312',
        waitingSince: '2026-06-11T01:30:00Z',
        history: [{ at: '2026-06-11T01:30:00Z', outcome: 'waiting', line: 'your push of 9284312', report: '/home/ada/reports/responsibilities/pr-replies.md' }]
      },
      '2026-06-11',
      '2026-06-11T04:30:00Z'
    );
    const proposed = cardOf(agreement('pr-reviews', { status: 'proposed' }), EMPTY_STATE, '2026-06-11');
    const cards = [waiting, proposed];
    const view = {
      ...buildView({
        tickedAt: '2026-06-11T01:59:00Z',
        book: { ...EMPTY_BOOK, day: { day: '2026-06-11', runs: 3, notifications: 0 } },
        cards,
        runner: viewRunner({ token: 't', session: 's', title: 'Ada · heartbeat', since: '2026-06-11T00:00:00Z', beatAt: '2026-06-11T01:59:30Z', every: 55 }, '2026-06-11T01:59:00Z'),
        needsRunner: () => false,
        day: '2026-06-11',
        refreshedAt: '2026-06-11T00:30:00Z',
        notesSent: 1,
        inbox: { waiting: 2, rejected: 1 },
        reportsRoot: '/home/ada/reports'
      }),
      running: [{ job: 'tasks', trigger: 'schedule', startedAt: '2026-06-11T01:56:00Z', deadlineAt: '2026-06-11T02:41:00Z' }],
      waiting: ['brain'],
      recent: [
        {
          job: 'pr-replies',
          at: '2026-06-11T01:30:00Z',
          outcome: 'waiting',
          line: 'your push of 9284312',
          report: '/home/ada/reports/responsibilities/pr-replies.md'
        }
      ]
    };
    return makeSnapshot({ responsibilities: cards, heartbeat: { view, script: '.state/cache/heartbeat.js', cmux: false } });
  };
  const heartbeatsOf = (html: string): string => html.slice(html.indexOf('data-page="heartbeats"'), html.indexOf('data-page="reports"'));

  test('the Heartbeats page draws Now, Jobs and Runs from the view the build embeds', () => {
    const html = renderDashboardHtml(heartbeatSnapshot());
    const page = heartbeatsOf(html);
    expect(page).toContain('<button class="subtab active" data-subtab="now">Now</button><button class="subtab" data-subtab="jobs">Jobs</button><button class="subtab" data-subtab="runs">Runs</button>');
    const now = page.slice(page.indexOf('data-subpanel="now"'), page.indexOf('data-subpanel="jobs"'));
    expect(now).toContain('Live · last tick 09:59');
    expect(now).toContain('Runner tab <span class="tid">Ada · heartbeat</span>');
    expect(now).toContain('<span class="tid">tasks</span> <span class="dim">· schedule · 4m of 45m</span>');
    expect(now).toContain('<h2>Waiting<i></i><span class="right">1</span></h2>');
    expect(now).toContain('<span class="tid">pr-replies</span>');
    expect(now).toContain('3 of 40 today');
    expect(now).toContain('1 of 3 today');
    expect(now).toContain('2 waiting · 1 rejected');
    const jobs = page.slice(page.indexOf('data-subpanel="jobs"'), page.indexOf('data-subpanel="runs"'));
    expect(jobs).toContain('<h3 class="group">On · 1</h3>');
    expect(jobs).toContain('<span class="lanechip tone-warn">waiting</span>');
    expect(jobs).toContain('waiting on your push of 9284312 since 09:30');
    expect(jobs).toContain('next 12:30');
    expect(jobs, "a job's open card keeps its detail").toContain('<code>pnpm test</code>');
    expect(jobs, "what changes with each run stays in the row and the Runs tab, never a stale copy in the detail").not.toContain('">report</a>');
    expect(jobs, 'the detail says which build it is').toContain('Its file as of 10:00; refresh the dashboard after editing it.');
    const off = jobs.indexOf('<h3 class="group">Off · 1</h3>');
    expect(off, 'a proposed job stands under Off').toBeGreaterThan(jobs.indexOf('<h3 class="group">On · 1</h3>'));
    expect(jobs.indexOf('<span class="lanechip tone-quiet">available</span>')).toBeGreaterThan(off);
    const runs = page.slice(page.indexOf('data-subpanel="runs"'));
    expect(runs).toContain('<span class="tid nowrap">pr-replies</span><span class="chip status findings">waiting</span>');
    expect(runs, "a run's report is a link").toContain(
      `<a href="${escapeHtml(`obsidian://open?path=${encodeURIComponent('/home/ada/reports/responsibilities/pr-replies.md')}`)}">report</a>`
    );
    expect(page, 'it says once how to act, in /heartbeat').toContain('In a Claude Code tab here, /heartbeat starts the heartbeat, /heartbeat list shows every job');
    expect(page, 'naming cmux only where its sidebar is set up').not.toContain('In cmux');
    const withCmux = renderDashboardHtml(makeSnapshot({ heartbeat: { ...heartbeatSnapshot().heartbeat, cmux: true } }));
    expect(heartbeatsOf(withCmux)).toContain('In cmux, the Heartbeats switch in the sidebar does the same.');
    const empty = heartbeatsOf(renderDashboardHtml(makeSnapshot()));
    expect(empty).toContain('No responsibilities yet.');
    expect(empty).toContain('Off · no heartbeat has ticked in this home');
    expect(html).not.toContain('data-page="scheduler"');
  });

  test("the page loads the tick's view beside it and reloads it every minute while it shows", () => {
    const html = renderDashboardHtml(heartbeatSnapshot());
    const page = heartbeatsOf(html);
    expect(page).toContain('<div data-heartbeat=".state/cache/heartbeat.js">');
    expect(page).toContain('<script type="application/json" id="heartbeat-data">');
    expect(html).toContain("script.src = hbRoot.dataset.heartbeat + '?t=' + Date.now();");
    expect(html).toContain('setInterval(() => { update(); hbLoad(); }, 60000);');
    expect(html).toContain("if (!document.hidden) { update(); hbLoad(); }");
    expect(html).toContain("if (page === 'heartbeats') hbLoad();");
  });

  test("the page's own renderer, shipped as source, draws what the build drew and keeps the newer view", () => {
    const snap = heartbeatSnapshot();
    const html = renderDashboardHtml(snap);
    const source = /<script>(window\.agentlayerHeartbeatPage = [\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    const window: { agentlayerHeartbeatPage?: HeartbeatPageRenderer } = {};
    runInNewContext(source, { window });
    expect(source, 'nothing in it ends the script early').not.toMatch(/<\/script|<!--/i);
    const render = window.agentlayerHeartbeatPage;
    if (!render) {
      throw new Error('the page carries no renderer');
    }
    const details = JSON.parse(/<script type="application\/json" id="heartbeat-details">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '{}');
    const parts = render.parts(snap.heartbeat.view, Date.parse(snap.runtime.generatedAt), details);
    const page = heartbeatsOf(html);
    [parts.strip, parts.now, parts.jobs, parts.runs].forEach((part) => expect(page).toContain(part));
    const built = snap.heartbeat.view;
    const later = { ...built, tickedAt: '2026-06-11T02:00:00Z' };
    expect(render.newer(built, later)).toBe(later);
    expect(render.newer(later, built), 'an older tick keeps the embedded view').toBe(later);
    expect(render.newer(built, { ...built }), 'a tie keeps the embedded view').toBe(built);
    expect(render.newer(built, undefined), 'no file beside the page').toBe(built);
    expect(render.newer(built, { v: 2, tickedAt: '2030-01-01T00:00:00Z' }), 'nor one that is not a view').toBe(built);
  });

  test("the page's report links follow every other page's rule, and a job named like a built-in property draws its own title", () => {
    const rendererFor = (markdownUrl: string): HeartbeatPageRenderer => {
      const source = /<script>(window\.agentlayerHeartbeatPage = [\s\S]*?)<\/script>/.exec(renderDashboardHtml(makeSnapshot({ markdownUrl })))?.[1] ?? '';
      const window: { agentlayerHeartbeatPage?: HeartbeatPageRenderer } = {};
      runInNewContext(source, { window });
      if (!window.agentlayerHeartbeatPage) {
        throw new Error('the page carries no renderer');
      }
      return window.agentlayerHeartbeatPage;
    };
    const recent = [
      { job: 'a', at: '2026-12-11T11:00:00Z', outcome: 'changed', line: 'page', report: '/home/ada/reports/responsibilities/a #1.html' },
      { job: 'b', at: '2026-12-11T11:00:00Z', outcome: 'changed', line: 'note', report: '/home/ada/reports/responsibilities/b.md' }
    ];
    const runs = rendererFor('markedit://open?path={path}').parts(heartbeatView({ recent }), Date.parse('2026-12-11T12:00:00Z'), {}).runs;
    expect(runs).toContain('href="file:///home/ada/reports/responsibilities/a%20%231.html" target="_blank"');
    expect(runs).toContain(`href="markedit://open?path=${encodeURIComponent('/home/ada/reports/responsibilities/b.md')}"`);
    const obsidian = rendererFor('obsidian://open?path={path}').parts(heartbeatView({ recent }), Date.parse('2026-12-11T12:00:00Z'), {}).runs;
    expect(obsidian).toContain(`href="obsidian://open?path=${encodeURIComponent('/home/ada/reports/responsibilities/a #1.html')}"`);
    const constructor = { name: 'constructor', title: 'Built-in name', group: 'active', dot: '●', line: 'quiet' } as const;
    const jobs = rendererFor('').parts(heartbeatView({ jobs: { 'needs-you': [], on: [constructor], off: [] } }), Date.parse('2026-12-11T12:00:00Z'), {}).jobs;
    expect(jobs).toContain('<div class="resp-title">Built-in name</div>');
  });

  test("the page judges health by the CLI's own rule, shipped as its source", () => {
    const html = renderDashboardHtml(makeSnapshot());
    const source = /<script>(window\.agentlayerHeartbeatPage = [\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    const window: { agentlayerHeartbeatPage?: HeartbeatPageRenderer } = {};
    runInNewContext(source, { window });
    const now = new Date('2026-12-11T12:00:00Z');
    const cases = [
      heartbeatView(),
      heartbeatView({ tickedAt: '2026-12-11T11:52:00Z', runner: { title: 'r', session: 's', beatAt: '2026-12-11T11:51:00Z', live: true } }),
      heartbeatView({ tickedAt: '2026-12-11T11:00:05Z', offAt: '2026-12-11T11:00:00Z' }),
      heartbeatView({ tickedAt: '2026-12-11T11:59:00Z' }),
      heartbeatView({ tickedAt: '2026-12-11T11:59:00Z', runner: { title: 'r', session: 's', beatAt: '2026-12-11T11:50:00Z', live: false } }),
      heartbeatView({ tickedAt: '2026-12-11T11:59:00Z', runner: { title: 'r', session: 's', beatAt: '2026-12-11T11:58:30Z', live: true } })
    ];
    expect(cases.map((view) => window.agentlayerHeartbeatPage?.healthOf(view, now.getTime()))).toEqual(cases.map((view) => healthOf(view, now)));
    expect(new Set(cases.map((view) => healthOf(view, now)))).toEqual(new Set(Object.values(HEALTH)));
  });

  test("the sessions page leads with what's live: who needs you first, then work, with a responsibility running beside them", () => {
    const html = renderDashboardHtml(
      makeSnapshot({
        live: [
          { host: 'codex', sessionId: 'zz-unknown-session', state: 'working', since: '2026-06-11T01:00:00Z', beat: '2026-06-11T01:05:00Z' },
          { host: 'claude', sessionId: 'abc', state: 'needs-permission', since: '2026-06-11T01:30:00Z', beat: '2026-06-11T01:30:00Z' }
        ]
      })
    );
    const sessions = html.slice(html.indexOf('data-page="sessions"'), html.indexOf('data-page="brain"'));
    expect(sessions).toContain('<h2>Live now<i></i><span class="right">2 open</span></h2>');
    expect(sessions.indexOf('asking permission')).toBeLessThan(sessions.indexOf('>working<'));
    expect(sessions).toContain('zz-unkno · not captured yet');
    expect(renderDashboardHtml(makeSnapshot())).not.toContain('Live now');
  });

  test('sessions page drops command sessions and groups by day', () => {
    const html = renderDashboardHtml(makeSnapshot());
    const sessions = html.slice(html.indexOf('data-page="sessions"'), html.indexOf('data-page="brain"'));
    expect(sessions).toContain('Morning sync and vendor portal work');
    expect(sessions).not.toContain('agentlayer:sync morning');
    expect(sessions).toContain('13 turns');
  });

  test('unhealthy snapshot names the issues and routes to the status page', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        tasks: { ...base.tasks, overdue: 2, overdueList: [taskRef(), taskRef({ id: 'lo-009' })] },
        health: { overdue: 2, pendingCompiles: 1, logErrors: 0, missingImports: 0, malformedTasks: 0, ok: false }
      })
    );
    expect(html).toContain('class="badge warn" data-nav="status"');
    // Non-breaking spaces bind each signal (and its separator) so the sidebar
    // pill wraps between signals instead of mid-signal.
    expect(html).toContain('2\u00a0overdue\u00a0· 1\u00a0pending');
    const status = html.slice(html.indexOf('data-page="status"'));
    expect(status).toContain('2 signal(s) need attention');
    expect(status).toContain('lo-009');
  });

  test('status page explains every signal with derivations and jump links', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(makeSnapshot({ tasks: { ...base.tasks, stale: 3 } }));
    const status = html.slice(html.indexOf('data-page="status"'));
    expect(status).toContain('All systems nominal');
    expect(status).toContain('Nothing past due.');
    expect(status).toContain('Everything captured has been compiled.');
    expect(status).toContain('No errors logged today.');
    expect(status).toContain('All static imports present.');
    expect(status).toContain('data-nav="system/logs"');
    // Stale is informational: linked for review but never trips the badge.
    expect(status).toContain('data-nav="tasks/stuck"');
    expect(html).toContain('class="badge ok"');
    // Hidden page: routes but earns no sidebar item.
    expect(html).not.toContain('class="nav-item" data-nav="status"');
  });

  test('renders pre-redacted secrets verbatim, never raw values', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).toContain('••••abcd');
  });
});

describe('escapeHtml', () => {
  test('escapes all five significant characters', () => {
    expect(escapeHtml(`<a href="x" data-y='&'>`)).toBe('&lt;a href=&quot;x&quot; data-y=&#39;&amp;&#39;&gt;');
  });
});

describe('surfaces', () => {
  test('project surfaces render as location.assign rows under a Surfaces group, a section of the app with no ↗', () => {
    const html = renderDashboardHtml(
      makeSnapshot({
        surfaces: [
          { title: 'Financial Pack', href: 'projects/financial-pack/dashboard.html', icon: '📊', appTab: false }
        ]
      })
    );
    expect(html).toContain('<div class="nav-group">Surfaces</div>');
    expect(html).toContain('<div class="nav-item" data-href="projects/financial-pack/dashboard.html">');
    expect(html).toContain('Financial Pack</div>');
    expect(html).not.toContain('Financial Pack<span class="out">↗</span>');
  });

  test('appTab surfaces open through the markdownUrl app template', () => {
    const html = renderDashboardHtml(
      makeSnapshot({ surfaces: [{ title: 'Roadmap', href: '/home/ada/roadmap.html', icon: '🗺️', appTab: true }] })
    );
    expect(html).toContain(
      `<a class="nav-item" href="obsidian://open?path=${encodeURIComponent('/home/ada/roadmap.html')}">`
    );
    expect(html).toContain('Roadmap<span class="out">↗</span>');
  });

  test('outside Obsidian, HTML pages open as files in a new tab, a project page in this one, and notes keep the opener app', () => {
    const html = renderDashboardHtml(
      makeSnapshot({
        markdownUrl: 'markedit://open?path={path}',
        surfaces: [
          { title: 'Roadmap', href: '/tmp/home/roadmap.html', icon: '🗺️', appTab: true },
          { title: 'Financial Pack', href: 'projects/financial-pack/dashboard.html', icon: '📊', appTab: false }
        ],
        pinned: [
          { title: 'Security plan', href: '/tmp/home/reports/security/plan.html', icon: '🛡️', appTab: true },
          { title: 'Playbook', href: '/tmp/home/reports/plans/playbook.md', icon: '📌', appTab: true }
        ]
      })
    );
    expect(html).toContain('<a class="nav-item" href="file:///tmp/home/roadmap.html" target="_blank">');
    expect(html).toContain('<a class="nav-item" href="projects/financial-pack/dashboard.html">');
    expect(html).toContain('<a class="nav-item" href="file:///tmp/home/reports/security/plan.html" target="_blank">');
    expect(html).toContain(
      `<a class="nav-item" href="markedit://open?path=${encodeURIComponent('/tmp/home/reports/plans/playbook.md')}">`
    );
    expect(html).not.toContain('data-href="');
  });

  test('with no opener app, every file link opens the file itself in a new tab, and a project page in this one', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        markdownUrl: '',
        surfaces: [
          { title: 'Roadmap', href: '/tmp/home/roadmap.html', icon: '🗺️', appTab: true },
          { title: 'Financial Pack', href: 'projects/financial-pack/dashboard.html', icon: '📊', appTab: false }
        ],
        pinned: [{ title: 'Playbook', href: '/tmp/home/reports/plans/playbook.md', icon: '📌', appTab: true }],
        tasks: {
          ...base.tasks,
          byProject: [{ ...base.tasks.byProject[0], roadmap: 'projects/life-os/roadmap.html' }]
        }
      })
    );
    expect(html).toContain('<a class="nav-item" href="file:///tmp/home/roadmap.html" target="_blank">');
    expect(html).toContain('<a class="nav-item" href="projects/financial-pack/dashboard.html">');
    expect(html).toContain('<a class="nav-item" href="file:///tmp/home/reports/plans/playbook.md" target="_blank">');
    expect(html).toContain('<a href="file:///tmp/home/projects/life-os/roadmap.html" target="_blank">Roadmap</a>');
    expect(html).toContain('href="file:///tmp/home/knowledge/memory/2026-06-10.md" target="_blank"');
    expect(html).not.toContain('://open?path=');
    expect(html).not.toContain('data-href="');
  });

  test('outside Obsidian, a project card opens its own roadmap as a page in a new tab', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        markdownUrl: 'markedit://open?path={path}',
        tasks: {
          ...base.tasks,
          byProject: [{ ...base.tasks.byProject[0], roadmap: 'projects/life-os/roadmap.html' }]
        }
      })
    );
    expect(html).toContain('<a href="file:///tmp/home/projects/life-os/roadmap.html" target="_blank">Roadmap</a>');
  });

  test("outside Obsidian, a project card opens its dashboard in this tab, so the page's wordmark steps back", () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        markdownUrl: 'markedit://open?path={path}',
        tasks: {
          ...base.tasks,
          byProject: [{ ...base.tasks.byProject[0], dashboard: 'projects/life-os/dashboard.html' }]
        }
      })
    );
    expect(html).toContain('📊 <a href="projects/life-os/dashboard.html">Dashboard</a>');
  });

  test('in Obsidian, a project card opens its dashboard in this frame, as its sidebar link does', () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        markdownUrl: 'obsidian://open?path={path}&paneType=tab',
        tasks: {
          ...base.tasks,
          byProject: [{ ...base.tasks.byProject[0], dashboard: 'projects/life-os/dashboard.html' }]
        }
      })
    );
    expect(html).toContain('📊 <span data-href="projects/life-os/dashboard.html">Dashboard</span>');
  });

  test('no discovered surfaces renders no Surfaces group', () => {
    const html = renderDashboardHtml(makeSnapshot());
    expect(html).not.toContain('<div class="nav-group">');
  });

  test('pinned reports render under their own Pinned group after Surfaces', () => {
    const html = renderDashboardHtml(
      makeSnapshot({
        surfaces: [{ title: 'Roadmap', href: '/home/ada/roadmap.html', icon: '🗺️', appTab: true }],
        pinned: [{ title: 'Security plan', href: '/home/ada/reports/security/plan.html', icon: '🛡️', appTab: true }]
      })
    );
    expect(html.indexOf('<div class="nav-group">Pinned</div>')).toBeGreaterThan(
      html.indexOf('<div class="nav-group">Surfaces</div>')
    );
    expect(html).toContain(`href="obsidian://open?path=${encodeURIComponent('/home/ada/reports/security/plan.html')}"`);
  });

  test("the Brain page's SessionStart list leads with the date and shows each entry's note", () => {
    const base = makeSnapshot();
    const html = renderDashboardHtml(
      makeSnapshot({
        context: {
          ...base.context,
          dynamic: {
            date: 'Monday, October 12, 2026',
            bytes: 500,
            entries: [{ label: 'pinned reports', status: 'off', bytes: 0, note: 'none pinned' }]
          }
        }
      })
    );
    expect(html).toContain('today\'s date <span class="dim">Monday, October 12, 2026</span>');
    expect(html).toContain('pinned reports <span class="dim">none pinned</span>');
  });

  test('the Reports page leads with the pins and filters to them with a Pinned chip', () => {
    const pin = { title: 'Security plan', href: '/home/ada/reports/security/plan.html', icon: '🛡️', appTab: true };
    const html = renderDashboardHtml(makeSnapshot({ pinned: [pin] }));
    expect(html).toContain('data-catfilter="pinned"');
    expect(html).toContain('<h3 class="group">📌 Pinned</h3><div class="row" data-row data-cat="pinned">');
    expect(html).not.toContain('No reports yet');
  });

  test("the Reports page's Pinned group lists project pins after the global ones, each with its project", () => {
    const base = makeSnapshot();
    const global = { title: 'Security plan', href: '/home/ada/reports/security/plan.html', icon: '🛡️', appTab: true };
    const projectPin = { title: 'Migration plan', icon: '📐', path: 'reports/plans/migration.md' };
    const html = renderDashboardHtml(
      makeSnapshot({
        pinned: [global],
        reports: [],
        tasks: { ...base.tasks, byProject: [{ ...base.tasks.byProject[0], pins: [projectPin] }] }
      })
    );
    const reports = html.slice(html.indexOf('<h3 class="group">📌 Pinned</h3>'));
    expect(reports.indexOf('Security plan')).toBeLessThan(reports.indexOf('Migration plan'));
    expect(reports).toMatch(/Migration plan<\/a><\/span><span class="chip proj"><i [^>]+><\/i>life-os<\/span>/);
    expect(html).toContain('📌 Pinned <span class="dim">2</span>');
  });

  test('title and href are escaped', () => {
    const html = renderDashboardHtml(
      makeSnapshot({ surfaces: [{ title: '<b>x</b>', href: 'a"b.html', icon: '📊', appTab: false }] })
    );
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('data-href="a&quot;b.html"');
  });
});
