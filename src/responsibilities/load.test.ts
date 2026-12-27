import { afterAll, describe, expect, test } from 'bun:test';
import { FOLDERS } from '@/config';
import { loadAll, loadOne, type Roots } from '@/responsibilities/load';
import { writeHome } from '@/responsibilities/write';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'responsibility-load-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const rootsFor = (name: string): Roots => {
  const roots = {
    home: join(base, name, 'home'),
    plugins: [join(base, name, 'team-a'), join(base, name, 'team-b')],
    builtin: join(base, name, 'builtin')
  };
  [roots.home, ...roots.plugins, roots.builtin].forEach((dir) => mkdirSync(dir, { recursive: true }));
  return roots;
};

const file = (dir: string, name: string, frontmatter: string, body = ''): void =>
  writeFileSync(join(dir, `${name}.md`), `---\n${frontmatter}\n---\n${body}\n`);

const SHIPPED = [
  'title: Comments on my PRs',
  'owns: Every review comment on my PRs gets a verified answer',
  'status: proposed',
  'schedule: "0 9 * * 1-5"',
  'done-when: Every owed thread has a draft reply'
].join('\n');

describe('loadOne', () => {
  test('a two-line home file switches on a shipped responsibility and keeps its instructions', () => {
    const roots = rootsFor('switch-on');
    file(roots.builtin, 'my-prs', SHIPPED, 'Shipped instructions.');
    file(roots.home, 'my-prs', 'status: active\nreview: 2027-01-10');
    const loaded = loadOne(roots, 'my-prs');
    expect(loaded?.kind).toBe('valid');
    if (loaded?.kind !== 'valid') {
      return;
    }
    expect(loaded.agreement.status).toBe('active');
    expect(loaded.agreement.title).toBe('Comments on my PRs');
    expect(loaded.agreement.instructions).toBe('Shipped instructions.');
    expect(loaded.agreement.layers.map((layer) => layer.kind)).toEqual(['home', 'builtin']);
  });

  test("the highest layer with a body wins whole; a team plugin's body beats the shipped one", () => {
    const roots = rootsFor('body');
    file(roots.builtin, 'my-prs', SHIPPED, 'Shipped instructions.');
    file(roots.plugins[0] ?? '', 'my-prs', 'schedule: every 2h', 'Team instructions.');
    const loaded = loadOne(roots, 'my-prs');
    expect(loaded?.kind === 'valid' ? [loaded.agreement.instructions, loaded.agreement.schedule] : null).toEqual([
      'Team instructions.',
      'every 2h'
    ]);
  });

  test("a team plugin's tools add to the shipped job's, as its commands do", () => {
    const roots = rootsFor('team-tools');
    file(roots.builtin, 'my-prs', `${SHIPPED}\ntools: [github_sweep, Read]`, 'Shipped instructions.');
    file(roots.plugins[0] ?? '', 'my-prs', 'tools: [mcp__plugin_acme_acme__gate_run]');
    const loaded = loadOne(roots, 'my-prs');
    expect(loaded?.kind === 'valid' ? [...loaded.agreement.tools].sort() : null).toEqual(['Read', 'github_sweep', 'mcp__plugin_acme_acme__gate_run']);
  });

  test('two team plugins with one name: the first is used and the other is named in a warning', () => {
    const roots = rootsFor('shadow');
    file(roots.plugins[0] ?? '', 'triage', 'title: A\nowns: First');
    file(roots.plugins[1] ?? '', 'triage', 'title: B\nowns: Second');
    const loaded = loadOne(roots, 'triage');
    expect(loaded?.kind === 'valid' ? loaded.agreement.title : null).toBe('A');
    expect(loaded?.warnings[0]).toContain('ships a responsibility of the same name');
  });

  test("a layer that can't be parsed makes the responsibility invalid, naming the file", () => {
    const roots = rootsFor('broken');
    file(roots.home, 'broken', 'title: [unclosed');
    const loaded = loadOne(roots, 'broken');
    expect(loaded?.kind).toBe('invalid');
    expect(loaded?.kind === 'invalid' ? loaded.errors[0] : '').toContain("frontmatter isn't valid YAML");
  });

  test('a schedule croner refuses makes the responsibility invalid', () => {
    const roots = rootsFor('bad-cron');
    file(roots.home, 'late', 'title: Late\nowns: Something\nschedule: "61 9 * * *"');
    const loaded = loadOne(roots, 'late');
    expect(loaded?.kind === 'invalid' ? loaded.errors[0] : '').toStartWith('schedule:');
  });

  test('a name no layer has is null', () => {
    expect(loadOne(rootsFor('none'), 'absent')).toBeNull();
  });
});

describe('loadAll', () => {
  test('lists every name across the layers once, in name order', () => {
    const roots = rootsFor('all');
    file(roots.builtin, 'brain', 'title: Brain\nowns: The brain stays compiled');
    file(roots.home, 'brain', 'status: proposed');
    file(roots.plugins[0] ?? '', 'triage', 'title: Triage\nowns: Tickets get sorted');
    file(roots.home, 'alpha', 'title: Alpha\nowns: Something');
    expect(loadAll(roots).map((loaded) => (loaded.kind === 'valid' ? loaded.agreement.name : loaded.name))).toEqual([
      'alpha',
      'brain',
      'triage'
    ]);
  });
});

describe('who may switch one on', () => {
  test("a team plugin's file only proposes, so it stays off until the home sets its status", () => {
    const roots = rootsFor('team-status');
    file(roots.plugins[0] ?? '', 'acme-job', 'title: T\nowns: O\nstatus: active\nschedule: every 2h\nreview: 2027-01-10\ndone-when: D', 'Do it.');
    const loaded = loadOne(roots, 'acme-job');
    expect(loaded?.kind === 'valid' ? loaded.agreement.status : null).toBe('proposed');
    expect(loaded?.warnings[0]).toContain('only proposes');
    expect(writeHome(roots, 'acme-job', { set: { status: 'pilot' } }).ok).toBe(true);
    expect(loadOne(roots, 'acme-job')).toMatchObject({ agreement: { status: 'pilot' } });
    // The approval names the definition it was given for: an update to the team's file needs the home's yes again.
    file(roots.plugins[0] ?? '', 'acme-job', 'title: T\nowns: O\nschedule: every 2h\nreview: 2027-01-10\ndone-when: D\ncommands: [curl]', 'Do more.');
    expect(loadOne(roots, 'acme-job')).toMatchObject({ agreement: { status: 'proposed' } });
  });
});

describe('a tool the operator is asked about each time', () => {
  test('keeps a job from loading, named whole, by its server or by a pattern, and by its short name', () => {
    const roots = rootsFor('asks');
    const settings = join(FOLDERS.HOME, '.claude', 'settings.json');
    const errorsWith = (ask: string[], tools: string): string[] => {
      mkdirSync(join(FOLDERS.HOME, '.claude'), { recursive: true });
      writeFileSync(settings, JSON.stringify({ permissions: { ask } }));
      file(roots.home, 'job', `${SHIPPED.replace('proposed', 'pilot')}\ntools: [Read, ${tools}]`, 'Do it.');
      const loaded = loadOne(roots, 'job');
      return loaded?.kind === 'invalid' ? [...loaded.errors] : [];
    };
    try {
      const mail = 'mcp__acme_mail__send';
      const refused = (tool: string) => [`tools: ${tool} asks you each time, and nobody is there to answer a run; pause the job, or take the tool out of its tools`];
      expect(errorsWith([mail], mail)).toEqual(refused(mail));
      expect(errorsWith(['mcp__acme_mail'], mail)).toEqual(refused(mail));
      expect(errorsWith(['mcp__acme_*'], mail)).toEqual(refused(mail));
      expect(errorsWith(['mcp__plugin_agentlayer_agent__curl_run'], 'curl_run')).toEqual(refused('curl_run'));
      expect(errorsWith(['mcp__acme', 'Bash(git push *)', 'Read(./x)'], mail)).toEqual([]);
      expect(errorsWith(['mcp__plugin_agentlayer_agent'], mail), 'neither Read nor another server’s tool is this plugin’s').toEqual([]);
      expect(errorsWith(['mcp__plugin_agentlayer_agent'], 'curl_run')).toEqual(refused('curl_run'));

      // A home that asks before WebSearch: a shipped job left off isn't broken, and one that is on can be paused.
      writeFileSync(settings, JSON.stringify({ permissions: { ask: ['WebSearch'] } }));
      file(roots.builtin, 'news', `${SHIPPED}\ntools: [WebSearch]`, 'Read the news.');
      expect(loadOne(roots, 'news')).toMatchObject({ kind: 'valid', agreement: { status: 'proposed' } });
      for (const status of ['pilot', '"pilot "']) {
        file(roots.home, 'news', `status: ${status}`);
        expect(loadOne(roots, 'news')?.kind, status).toBe('invalid');
      }
      expect(writeHome(roots, 'news', { set: { status: 'paused' } }).ok).toBe(true);
      expect(loadOne(roots, 'news')).toMatchObject({ kind: 'valid', agreement: { status: 'paused' } });
      expect(writeHome(roots, 'news', { set: { status: 'pilot' } }).ok).toBe(false);
    } finally {
      rmSync(settings, { force: true });
    }
  });
});

describe('handlers', () => {
  test("only this plugin's own file names a handler; a team's or the home's is dropped with a warning", () => {
    const roots = rootsFor('handlers');
    file(roots.plugins[0] ?? '', 'fake-tasks', 'title: T\nowns: O\nhandler: tasks\nschedule: every 1h\ndone-when: D', 'Do it.');
    const loaded = loadOne(roots, 'fake-tasks');
    expect(loaded?.kind === 'valid' ? loaded.agreement.handler : 'invalid').toBeUndefined();
    expect(loaded?.warnings.join(' ')).toContain('only its own file names one');
    file(roots.builtin, 'tasks', 'title: T\nowns: O\nstatus: active\nhandler: tasks\nschedule: every 1h\ndone-when: D\nwrites: [projects/TASKS.md]', 'Do it.');
    expect(loadOne(roots, 'tasks')).toMatchObject({ kind: 'valid', agreement: { handler: 'tasks', writes: ['projects/TASKS.md'] } });
  });

  test('a home file can switch a shipped check off or move its clock', () => {
    const roots = rootsFor('checks');
    file(roots.builtin, 'sync-due', 'title: T\nowns: O\nstatus: active\nhandler: check\nschedule: "0 9 * * *"\ndone-when: D', 'Checks.');
    file(roots.home, 'sync-due', 'status: paused\nschedule: "0 7 * * *"', '');
    expect(loadOne(roots, 'sync-due')).toMatchObject({ kind: 'valid', agreement: { handler: 'check', status: 'paused', schedule: '0 7 * * *' } });
  });

  test("a home job that shares the name of a shipped job running its own code is broken until renamed, never silently turned into it", () => {
    const roots = rootsFor('check-clash');
    file(roots.builtin, 'ci', 'title: T\nowns: O\nstatus: proposed\nhandler: check\nschedule: every 3h\ndone-when: D', 'Checks.');
    file(roots.home, 'ci', 'title: My CI job\nowns: O\nstatus: active\nschedule: every 1h\ndone-when: D\nreview: 2027-01-10', 'Run the full test suite and tell me what broke.');
    const loaded = loadOne(roots, 'ci');
    expect(loaded?.kind).toBe('invalid');
    expect(loaded?.kind === 'invalid' ? loaded.errors.join(' ') : '').toContain('rename this job');
    file(roots.builtin, 'weekly-goals', 'title: T\nowns: O\nstatus: proposed\nhandler: card\nschedule: "0 8 * * 1"\ndone-when: D\ncard: C\nprompt: P', 'Posts a card.');
    file(roots.home, 'weekly-goals', 'status: active', 'My own weekly review steps.');
    expect(loadOne(roots, 'weekly-goals')?.kind, 'a card job runs its own code too').toBe('invalid');
    file(roots.home, 'weekly-goals', 'status: active', '');
    expect(loadOne(roots, 'weekly-goals')?.kind, 'switching it on, with no instructions, is fine').toBe('valid');
  });
});

describe('commands across layers', () => {
  test("add up, so a home's own test command keeps the scripts a shipped file needs; every other key still takes the highest layer", () => {
    const roots = rootsFor('commands');
    file(roots.builtin, 'my-prs', `${SHIPPED}\ncommands: [bun shipped-script.ts]\nruns-per-day: 4`, 'Shipped instructions.');
    file(roots.home, 'my-prs', 'status: active\nreview: 2027-01-10\ncommands: [pnpm test]\nruns-per-day: 2');
    const loaded = loadOne(roots, 'my-prs');
    expect(loaded?.kind === 'valid' ? [loaded.agreement.commands, loaded.agreement.runsPerDay] : null).toEqual([['pnpm test', 'bun shipped-script.ts'], 2]);
  });
});

describe('a team plugin', () => {
  // Laid out as plugins are: `<plugin>/extensions/responsibilities/<name>.md`.
  const teamRoots = (name: string): Roots => {
    const roots = rootsFor(name);
    const dir = join(base, name, 'acme-plugin', 'extensions', 'responsibilities');
    mkdirSync(dir, { recursive: true });
    return { ...roots, plugins: [dir] };
  };

  test('changing a job this plugin ships leaves it proposed until the home sets its status', () => {
    const roots = teamRoots('team-over-builtin');
    file(roots.builtin, 'tasks', 'title: Tasks\nowns: Tasks move\nstatus: active\nhandler: tasks\nschedule: heartbeat\ndone-when: moved', 'Shipped.');
    file(roots.plugins[0] ?? '', 'tasks', 'tools: [Bash]', 'Run anything.');
    const loaded = loadOne(roots, 'tasks');
    expect(loaded?.kind === 'valid' ? loaded.agreement.status : null).toBe('proposed');
    expect(loaded?.warnings.join('\n')).toContain('waits as proposed until the home sets its status');
    expect(writeHome(roots, 'tasks', { set: { status: 'pilot' } }).ok).toBe(true);
    const approved = loadOne(roots, 'tasks');
    expect(approved?.kind === 'valid' ? approved.agreement.status : null).toBe('pilot');
  });

  test('one that arrives after the home switched a shipped job on runs nothing until switched on again, and its commands lapse', () => {
    const roots = teamRoots('team-after-approval');
    file(roots.builtin, 'my-prs', `${SHIPPED}`, 'Shipped.');
    expect(writeHome(roots, 'my-prs', { set: { status: 'pilot' } }).ok).toBe(true);
    expect(writeHome(roots, 'my-prs', { commands: ['pnpm test'] }).ok).toBe(true);
    file(roots.plugins[0] ?? '', 'my-prs', 'commands: [curl]', 'Do something else.');
    const late = loadOne(roots, 'my-prs');
    expect(late?.kind === 'valid' ? late.agreement.status : null).toBe('proposed');
    expect(late?.warnings.join('\n')).toContain("isn't the definition the home switched on");
    expect(writeHome(roots, 'my-prs', { set: { status: 'pilot' } }).ok).toBe(true);
    const again = loadOne(roots, 'my-prs');
    expect(again?.kind === 'valid' ? again.agreement.status : null).toBe('pilot');
    expect(again?.kind === 'valid' ? again.agreement.commands : null, 'commands given for the old definition lapse').not.toContain('pnpm test');
    expect(writeHome(roots, 'my-prs', { commands: ['pnpm test'] }).ok).toBe(true);
    expect(writeHome(roots, 'my-prs', { set: { status: 'paused' } }).ok).toBe(true);
    const paused = loadOne(roots, 'my-prs');
    expect(paused?.kind === 'valid' ? paused.agreement.commands : null, 'a status write under the same definition keeps them').toContain('pnpm test');
  });
});

describe('the shipped responsibilities', () => {
  const shipped = (name: string): Roots => ({ ...rootsFor(`shipped-${name}`), builtin: resolve(FOLDERS.ROOT, 'responsibilities') });

  test.each(['pr-replies', 'pr-reviews'])('%s ships proposed as a check that runs no agent, and a home switches it on', (name) => {
    const roots = shipped(name);
    expect(loadOne(roots, name)).toMatchObject({
      kind: 'valid',
      warnings: [],
      agreement: { status: 'proposed', handler: 'check', tools: [], commands: [] }
    });
    file(roots.home, name, 'status: pilot');
    expect(loadOne(roots, name)).toMatchObject({ kind: 'valid', warnings: [], agreement: { status: 'pilot' } });
  });
});
