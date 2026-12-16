import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundleSidebar, DIST } from './build';
import { homeEntry } from './entry';
import { renderSidebar } from './file';
import { CMUX_DATA, NOVA, NOVA_HOME, NOVA_STATE, NOW, SCOUT, SCOUT_HOME, SCOUT_STATE, selecting } from './preview/fixture';
import { previewText } from './preview/preview';
import { hasRuntime, mount } from './runtime-harness';
import type { HomeEntry } from './sidebar/data';
import type { Note, NoteLedger } from '@/notes/ledger';
import { nowISO } from '@/shared/date';
import { cliFor } from '@/shared/naming';

const run = test.skipIf(!hasRuntime);
const NOVA_ENTRY = homeEntry(NOVA_HOME, NOVA, NOVA_STATE);

const withHeartbeat = (state: Partial<HomeEntry['heartbeatState']>, heartbeat: HomeEntry['heartbeat'] = null): HomeEntry => ({
  ...NOVA_ENTRY,
  heartbeat,
  heartbeatState: { ...NOVA_ENTRY.heartbeatState, ...state }
});

const installed = (homes: Record<string, HomeEntry> = { [NOVA_HOME]: NOVA_ENTRY }) =>
  renderSidebar({ version: '1.1.0', homes, bundle: readFileSync(DIST, 'utf8') });

const onProjects = (homes?: Record<string, HomeEntry>) => {
  const sidebar = mount(installed(homes), CMUX_DATA);
  sidebar.tap('Projects');
  return sidebar;
};

test('sidebar/dist/sidebar.js is built from the current source', async () => {
  expect(await bundleSidebar(), 'dist is stale: run `bun run cmux:build`').toBe(readFileSync(DIST, 'utf8'));
});

run('it opens on Sessions, its four tabs under the Manager’s title and tallies', () => {
  const texts = mount(installed(), CMUX_DATA).visibleTexts();
  expect(texts[0]).toBe('Manager');
  const tabs = ['Sessions', 'Projects', 'Reports', 'Recent'];
  expect(texts.filter((text) => tabs.includes(text))).toEqual(tabs);
  expect(texts).not.toContain('Agents');
  expect(texts).toEqual(expect.arrayContaining(['Support sweep', 'Fix the checkout total']));
});

run('the Manager’s title and tallies stay on every tab', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  const head = sidebar.visibleTexts().slice(0, sidebar.visibleTexts().indexOf('Sessions'));
  ['Projects', 'Reports', 'Recent'].forEach((tab) => {
    sidebar.tap(tab);
    const texts = sidebar.visibleTexts();
    expect(texts.slice(0, texts.indexOf('Sessions')), tab).toEqual(head);
  });
});

run('the home card, pinned atop INBOX, stands for the runner’s tab, so the Manager doesn’t list it twice, and tapping it goes there', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  const texts = sidebar.visibleTexts();
  const name = `${NOVA_ENTRY.emoji} Nova`;
  expect(texts.indexOf(name), 'under INBOX’s header and count, while INBOX is folded').toBe(texts.indexOf('INBOX') + 2);
  expect(texts).toEqual(expect.arrayContaining([name, 'home', 'Live']));
  expect(texts, 'no section of its own').not.toContain('HOME');
  expect(texts, 'the runner’s own row').not.toContain('Morning brief');
  sidebar.tap(name);
  expect(sidebar.actions.slice(-2).map(({ method, params }) => [method, params?.surface_id ?? params?.workspace_id])).toEqual([
    ['workspace.select', 'w-nova'],
    ['surface.focus', 'w-nova-s2-surface']
  ]);
});

run('the home card says Waiting on you while the runner’s tab waits on a prompt', () => {
  const asking = novaHeartbeatAgents((agents) =>
    agents.map((agent) => (agent.panelId === 'w-nova-s2-panel' ? { ...agent, status: 'needs_input' as const } : agent))
  );
  const sidebar = mount(installed(), asking);
  expect(sidebar.visibleTexts()).toContain('Waiting on you');
  expect(sidebar.propsOf('Waiting on you')?.color).toBe('#DB7100');
});

// The home's console: a plain terminal tab the sidebar types its actions into, never a Claude tab.
const CONSOLE = { surfaceId: 'w-nova-console-surface', workspaceId: 'w-nova' };
const CONSOLED: HomeEntry = { ...NOVA_ENTRY, console: CONSOLE };

const withConsoleTab = (data: typeof CMUX_DATA = CMUX_DATA, workspaceId = 'w-nova'): typeof CMUX_DATA => ({
  ...data,
  workspaces: data.workspaces.map((item) =>
    item.id === workspaceId
      ? {
          ...item,
          tabs: [
            ...item.tabs,
            { id: 'w-nova-console-panel', surfaceId: CONSOLE.surfaceId, title: 'console', focused: false, pinned: false, hasUnread: false, directory: NOVA_HOME }
          ]
        }
      : item
  )
});

const SCOUT_ENTRY = homeEntry(SCOUT_HOME, SCOUT, SCOUT_STATE);

run('INBOX leads the Manager above NEEDS YOU, its cards closed and its put-off and started ones hidden', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  const folded = sidebar.visibleTexts();
  expect(folded.indexOf('INBOX')).toBeGreaterThan(-1);
  expect(folded.indexOf('INBOX')).toBeLessThan(folded.indexOf('NEEDS YOU'));
  sidebar.tap('INBOX');
  expect(sidebar.visibleTexts(), 'no card opens on its own').not.toContain('Drafts the reply with the quantities from the price list.');
  expect(
    between(sidebar.visibleTexts(), 'Reply to the supplier', 'Reproduce the rounding bug'),
    'a closed card shows why now under its badges'
  ).toEqual(['Reply to the supplier', '~5m', 'proposal', 'due fri', 'The supplier wrote two hours ago']);
  sidebar.tap('Reply to the supplier');
  const texts = sidebar.visibleTexts();
  expect(between(texts, 'Reply to the supplier', 'Reproduce the rounding bug'), 'what it does, why now, their words, its limits').toEqual([
    'Reply to the supplier',
    '~5m',
    'proposal',
    'due fri',
    'Drafts the reply with the quantities from the price list.',
    'The supplier wrote two hours ago',
    'Can you confirm the spring order by Friday?',
    'Drafts the email and sends nothing.',
    'Start',
    'Later',
    'Dismiss'
  ]);
  expect(sidebar.propsOf('proposal'), 'a badge word reads in the text colour, light or dark').toMatchObject({ color: 'secondary' });
  expect(texts, 'the second card starts closed').not.toContain('Runs the checkout with the totals from the issue.');
  expect(texts).not.toContain('Tidy the release notes');
  expect(texts).not.toContain('Run the sync');
});

run('Start types the choice into the home’s console, and the card stays until the published ledger drops it', () => {
  const sidebar = mount(installed({ [NOVA_HOME]: CONSOLED }), withConsoleTab());
  sidebar.tap('INBOX');
  sidebar.tap('Reply to the supplier');
  expect(sidebar.tap('Start')).toEqual({
    kind: 'cmux',
    method: 'surface.send_text',
    params: { surface_id: CONSOLE.surfaceId, workspace_id: 'w-nova', text: 'messages decide start p-a1 --workspace=w-nova\n' }
  });
  expect(sidebar.visibleTexts()).toContain('Start: sent to the console');
  expect(sidebar.visibleTexts(), 'a Start that fails leaves the card where it was').toContain('Reply to the supplier');
  const decided = { ...NOVA_ENTRY, proposals: NOVA_ENTRY.proposals.filter(({ id }) => id !== 'p-a1') };
  const redrawn = mount(installed({ [NOVA_HOME]: decided }), CMUX_DATA);
  redrawn.tap('INBOX');
  expect(redrawn.visibleTexts()).not.toContain('Reply to the supplier');
  expect(redrawn.visibleTexts(), 'the next card stays closed').not.toContain('Runs the checkout with the totals from the issue.');
});

run('INBOX’s chips, shown only while it’s open, narrow its cards to the jobs that made them', () => {
  const mixed = {
    ...NOVA_ENTRY,
    proposals: NOVA_ENTRY.proposals.map((item) => (item.id === 'p-a2' ? { ...item, responsibility: 'ci' } : item))
  };
  const sidebar = mount(installed({ [NOVA_HOME]: mixed }), CMUX_DATA);
  expect(sidebar.visibleTexts(), 'folded, no chips').not.toContain('ci');
  sidebar.tap('INBOX');
  const texts = sidebar.visibleTexts();
  expect(texts.slice(texts.indexOf('ci'), texts.indexOf('ci') + 4), 'one chip per job, with its count').toEqual(['ci', '1', 'proposal', '1']);
  expect(texts.indexOf('ci'), 'under the home card').toBeGreaterThan(texts.indexOf('INBOX') + 2);
  sidebar.tapFirst('ci');
  expect(sidebar.visibleTexts()).toContain('Reproduce the rounding bug');
  expect(sidebar.visibleTexts()).not.toContain('Reply to the supplier');
  sidebar.tapFirst('Clear');
  expect(sidebar.visibleTexts()).toContain('Reply to the supplier');
});

run('a card put off with Later shows once the clock passes its time', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  sidebar.tap('INBOX');
  expect(sidebar.visibleTexts()).not.toContain('Tidy the release notes');
  sidebar.setData({ clock: { ...CMUX_DATA.clock, epoch: CMUX_DATA.clock.epoch + 2 * 60 * 60 } });
  expect(sidebar.visibleTexts()).toContain('Tidy the release notes');
});

const novaHeartbeatAgents = (change: (agents: (typeof CMUX_DATA.workspaces)[number]['agents']) => (typeof CMUX_DATA.workspaces)[number]['agents']) => ({
  ...CMUX_DATA,
  workspaces: CMUX_DATA.workspaces.map((item) => (item.id === 'w-nova' ? { ...item, agents: change(item.agents) } : item))
});

run('another agent started in the heartbeat’s old tab is not the heartbeat, keeps its Manager card, and HOME offers a restart', () => {
  const codex = novaHeartbeatAgents((agents) =>
    agents.map((agent) => (agent.panelId === 'w-nova-s2-panel' ? { ...agent, kind: 'codex' } : agent))
  );
  const texts = mount(installed(), codex).visibleTexts();
  expect(texts).toContain('Morning brief');
  expect(texts).toContain('Restart');
});

run('another Claude session started in the heartbeat’s old tab is not the heartbeat: HOME offers a restart', () => {
  const later = novaHeartbeatAgents((agents) =>
    agents.map((agent) => (agent.panelId === 'w-nova-s2-panel' ? { ...agent, id: 'a-later-session' } : agent))
  );
  const texts = mount(installed(), later).visibleTexts();
  expect(texts).not.toContain('Live');
  expect(texts).toContain('Restart');
  expect(mount(installed(), CMUX_DATA).visibleTexts(), 'the runner’s own session').toContain('Live');
});

run('a console moved to another workspace gets the choice where it is now', () => {
  const sidebar = mount(installed({ [NOVA_HOME]: CONSOLED }), withConsoleTab(CMUX_DATA, 'w-code'));
  sidebar.tap('INBOX');
  sidebar.tap('Reply to the supplier');
  expect(sidebar.tap('Later')?.params).toMatchObject({ surface_id: CONSOLE.surfaceId, workspace_id: 'w-code' });
});

run('a job running now offers no Run now, only Pause', () => {
  const running: HomeEntry = {
    ...NOVA_ENTRY,
    responsibilities: (NOVA_ENTRY.responsibilities ?? []).map((item) => (item.name === 'support-queue' ? { ...item, group: 'running' } : item))
  };
  const sidebar = mount(installed({ [NOVA_HOME]: running }), CMUX_DATA);
  sidebar.tap('Heartbeats');
  sidebar.tap('Keep the support queue moving');
  expect(sidebar.visibleTexts()).not.toContain('Run now');
  expect(sidebar.visibleTexts()).toContain('Pause');
});

run('a job asked to run offers no Run now until it runs, or the request grows old', () => {
  const asked = {
    at: new Date(NOW * 1000 - 60_000).toISOString(),
    verb: 'run',
    target: 'support-queue',
    status: 'requested' as const,
    line: 'Run requested · Keep the support queue moving'
  };
  const ranAt = (lastRunAt: string): HomeEntry => ({
    ...NOVA_ENTRY,
    activity: [asked],
    responsibilities: (NOVA_ENTRY.responsibilities ?? []).map((item) => (item.name === 'support-queue' ? { ...item, lastRunAt } : item))
  });
  const opened = (entry: HomeEntry) => {
    const sidebar = mount(installed({ [NOVA_HOME]: entry }), CMUX_DATA);
    sidebar.tap('Heartbeats');
    sidebar.tap('Keep the support queue moving');
    return sidebar;
  };
  const waiting = opened(ranAt(new Date(NOW * 1000 - 60 * 60_000).toISOString()));
  expect(waiting.visibleTexts()).not.toContain('Run now');
  expect(waiting.visibleTexts(), 'the line says why').toContain(asked.line);
  expect(waiting.visibleTexts()).toContain('Pause');
  waiting.setData({ clock: { ...CMUX_DATA.clock, epoch: CMUX_DATA.clock.epoch + 10 * 60 } });
  expect(waiting.visibleTexts(), 'a request the heartbeat never ran stops hiding it').toContain('Run now');
  expect(opened(ranAt(new Date(NOW * 1000 - 30_000).toISOString())).visibleTexts(), 'a run since the request').toContain('Run now');
});

run("a card's buttons wear the card's own colour, never the agent's", () => {
  const sidebar = mount(installed(), CMUX_DATA);
  sidebar.tap('INBOX');
  sidebar.tap('Reply to the supplier');
  // The sidebar's purple, orange and grey (src/cmux/sidebar/style.ts), which this side can't import.
  expect(sidebar.propsOf('Start')?.color, 'an inbox card is purple').toBe('#BF5AF2');
  sidebar.tap('Heartbeats');
  sidebar.tap('Keep the tasks moving');
  sidebar.tap('Keep the support queue moving');
  expect(sidebar.propsOf('Run now')?.color, 'a waiting job is orange').toBe('#DB7100');
  expect(sidebar.propsOf('Pause')?.background, 'one on duty washes its quiet button in a calm blue, so running can be green').toBe(
    '#0A84FF12'
  );
  expect(sidebar.propsOf('Turn on')?.color, 'one that is off is grey').toBe('#8E8E93');
});

run('the heartbeats button swaps the sessions for every job, each card folded, what is next first, and back', () => {
  const sidebar = mount(installed({ [NOVA_HOME]: CONSOLED }), withConsoleTab());
  expect(sidebar.visibleTexts(), 'not in the agent list any more').not.toContain('RESPONSIBILITIES');
  sidebar.tap('Heartbeats');
  const texts = sidebar.visibleTexts();
  expect(texts.indexOf('Keep the tasks moving'), 'the job the interval runs comes first').toBeLessThan(texts.indexOf('Keep the support queue moving'));
  expect(texts, 'it says when, from the runner’s interval, never "each wake"').toContain('every 55m');
  expect(texts.indexOf('Keep the support queue moving'), 'paused last').toBeLessThan(texts.indexOf('Keep the changelog current'));
  expect(texts.some((text) => text.startsWith('waiting on a reply from acme on ticket 214 since '))).toBe(true);
  expect(texts.slice(texts.indexOf('HEARTBEATS'), texts.indexOf('HEARTBEATS') + 2), 'a title as the sessions have').toEqual(['HEARTBEATS', '2']);
  expect(texts, 'the heartbeat’s own health is the home card’s, on the other side').not.toContain('Live');
  expect(texts, 'nothing running goes unsaid: Live already says it').not.toContain('nothing running');
  const off = texts.indexOf('OFF');
  expect(texts.slice(off, off + 2), 'what is off stands under OFF, as on the dashboard').toEqual(['OFF', '2']);
  expect(texts.indexOf('Keep the changelog current'), 'the paused one first').toBeGreaterThan(off);
  expect(texts, 'every card folded, its buttons hidden').not.toContain('Run now');
  expect(texts).not.toContain('Resume');
  expect(texts.at(-1), 'then the one offered, with the one button that turns it on').toBe('Turn on');
  sidebar.tap('Keep the changelog current');
  expect(sidebar.visibleTexts().indexOf('Resume'), 'the paused one opens to its Resume').toBeLessThan(
    sidebar.visibleTexts().indexOf('Draft the release notes')
  );
  sidebar.tap('Keep the support queue moving');
  expect(sidebar.tap('Run now')?.params, 'only the one the clock runs has Run now, its name matched exactly').toMatchObject({
    surface_id: CONSOLE.surfaceId,
    text: 'responsibility run support-queue --exact\n'
  });
  expect(sidebar.visibleTexts(), 'the card says the tap went somewhere').toContain('Run now: sent to the console');
  expect(sidebar.tap('Resume')?.params).toMatchObject({ text: 'responsibility resume changelog --exact\n' });
  sidebar.tap('Heartbeats');
  expect(sidebar.visibleTexts(), 'Heartbeats again keeps them').toContain('Keep the tasks moving');
  sidebar.tap('Sessions');
  expect(sidebar.visibleTexts(), 'the switch goes back to the sessions').not.toContain('Keep the tasks moving');
  expect(sidebar.visibleTexts()).toContain('INBOX');
});

run("a card's file icon opens its file, and its gear opens a session to change it", () => {
  const sidebar = mount(installed(), CMUX_DATA);
  sidebar.tap('Heartbeats');
  sidebar.type('support');
  expect(sidebar.tap('Open its file')).toMatchObject({
    method: 'file.open',
    params: { path: join(NOVA_HOME, 'extensions', 'responsibilities', 'support-queue.md') }
  });
  expect(sidebar.tap('Change it with Nova')?.params?.initial_input).toBe('claude "/agentlayer:responsibilities About the support-queue responsibility:"\r');
});

run('the gear opens its session in the workspace the operator is in, as a proposal’s Start does', () => {
  const sidebar = mount(installed(), selecting('w-other'));
  sidebar.tap('Heartbeats');
  sidebar.type('support');
  expect(sidebar.tap('Change it with Nova')).toMatchObject({ method: 'surface.create', params: { workspace_id: 'w-other' } });
});

run('with no heartbeat running, the shelf leaves its health to the home card, and only a stuck card has a button', () => {
  const [reviews, ...rest] = NOVA_ENTRY.responsibilities ?? [];
  const asking = reviews && { ...reviews, group: 'needs-you' as const, line: 'approve the draft on acme/app #214', since: undefined };
  const offline = { ...withHeartbeat({ health: 'off' }, { surfaceId: 'closed-surface', workspaceId: 'w-nova' }), responsibilities: [...(asking ? [asking] : []), ...rest] };
  const sidebar = mount(installed({ [NOVA_HOME]: offline }), CMUX_DATA);
  sidebar.tap('Heartbeats');
  const texts = sidebar.visibleTexts();
  expect(texts).toContain('approve the draft on acme/app #214');
  expect(texts.some((text) => text.includes('heartbeat isn’t running'))).toBe(false);
  expect(texts).not.toContain('Start heartbeat');
  expect(texts, 'a button still acts, through another tab or the CLI').toContain('Pause');
  expect(sidebar.tap('Take a look')?.params?.initial_input).toBe(
    'claude "/agentlayer:responsibilities About the support-queue responsibility: what does it need from me?"\r'
  );
});

run('a waiting card asks what it waits on, and a next run already past reads overdue', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  sidebar.tap('Heartbeats');
  const texts = sidebar.visibleTexts();
  expect(texts, 'the heartbeat is running').not.toContain('Start heartbeat');
  sidebar.tap('Keep the support queue moving');
  expect(sidebar.tap('Take a look')?.params?.initial_input).toBe(
    'claude "/agentlayer:responsibilities About the support-queue responsibility: what is it waiting on, and is it me?"\r'
  );
  const late = { ...NOVA_ENTRY, responsibilities: (NOVA_ENTRY.responsibilities ?? []).map((item) => ({ ...item, nextDueAt: item.nextDueAt && '2026-11-09T00:00:00Z' })) };
  const overdue = mount(installed({ [NOVA_HOME]: late }), CMUX_DATA);
  overdue.tap('Heartbeats');
  expect(overdue.visibleTexts()).toContain('overdue');
});

run('the heartbeats search narrows the cards', () => {
  const sidebar = mount(installed({ [NOVA_HOME]: CONSOLED }), withConsoleTab());
  sidebar.tap('Heartbeats');
  sidebar.type('support');
  const texts = sidebar.visibleTexts();
  expect(texts).toContain('Keep the support queue moving');
  expect(texts).not.toContain('Keep the tasks moving');
  sidebar.tap('Keep the support queue moving');
  expect(sidebar.tap('Pause')?.params).toMatchObject({ text: 'responsibility pause support-queue --exact\n' });
});

run('a folded card keeps its title, its line clipped to two lines, what it owns, its schedule and its last run; a tap opens it to its buttons and another folds it', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  sidebar.tap('Heartbeats');
  const line = 'Proposed 2: Ship the exporter fix; Close the load test';
  const folded = sidebar.visibleTexts();
  expect(folded).toEqual(expect.arrayContaining(['Keep the tasks moving', line, 'tasks is kept']));
  expect(folded.some((text) => text.startsWith('Every 55 minutes'))).toBe(true);
  expect(folded.some((text) => text.startsWith('Last ran '))).toBe(true);
  expect(sidebar.propsOf(line)?.lineLimit).toBe(2);
  expect(folded).not.toContain('Pause');
  sidebar.tap('Keep the tasks moving');
  expect(sidebar.visibleTexts()).toContain('Pause');
  expect(sidebar.propsOf(line)?.lineLimit, 'open, the whole line').toBeUndefined();
  sidebar.tap('tasks is kept');
  expect(sidebar.visibleTexts(), 'a tap on its details folds it too').not.toContain('Pause');
  sidebar.type('tasks moving');
  sidebar.tap('Open it');
  expect(sidebar.visibleTexts(), 'its chevron opens it').toContain('Pause');
  sidebar.tap('Fold it');
  expect(sidebar.visibleTexts(), 'and folds it again').not.toContain('Pause');
});

// A session a card opened about a job, as cmux shows it: in the job's home, named by its first prompt.
const withTalk = (title: string, status: 'idle' | 'working' | 'needs_input' | 'ended', directory = NOVA_HOME): typeof CMUX_DATA => ({
  ...CMUX_DATA,
  workspaces: CMUX_DATA.workspaces.map((item) =>
    item.id === 'w-nova'
      ? {
          ...item,
          tabs: [
            ...item.tabs,
            { id: 'w-nova-talk-panel', surfaceId: 'w-nova-talk-surface', title: 'Claude Code', focused: false, pinned: false, hasUnread: false, directory }
          ],
          agents: [
            ...item.agents,
            { id: 'w-nova-talk', kind: 'claude', name: 'Claude Code', status, lastActivityAt: NOW, sinceEpoch: NOW, title, panelId: 'w-nova-talk-panel', directory }
          ]
        }
      : item
  )
});
const TURN_ON = '/agentlayer:responsibilities About the release-notes responsibility: turn it on.';

run('Turn on opens one session, and the card follows it: opening, working, waiting on the operator, each with a way to it', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  sidebar.tap('Heartbeats');
  expect(sidebar.tap('Turn on')?.params?.initial_input).toBe(`claude "${TURN_ON}"\r`);
  const opening = sidebar.visibleTexts();
  expect(opening).toEqual(expect.arrayContaining(['Turning on', 'Opening its session…']));
  expect(opening, 'no second tap while it opens').not.toContain('Turn on');
  sidebar.setData({ workspaces: withTalk(TURN_ON, 'working').workspaces });
  expect(sidebar.visibleTexts()).toEqual(expect.arrayContaining(['Turning on', 'Working in its session', 'Go to it']));
  expect(sidebar.propsOf('Turning on')?.background, 'in blue, so it stands out under OFF').toBe('#0A84FF26');
  sidebar.tap('Go to it');
  expect(sidebar.actions.slice(-2).map(({ method, params }) => [method, params?.surface_id ?? params?.workspace_id])).toEqual([
    ['workspace.select', 'w-nova'],
    ['surface.focus', 'w-nova-talk-surface']
  ]);
  sidebar.setData({ workspaces: withTalk(TURN_ON, 'idle').workspaces });
  expect(sidebar.visibleTexts()).toContain('Waiting on you in its session');
});

run('a Turn on whose session never shows lets go of the card after a while', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  sidebar.tap('Heartbeats');
  sidebar.tap('Turn on');
  expect(sidebar.visibleTexts()).toContain('Opening its session…');
  sidebar.setData({ clock: { ...CMUX_DATA.clock, epoch: CMUX_DATA.clock.epoch + 60 } });
  expect(sidebar.visibleTexts()).toContain('Turn on');
  expect(sidebar.visibleTexts()).not.toContain('Turning on');
});

run('a session named in transcript form counts, while an ended one, or one in another home, leaves Turn on', () => {
  const transcript = `<command-name>/agentlayer:responsibilities</command-name>\n<command-args>About the release-notes responsibility: turn it on.</command-args>`;
  const shown = (data: typeof CMUX_DATA) => {
    const sidebar = mount(installed(), data);
    sidebar.tap('Heartbeats');
    return sidebar.visibleTexts();
  };
  expect(shown(withTalk(transcript, 'needs_input'))).toContain('Waiting on you in its session');
  expect(shown(withTalk(TURN_ON, 'ended'))).toContain('Turn on');
  expect(shown(withTalk(TURN_ON, 'working', SCOUT_HOME))).toContain('Turn on');
});

run('the gear goes to a session already open about its job rather than opening a second', () => {
  const sidebar = mount(installed(), withTalk('/agentlayer:responsibilities About the support-queue responsibility:', 'idle'));
  sidebar.tap('Heartbeats');
  sidebar.type('support');
  expect(sidebar.tap('Change it with Nova')).toMatchObject({ method: 'surface.focus', params: { surface_id: 'w-nova-talk-surface' } });
});

run('a heartbeat tab whose Claude has ended or gone reads Stopped on HOME, with a Restart once its lock lets go', () => {
  const ended = novaHeartbeatAgents((agents) =>
    agents.map((agent) => (agent.panelId === 'w-nova-s2-panel' ? { ...agent, status: 'ended' as const } : agent))
  );
  const gone = novaHeartbeatAgents((agents) => agents.filter((agent) => agent.panelId !== 'w-nova-s2-panel'));
  const letGo = withHeartbeat({ beatAt: new Date((NOW - 4 * 60) * 1000).toISOString() }, NOVA_ENTRY.heartbeat);
  [ended, gone].forEach((data) => {
    const texts = mount(installed({ [NOVA_HOME]: letGo }), data).visibleTexts();
    expect(texts).toEqual(expect.arrayContaining(['Stopped', 'Restart']));
  });
});

run('with no console, the first tap opens one under the home without taking focus, and a second waits for it', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  sidebar.tap('INBOX');
  sidebar.tap('Reply to the supplier');
  expect(sidebar.tap('Later'), 'cmux runs the command, the tap its first line, so nothing is typed').toEqual({
    kind: 'cmux',
    method: 'surface.split',
    params: {
      surface_id: 'w-nova-s2-surface',
      direction: 'down',
      initial_command: `${NOVA_ENTRY.consoleCommand} --run='messages decide later p-a1'`,
      focus: 'false'
    }
  });
  expect(NOVA_ENTRY.consoleCommand, 'cmux execs the pane’s command, so it names a program, never a builtin').toStartWith('env AGENT_HOME=');
  expect(NOVA_ENTRY.consoleCommand, 'the pane’s shell reads no profile, so bun is named by its path').toContain(`'${process.execPath}'`);
  expect(sidebar.tap('Dismiss'), 'a second tap never opens a second console').toBeUndefined();
  expect(sidebar.visibleTexts()).toContain('Opening the console… tap again once it’s open');
  const looking = mount(installed(), {
    ...CMUX_DATA,
    workspaces: CMUX_DATA.workspaces.map((item) =>
      item.id === 'w-nova' ? { ...item, tabs: item.tabs.map((tab) => ({ ...tab, focused: tab.surfaceId === 'w-nova-s1-surface' })) } : item
    )
  });
  looking.tap('INBOX');
  looking.tap('Reply to the supplier');
  looking.tap('Later');
  expect(looking.actions.at(-1), 'focus goes back to the tab the operator was in, in the same tap').toEqual({
    kind: 'cmux',
    method: 'surface.focus',
    params: { surface_id: 'w-nova-s1-surface' }
  });
});

run('with no home, the console opens as a tab where the agent’s sessions open', () => {
  const sidebar = mount(installed({ [SCOUT_HOME]: SCOUT_ENTRY }), selecting('w-other'));
  sidebar.tap('INBOX');
  sidebar.tap('Audit the dark mode colours');
  expect(sidebar.tap('Later')).toEqual({
    kind: 'cmux',
    method: 'surface.create',
    params: {
      workspace_id: 'w-other',
      working_directory: SCOUT_HOME,
      initial_command: `${SCOUT_ENTRY.consoleCommand} --run='messages decide later p-b1'`,
      focus: 'false'
    }
  });
});

run('with no workspace to open a console in, the CLI command is copied', () => {
  const scout = mount(installed({ [SCOUT_HOME]: SCOUT_ENTRY }), selecting('none'));
  scout.tap('INBOX');
  scout.tap('Audit the dark mode colours');
  expect(scout.tap('Dismiss')).toBeUndefined();
  const command = `${cliFor(SCOUT_HOME)} messages decide dismiss p-b1`;
  expect(scout.copied).toEqual([command]);
  expect(scout.visibleTexts()).toContain(`No console here; run it in a terminal (copied): ${command}`);
});

run('a card shows what its last action came to, a failure in orange, until it grows old', () => {
  const at = new Date(NOW * 1000 - 60_000).toISOString();
  const failed = { at, verb: 'run', target: 'support-queue', status: 'failed' as const, line: 'support-queue is paused; switch it on before running it.' };
  const sidebar = mount(installed({ [NOVA_HOME]: { ...NOVA_ENTRY, activity: [failed] } }), CMUX_DATA);
  sidebar.tap('Heartbeats');
  expect(sidebar.visibleTexts()).toContain(failed.line);
  expect(sidebar.propsOf(failed.line)?.color).toBe('#DB7100');
  const old = { ...failed, at: new Date(NOW * 1000 - 60 * 60_000).toISOString() };
  const later = mount(installed({ [NOVA_HOME]: { ...NOVA_ENTRY, activity: [old] } }), CMUX_DATA);
  later.tap('Heartbeats');
  expect(later.visibleTexts()).not.toContain(failed.line);
});

run('a home without a heartbeat says so on its card, and starts one where the operator is', () => {
  const sidebar = mount(installed({ [SCOUT_HOME]: SCOUT_ENTRY }), selecting('w-other'));
  const texts = sidebar.visibleTexts();
  const name = `${SCOUT_ENTRY.emoji} Scout`;
  expect(texts.slice(texts.indexOf(name), texts.indexOf(name) + 5)).toEqual([
    name,
    'home',
    'Off',
    'No home yet: start the heartbeat and its tab becomes Scout’s home, where its jobs run.',
    'Start heartbeat'
  ]);
  expect(sidebar.tap('Start heartbeat')).toEqual({
    kind: 'cmux',
    method: 'surface.create',
    params: { workspace_id: 'w-other', working_directory: SCOUT_HOME, initial_input: 'claude "/heartbeat"\r', focus: 'true' }
  });
  const billed = mount(installed({ [SCOUT_HOME]: { ...SCOUT_ENTRY, launcher: 'agent' } }), selecting('w-code'));
  expect(billed.tap('Start heartbeat')?.params).toEqual({
    workspace_id: 'w-code',
    working_directory: SCOUT_HOME,
    initial_input: 'agent "/heartbeat"\r',
    focus: 'true'
  });
});

run('a home path with an apostrophe goes to cmux as the folder, never through the shell', () => {
  const home = join('/Users', 'ada', "Ada's Agents", 'Scout');
  const sidebar = mount(installed({ [home]: { ...SCOUT_ENTRY, home } }), CMUX_DATA);
  expect(sidebar.tap('Start heartbeat')?.params).toMatchObject({ working_directory: home, initial_input: 'claude "/heartbeat"\r' });
});

run('with no workspace selected, or a remote one, the heartbeat opens in a new workspace in its home', () => {
  const remote = {
    ...CMUX_DATA,
    workspaces: CMUX_DATA.workspaces.map((item) =>
      item.selected ? { ...item, remote: { target: 'ada@build-box', state: 'connected', connected: true } } : item
    )
  };
  [selecting('none'), remote].forEach((data) => {
    const sidebar = mount(installed({ [SCOUT_HOME]: SCOUT_ENTRY }), data);
    expect(sidebar.tap('Start heartbeat')).toEqual({
      kind: 'cmux',
      method: 'workspace.create',
      params: { cwd: SCOUT_HOME, initial_input: 'claude "/heartbeat"\r' }
    });
  });
});

run('with no heartbeat reachable, each agent’s home card offers one while INBOX’s messages stay folded', () => {
  const gone = withHeartbeat({ health: 'off' });
  const sidebar = mount(installed({ [NOVA_HOME]: gone, [SCOUT_HOME]: SCOUT_ENTRY }), selecting('w-other'));
  const texts = sidebar.visibleTexts();
  expect(texts).toEqual(expect.arrayContaining(['INBOX', `${NOVA_ENTRY.emoji} Nova`, `${SCOUT_ENTRY.emoji} Scout`]));
  expect(texts.filter((text) => text === 'Start heartbeat')).toHaveLength(2);
  expect(texts).not.toContain('Reply to the supplier');
});

run('a reachable heartbeat adds no card to start it', () => {
  const sidebar = mount(installed({ [NOVA_HOME]: NOVA_ENTRY, [SCOUT_HOME]: SCOUT_ENTRY }), CMUX_DATA);
  sidebar.tap('INBOX');
  expect(sidebar.visibleTexts()).toContain('Reply to the supplier');
  expect(sidebar.visibleTexts()).not.toContain('Start Nova’s heartbeat');
});

run('a tap never types into a Claude tab, even one sitting where the console was', () => {
  const reused = { ...NOVA_ENTRY, console: { surfaceId: 'w-nova-s2-surface', workspaceId: 'w-nova' } };
  const sidebar = mount(installed({ [NOVA_HOME]: reused }), CMUX_DATA);
  sidebar.tap('INBOX');
  sidebar.tap('Reply to the supplier');
  expect(sidebar.tap('Later')?.method, 'a new console under the home, never the runner’s prompt').toBe('surface.split');
  expect(sidebar.actions.some(({ method }) => method === 'surface.send_text')).toBe(false);
});

run('the home card says why a stopped, gone or runnerless heartbeat isn’t live, each with a Restart; the shelf adds no card', () => {
  const home = (entry: HomeEntry) => mount(installed({ [NOVA_HOME]: entry }), CMUX_DATA);
  const stopped = home(withHeartbeat({ health: 'stopped', stoppedAt: new Date((NOW - 10 * 60) * 1000).toISOString() }));
  expect(stopped.visibleTexts().some((text) => text.startsWith('💔 Nova’s heartbeat stopped at '))).toBe(true);
  expect(stopped.tap('Restart')?.params?.initial_input).toBe('claude "/heartbeat"\r');
  expect(stopped.propsOf('Restart')?.background, 'the purple of the card it sits on').toBe('#BF5AF21f');
  const gone = home(
    withHeartbeat({ health: 'live', beatAt: new Date((NOW - 4 * 60) * 1000).toISOString() }, { surfaceId: 'closed-surface', workspaceId: 'w-nova' })
  );
  expect(gone.visibleTexts()).toContain('💔 Nova’s heartbeat tab is gone, so its jobs don’t run on their own.');
  const runnerless = home(withHeartbeat({ health: 'no-runner', waiting: ['brain', 'support-queue'] }));
  expect(runnerless.visibleTexts()).toContain('⏸ No runner: Nova’s heartbeat ticks, but 2 jobs wait for a Claude Code tab to run them.');
  expect(runnerless.tap('Restart')?.params?.initial_input).toBe('claude "/heartbeat"\r');
  runnerless.tap('Heartbeats');
  expect(runnerless.visibleTexts(), 'the shelf leaves the heartbeat’s health to the home card').not.toContain('Restart');
  const live = home(withHeartbeat({ health: 'live' }, NOVA_ENTRY.heartbeat));
  expect(live.visibleTexts(), 'a live home offers no restart').not.toContain('Restart');
});

run('a gone tab always offers Restart, a closed one having let go at once, and says when a killed one lets go', () => {
  const gone = (beatAgoSeconds: number) =>
    mount(
      installed({
        [NOVA_HOME]: withHeartbeat(
          { health: 'live', beatAt: new Date((NOW - beatAgoSeconds) * 1000).toISOString() },
          { surfaceId: 'closed-surface', workspaceId: 'w-nova' }
        )
      }),
      CMUX_DATA
    ).visibleTexts();
  const fresh = gone(60);
  expect(fresh).toContain('Restart');
  expect(fresh.some((text) => /^💔 Nova’s heartbeat tab is gone\. Restart now, or at .+ if it was killed rather than closed\.$/.test(text))).toBe(true);
  const late = gone(4 * 60);
  expect(late, 'a killed tab has let go by now').toContain('Restart');
  expect(late).toContain('💔 Nova’s heartbeat tab is gone, so its jobs don’t run on their own.');
});

run('the home card says what a live heartbeat runs, and a runner outside cmux has no tab to go to', () => {
  const running = withHeartbeat(
    {
      health: 'live',
      running: [{ job: 'support-queue', startedAt: new Date((NOW - 4 * 60) * 1000).toISOString(), deadlineAt: new Date((NOW + 41 * 60) * 1000).toISOString() }]
    },
    NOVA_ENTRY.heartbeat
  );
  const sidebar = mount(installed({ [NOVA_HOME]: running }), CMUX_DATA);
  expect(sidebar.visibleTexts().some((text) => text.startsWith('support-queue running 4m'))).toBe(true);
  const outside = mount(installed({ [NOVA_HOME]: withHeartbeat({ health: 'live', running: [], next: [] }) }), CMUX_DATA);
  const before = outside.actions.length;
  outside.tap(`${NOVA_ENTRY.emoji} Nova`);
  expect(outside.actions.length, 'nothing to bring forward').toBe(before);
  expect(outside.visibleTexts()).toContain('nothing running');
});

run("an open runner tab never makes a heartbeat live: turned off reads off, and runnerless reads runnerless", () => {
  const home = (entry: HomeEntry) => mount(installed({ [NOVA_HOME]: entry }), CMUX_DATA);
  const off = home(withHeartbeat({ health: 'off' }, NOVA_ENTRY.heartbeat));
  expect(off.visibleTexts()).toContain('No home yet: start the heartbeat and its tab becomes Nova’s home, where its jobs run.');
  expect(off.visibleTexts()).toContain('Start heartbeat');
  expect(off.propsOf('Start heartbeat')?.background, 'the grey of the card it sits on').toBe('#8E8E931f');
  const runnerless = home(withHeartbeat({ health: 'no-runner', waiting: ['brain'] }, NOVA_ENTRY.heartbeat));
  expect(runnerless.visibleTexts()).toContain('⏸ No runner: Nova’s heartbeat ticks, but 1 job waits for a Claude Code tab to run it.');
});

run('with no proposals, INBOX still shows for the home card, which offers the heartbeat', () => {
  const texts = mount(installed({ [SCOUT_HOME]: { ...SCOUT_ENTRY, proposals: [] } }), CMUX_DATA).visibleTexts();
  expect(texts.slice(texts.indexOf('INBOX'), texts.indexOf('INBOX') + 3)).toEqual(['INBOX', '0', `${SCOUT_ENTRY.emoji} Scout`]);
  expect(texts).toContain('Start heartbeat');
});

run('in a workspace no agent owns, every joined agent’s messages share the section newest first', () => {
  const sidebar = mount(installed({ [SCOUT_HOME]: SCOUT_ENTRY, [NOVA_HOME]: NOVA_ENTRY }), selecting('w-other'));
  sidebar.tap('INBOX');
  const texts = sidebar.visibleTexts();
  const titles = [
    'Audit the dark mode colours',
    'Reply to the supplier',
    'Reproduce the rounding bug'
  ];
  expect(
    texts.filter((text) => titles.includes(text)),
    'a home with no runner still acts, so its proposal sorts with Nova’s'
  ).toEqual(titles);
  expect(
    texts.filter((text) => text === `${SCOUT_ENTRY.emoji} Scout`),
    'the kind leads the badges; only the agent’s home card names it'
  ).toHaveLength(1);
});

run('an entry from an older plugin adds nothing to INBOX', () => {
  const texts = mount(installed({ [NOVA_HOME]: { ...NOVA_ENTRY, schema: 7 } }), CMUX_DATA).visibleTexts();
  expect(texts).not.toContain('INBOX');
  expect(texts).toContain('NEEDS YOU');
});

run('Sessions opens the dashboard and the roadmap as full tabs', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  expect(sidebar.tap('Dashboard')).toEqual({
    kind: 'cmux',
    method: 'browser.tab.new',
    params: { url: `${NOVA_ENTRY.dashboard}#today` }
  });
  expect(sidebar.tap('Roadmap')?.params).toEqual({ url: NOVA_ENTRY.roadmap ?? '' });
});

const between = (texts: string[], from: string, to: string) => texts.slice(texts.indexOf(from), texts.indexOf(to));

run('a task row in the Tasks card lets its project pill truncate, so its fixed-width line never widens the page', () => {
  const sidebar = onProjects();
  sidebar.tap('Tasks');
  const props = sidebar.propsOf('acme-app');
  expect(props).toMatchObject({ lineLimit: 1, truncation: 'tail' });
  expect(props?.fixedSize, 'a fixed pill is what widened the page').toBeUndefined();
});

const SUMMARY = 'Checkout fixes lead this week: a total bug due tomorrow and an overdue invoice export. Launch waits on both.';

run('the Tasks card leads with every live task counted, what they add up to and what is due, folded', () => {
  const texts = onProjects().visibleTexts();
  expect(
    between(texts, 'Tasks', 'AT WORK'),
    'title, 1 active, 1 blocked, 3 open, the summary, then the due tallies'
  ).toEqual([
    'Tasks',
    '1',
    '1',
    '3',
    SUMMARY,
    '1 overdue',
    '1 due this week'
  ]);
});

run('the Tasks card opens into the agenda: in flight, then by due date, leaving undated tasks to the counts', () => {
  const sidebar = onProjects();
  sidebar.tap('Tasks');
  const titles = between(sidebar.visibleTexts(), 'IN FLIGHT', 'AT WORK').filter(
    (text) => /^[A-Z ]+$/.test(text) || text.includes(' the ')
  );
  expect(titles).toEqual([
    'IN FLIGHT',
    'Ship the invoice export',
    'THIS WEEK',
    'Fix the checkout total',
    'THIS MONTH',
    'Write the release notes'
  ]);
});

run('a task beside other projects’ tasks names its project after its due words', () => {
  const sidebar = onProjects();
  sidebar.tap('Tasks');
  expect(between(sidebar.visibleTexts(), 'Ship the invoice export', 'THIS WEEK')).toEqual([
    'Ship the invoice export',
    'ac-101',
    'P1',
    'overdue 2d',
    'acme-app',
    '3'
  ]);
});

run('projects are grouped at work, blocked and quiet, each card with its counts and the task it needs next', () => {
  const texts = onProjects().visibleTexts();
  const outline = texts.filter((text) =>
    ['AT WORK', 'BLOCKED', 'QUIET', 'acme-app', 'garden-shop', 'blog'].includes(text)
  );
  expect(outline).toEqual(['AT WORK', 'acme-app', 'BLOCKED', 'garden-shop', 'QUIET', 'blog']);
  expect(texts.slice(texts.indexOf('QUIET'))).toEqual(['QUIET', '1', 'blog']);
  expect(between(texts, 'acme-app', 'BLOCKED'), 'name, 1 active, 2 open, then the next task').toEqual([
    'acme-app',
    '1',
    '2',
    'Fix the checkout total'
  ]);
});

run('each state group folds away and back on its own', () => {
  const sidebar = onProjects();
  sidebar.tap('AT WORK');
  expect(sidebar.visibleTexts()).not.toContain('acme-app');
  expect(sidebar.visibleTexts()).toContain('garden-shop');
  sidebar.tap('AT WORK');
  expect(sidebar.visibleTexts()).toContain('acme-app');
});

run('the folded Tasks card carries the summary on up to three lines, and an entry without one shows none', () => {
  const sidebar = onProjects();
  expect(sidebar.visibleTexts().join(' ')).not.toContain('TASKS AT A GLANCE');
  expect(sidebar.propsOf(SUMMARY), 'however long the summary, it stops at three lines').toMatchObject({
    lineLimit: 3,
    truncation: 'tail'
  });
  sidebar.tap('Tasks');
  expect(sidebar.visibleTexts(), 'the open card shows its agenda instead').not.toContain(SUMMARY);
  expect(onProjects({ [NOVA_HOME]: { ...NOVA_ENTRY, tasksSummary: null } }).visibleTexts()).not.toContain(SUMMARY);
});

run('the search lists the tasks whose title or id has every word, in place of the cards', () => {
  const sidebar = onProjects();
  sidebar.type('the CHECKOUT');
  const texts = sidebar.visibleTexts();
  expect(texts.filter((text) => text.includes(' the '))).toEqual(['Fix the checkout total']);
  expect(texts).not.toContain('AT WORK');
  sidebar.type('gs-20');
  expect(sidebar.visibleTexts().filter((text) => text.includes(' the '))).toEqual([
    'Wait on the supplier price list',
    'Photograph the spring range'
  ]);
  sidebar.type('nothing like this');
  expect(sidebar.visibleTexts()).toContain('No matching tasks.');
  sidebar.type('');
  expect(sidebar.visibleTexts()).toContain('AT WORK');
});

run('a card opens into its roadmap, its dashboard, its pins, then its tasks with id, priority, due words and comments', () => {
  const sidebar = onProjects();
  sidebar.tap('acme-app');
  const texts = sidebar.visibleTexts();
  expect(between(texts, 'acme-app', 'BLOCKED').slice(3)).toEqual([
    '🗺️',
    'Roadmap',
    '📊',
    'Dashboard',
    '✅',
    'Launch checklist',
    '📊',
    'Pricing page',
    'Fix the checkout total',
    'ac-102',
    'P0',
    'due tomorrow',
    'Ship the invoice export',
    'ac-101',
    'P1',
    'overdue 2d',
    '3',
    'Write the release notes',
    'ac-103',
    'P2',
    'due in 22d'
  ]);
  expect(sidebar.tap('Fix the checkout total')).toEqual({
    kind: 'cmux',
    method: 'file.open',
    params: { path: join(NOVA_HOME, 'projects', 'acme-app', 'tasks', 'ac-102.md') }
  });
  expect(sidebar.tap('Launch checklist')).toEqual({
    kind: 'cmux',
    method: 'file.open',
    params: { path: join(NOVA_HOME, 'projects', 'acme-app', 'launch-checklist.md') }
  });
  expect(sidebar.tap('Pricing page')).toEqual({
    kind: 'cmux',
    method: 'browser.tab.new',
    params: { url: pathToFileURL(join(NOVA_HOME, 'reports', 'plans', 'pricing.html')).href }
  });
  expect(sidebar.tap('Dashboard')).toEqual({
    kind: 'cmux',
    method: 'browser.tab.new',
    params: { url: pathToFileURL(join(NOVA_HOME, 'projects', 'acme-app', 'dashboard.html')).href }
  });
  expect(sidebar.tap('Roadmap'), 'the project’s roadmap, not the home’s').toEqual({
    kind: 'cmux',
    method: 'browser.tab.new',
    params: { url: pathToFileURL(join(NOVA_HOME, 'projects', 'acme-app', 'roadmap.html')).href }
  });
});

run('a project card’s folder button opens its folder in Finder and leaves the card folded', () => {
  const sidebar = onProjects();
  expect(sidebar.tap('Open acme-app in Finder')).toEqual({ kind: 'openURL', url: NOVA_ENTRY.projects[0]?.folder });
  expect(sidebar.visibleTexts()).not.toContain('Launch checklist');
  const older = { ...NOVA_ENTRY, projects: NOVA_ENTRY.projects.map(({ folder, ...card }) => card) };
  expect(() => onProjects({ [NOVA_HOME]: older }).tap('Open acme-app in Finder'), 'an older entry').toThrow();
});

run('the selected workspace picks the agent every tab shows, with no chips to pick another', () => {
  const both = { [NOVA_HOME]: NOVA_ENTRY, [SCOUT_HOME]: SCOUT_ENTRY };
  const onScout = mount(installed(both), selecting('w-code'));
  onScout.tap('Projects');
  expect(onScout.visibleTexts()).toContain('No projects yet.');
  expect(onScout.visibleTexts()).not.toContain('🦉 Nova');
  const onNova = mount(installed(both), selecting('w-nova'));
  onNova.tap('Projects');
  expect(onNova.visibleTexts()).toContain('acme-app');
  expect(onNova.visibleTexts()).not.toContain('🐢 Scout');
});

run('an entry from an older plugin asks for its agent to be updated', () => {
  const texts = onProjects({ [NOVA_HOME]: { ...NOVA_ENTRY, schema: 1 } }).visibleTexts();
  expect(texts).toContain('🦉 Nova needs its agent updated to show here.');
  expect(texts).not.toContain('acme-app');
});

run('the preview draws invented homes and sessions on its own, and its taps go nowhere', () => {
  const preview = mount(previewText({ version: '1.1.0', bundle: readFileSync(DIST, 'utf8') }));
  expect(preview.visibleTexts()).toContain('Support sweep');
  expect(preview.tap('Dashboard')).toBeUndefined();
  preview.tap('Projects');
  expect(preview.visibleTexts()).toContain('acme-app');
});

run('two pins with the same title both show, each opening its own file', () => {
  const [first, ...rest] = NOVA_ENTRY.projects;
  if (!first) {
    throw new Error('the fixture has projects');
  }
  const twins = {
    ...first,
    pins: [
      { title: 'Notes', icon: '📝', target: { kind: 'file' as const, path: join(NOVA_HOME, 'a.md') } },
      { title: 'Notes', icon: '📝', target: { kind: 'file' as const, path: join(NOVA_HOME, 'b.md') } }
    ]
  };
  const sidebar = onProjects({ [NOVA_HOME]: { ...NOVA_ENTRY, projects: [twins, ...rest] } });
  sidebar.tap(first.slug);
  expect(sidebar.visibleTexts().filter((text) => text === 'Notes')).toHaveLength(2);
});

const onReports = (homes?: Record<string, HomeEntry>) => {
  const sidebar = onProjects(homes);
  sidebar.tap('Reports');
  return sidebar;
};

run('Reports lists the pins, then the newest reports by day, worded against the sidebar’s day', () => {
  const texts = onReports().visibleTexts();
  const cards = ['Pinned', 'Today', 'Yesterday', 'Mon 2 Nov'];
  expect(texts.filter((text) => cards.includes(text))).toEqual(cards);
  const titles = [
    'Support playbook',
    'Morning brief — Mon 9 Nov',
    'Checkpoints — 4 sessions',
    'Evening wrap — Sun 8 Nov'
  ];
  expect(
    texts.filter((text) => titles.includes(text)),
    'pins first, then today and yesterday, newest first'
  ).toEqual(titles);
  expect(texts, 'earlier days start folded').not.toContain('Pricing page plan');
  expect(texts).toEqual(
    expect.arrayContaining(['Launch checklist', 'Pricing page', 'acme-app', 'briefing', '8:30 AM', 'findings', 'clean'])
  );
  expect(texts).not.toContain('AT WORK');
});

run('a report opens as a full tab', () => {
  expect(onReports().tap('Morning brief — Mon 9 Nov')).toEqual({
    kind: 'cmux',
    method: 'file.open',
    params: { path: join(NOVA_HOME, 'reports', 'briefings', '2026-11-09-0830-morning.md') }
  });
});

run('the Sessions search row ends with the agent’s dashboard, roadmap and folder, and no other tab has them', () => {
  const sidebar = mount(installed(), CMUX_DATA);
  expect(sidebar.tap('Dashboard')?.params).toEqual({ url: `${NOVA_ENTRY.dashboard}#today` });
  expect(sidebar.tap('Roadmap')?.params).toEqual({ url: pathToFileURL(join(NOVA_HOME, 'roadmap.html')).href });
  expect(sidebar.tap('Open in Finder'), 'the home').toEqual({ kind: 'openURL', url: NOVA_ENTRY.folder });
  ['Projects', 'Reports', 'Recent'].forEach((tab) => {
    sidebar.tap(tab);
    expect(() => sidebar.tap('Dashboard'), tab).toThrow();
    expect(() => sidebar.tap('Open in Finder'), tab).toThrow();
  });
});

run('the report search matches titles and kinds, folded days included', () => {
  const sidebar = onReports();
  sidebar.type('briefing');
  expect(sidebar.visibleTexts().filter((text) => text.includes('—'))).toEqual([
    'Morning brief — Mon 9 Nov',
    'Evening wrap — Sun 8 Nov'
  ]);
  expect(sidebar.visibleTexts()).not.toContain('Pinned');
  sidebar.type('nothing like this');
  expect(sidebar.visibleTexts()).toContain('No matching reports.');
});

run('reports past the entry’s limit point to the dashboard', () => {
  const sidebar = onReports({ [NOVA_HOME]: { ...NOVA_ENTRY, olderReports: 3 } });
  expect(sidebar.tap('3 older reports are on the dashboard.')?.params).toEqual({
    url: `${NOVA_ENTRY.dashboard}#reports`
  });
});

const onRecent = (homes?: Record<string, HomeEntry>) => {
  const sidebar = onProjects(homes);
  sidebar.tap('Recent');
  return sidebar;
};

run('Recent lists the files changed lately by day, titled from the work model, with their kind and project', () => {
  const texts = onRecent().visibleTexts();
  const cards = ['Today', 'Yesterday', 'Tue 3 Nov'];
  expect(texts.filter((text) => cards.includes(text))).toEqual(cards);
  const titles = ['Ship the invoice export', 'Morning brief — Mon 9 Nov', 'Acme roadmap', 'Profile'];
  expect(texts.filter((text) => titles.includes(text)), 'newest first').toEqual(titles);
  expect(texts, 'earlier days start folded').not.toContain('Memory');
  expect(texts).toEqual(expect.arrayContaining(['task', 'briefing', 'roadmap', 'knowledge', 'acme-app', '9:40 AM']));
});

run('a recent file opens as a full tab', () => {
  const sidebar = onRecent();
  expect(sidebar.tap('Acme roadmap')?.params).toEqual({
    url: pathToFileURL(join(NOVA_HOME, 'projects', 'acme-app', 'roadmap.html')).href
  });
  expect(sidebar.tap('Ship the invoice export')).toEqual({
    kind: 'cmux',
    method: 'file.open',
    params: { path: join(NOVA_HOME, 'projects', 'acme-app', 'tasks', 'ac-101.md') }
  });
});

run('the recent search matches titles, kinds and projects, folded days included', () => {
  const sidebar = onRecent();
  sidebar.type('memory');
  expect(sidebar.visibleTexts()).toContain('Memory');
  expect(sidebar.visibleTexts()).not.toContain('Profile');
  sidebar.type('acme-app');
  expect(sidebar.visibleTexts()).toEqual(expect.arrayContaining(['Ship the invoice export', 'Acme roadmap']));
  expect(sidebar.visibleTexts()).not.toContain('Profile');
  sidebar.type('nothing like this');
  expect(sidebar.visibleTexts()).toContain('No matching files.');
});

run('Recent says when nothing changed, and asks an older agent for an update', () => {
  expect(onRecent({ [NOVA_HOME]: { ...NOVA_ENTRY, recent: [] } }).visibleTexts()).toContain(
    'Nothing changed in the last 30 days.'
  );
  const { recent: _left, ...older } = NOVA_ENTRY;
  expect(onRecent({ [NOVA_HOME]: older }).visibleTexts()).toContain('Update Nova to see its recent files.');
});

run('every report group folds and opens on its own, and times read in twelve hours', () => {
  const sidebar = onReports();
  sidebar.tap('Mon 2 Nov');
  expect(sidebar.visibleTexts()).toEqual(expect.arrayContaining(['8:30 AM', '7:10 AM', '9:00 PM', '2:20 PM']));
  sidebar.tap('Today');
  expect(sidebar.visibleTexts()).not.toContain('Morning brief — Mon 9 Nov');
  expect(sidebar.visibleTexts()).toContain('Evening wrap — Sun 8 Nov');
  sidebar.tap('Today');
  expect(sidebar.visibleTexts()).toContain('Morning brief — Mon 9 Nov');
  sidebar.tap('Pinned');
  expect(sidebar.visibleTexts()).not.toContain('Support playbook');
  expect(sidebar.visibleTexts()).toContain('Pinned');
});

const onGoals = (homes?: Record<string, HomeEntry>) => {
  const sidebar = onProjects(homes);
  sidebar.tap('Goals');
  return sidebar;
};

run('Goals leads with the year’s theme, then today, this week, this month and this year', () => {
  const texts = onGoals().visibleTexts();
  expect(texts.slice(0, texts.indexOf('Today')).slice(-2)).toEqual(['2026 THEME', 'Make the shop run itself']);
  const cards = ['Today', 'This week', 'This month', 'This year'];
  expect(texts.filter((text) => cards.includes(text))).toEqual(cards);
});

run('a goal reads as its number and project, its headline, what counts as done, and the block’s notes', () => {
  const texts = onGoals().visibleTexts();
  expect(between(texts, 'This week', 'This month')).toEqual([
    'This week',
    '2',
    'Set for the week of 2 Nov · ask Nova: goals week',
    '1',
    'acme-app',
    "The invoice export in customers' hands (ac-101)",
    'DONE WHEN',
    'exported files open in the accounting tool for two customers',
    '2',
    'garden-shop',
    'The spring range photographed (gs-202)',
    'DONE WHEN',
    'every product has three photos',
    'Set Monday for a full week.'
  ]);
  expect(between(texts, 'This month', 'This year')).toEqual(
    expect.arrayContaining([
      'November 2026',
      "Acme's invoices go out on their own",
      'added 11-05: the release notes ride along'
    ])
  );
});

run('this year starts folded and opens to every quarter, the scored ones included', () => {
  const sidebar = onGoals();
  expect(sidebar.visibleTexts()).not.toContain('🧾 Invoices without hands');
  sidebar.tap('This year');
  expect(sidebar.visibleTexts()).toEqual(
    expect.arrayContaining(['Q3', '✅', '🧾 Checkout rebuilt: the old flow is gone', 'Q4', '🧾 Invoices without hands'])
  );
});

run('yesterday’s daily goals leave today empty, with the command that sets them', () => {
  const blocks = NOVA_ENTRY.goals.blocks.map((block) =>
    block.horizon === 'day' ? { ...block, date: '2026-11-08' } : block
  );
  const texts = onGoals({ [NOVA_HOME]: { ...NOVA_ENTRY, goals: { ...NOVA_ENTRY.goals, blocks } } }).visibleTexts();
  expect(between(texts, 'Today', 'This week')).toEqual([
    'Today',
    '0',
    'No goals set for today.',
    'Ask Nova: goals day'
  ]);
});

run('Goals keeps the Projects search row, and its switch goes back to the projects', () => {
  const sidebar = onGoals();
  expect(sidebar.visibleTexts()).not.toContain('AT WORK');
  sidebar.tap('Projects');
  expect(sidebar.visibleTexts()).toContain('AT WORK');
  expect(sidebar.visibleTexts()).not.toContain('2026 THEME');
});

run('the Discuss icon on a task or a goal opens a session about it, and the task row still opens its file', () => {
  const sidebar = onProjects();
  sidebar.tap('acme-app');
  const discussed = sidebar.tap('Discuss with Nova');
  expect(discussed).toMatchObject({
    method: 'surface.create',
    params: { workspace_id: 'w-nova', working_directory: NOVA_HOME, focus: 'true' }
  });
  const lastTask = between(sidebar.visibleTexts(), 'acme-app', 'BLOCKED')
    .filter((text) => /^ac-\d{3}$/.test(text))
    .at(-1);
  expect(discussed?.params?.initial_input).toBe(`claude "/agentlayer:discuss task:${lastTask}"\r`);
  expect(sidebar.tap('Fix the checkout total')?.method).toBe('file.open');
  expect(onGoals().tap('Discuss with Nova')?.params?.initial_input, 'the last goal shown: this month, the second').toBe(
    'claude "/agentlayer:discuss goal:month:2"\r'
  );
});

run("a message with no fitting workspace starts in the focused one, and Discuss in the agent's own", () => {
  const both = { [NOVA_HOME]: NOVA_ENTRY, [SCOUT_HOME]: SCOUT_ENTRY };
  const fromElsewhere = mount(installed({ ...both, [NOVA_HOME]: CONSOLED }), withConsoleTab(selecting('w-other')));
  fromElsewhere.tap('INBOX');
  fromElsewhere.tap('Reply to the supplier');
  expect(fromElsewhere.tap('Start')?.params?.text, 'Downloads is focused and no agent’s').toBe(
    'messages decide start p-a1 --workspace=w-other\n'
  );
  const discussing = onProjects(both);
  discussing.tap('acme-app');
  discussing.tap('Discuss with Nova');
  expect(discussing.actions.slice(-2).map(({ method, params }) => [method, params?.workspace_id])).toEqual([
    ['workspace.select', 'w-nova'],
    ['surface.create', 'w-nova']
  ]);
});

run("INBOX shows the selected workspace's agent only, and every agent where no agent can be told", () => {
  const both = { [NOVA_HOME]: NOVA_ENTRY, [SCOUT_HOME]: SCOUT_ENTRY };
  const shows = (workspace: string) => {
    const sidebar = mount(installed(both), selecting(workspace));
    sidebar.tap('INBOX');
    const texts = sidebar.visibleTexts();
    return ['Reply to the supplier', 'Audit the dark mode colours'].filter((title) => texts.includes(title));
  };
  expect(shows('w-nova'), "Nova's own folder").toEqual(['Reply to the supplier']);
  expect(shows('w-code'), "a code folder whose newest session is Scout's").toEqual(['Audit the dark mode colours']);
  expect(shows('w-other'), 'Downloads, no agent').toEqual(['Reply to the supplier', 'Audit the dark mode colours']);
});

run('a note and the proposals share INBOX, newest first, with the same three buttons; it stays folded when one arrives', () => {
  const note: Note = {
    id: 'n-1',
    at: nowISO(new Date()),
    source: 'site:pricing',
    lens: 'public-drift',
    title: 'The pricing page still shows last year',
    body: 'The page lists the old plans.',
    sources: ['https://example.com/pricing'],
    next: 'Update the pricing table.',
    state: 'waiting',
    decidedAt: '',
    laterUntil: '',
    folder: '',
    workspace: ''
  };
  const notes: NoteLedger = { notes: [note] };
  const sidebar = mount(installed({ [NOVA_HOME]: { ...homeEntry(NOVA_HOME, NOVA, { ...NOVA_STATE, notes }), console: CONSOLE } }), withConsoleTab());
  expect(sidebar.visibleTexts(), 'folded, even with a fresh note').not.toContain(note.title);
  sidebar.tap('INBOX');
  const texts = sidebar.visibleTexts();
  expect(texts.indexOf(note.title), 'newest first').toBeLessThan(texts.indexOf('Reply to the supplier'));
  sidebar.tap(note.title);
  expect(sidebar.tap('Later')?.params?.text).toBe('messages decide later n-1\n');
  expect(sidebar.tap('Dismiss')?.params?.text).toBe('messages decide dismiss n-1\n');
  expect(sidebar.tap('Start')?.params?.text, "a note with no prompt starts too, in Nova's own workspace").toBe(
    'messages decide start n-1 --workspace=w-nova\n'
  );
  const decided = (changes: Partial<Note>) =>
    homeEntry(NOVA_HOME, NOVA, { ...NOVA_STATE, notes: { notes: [{ ...note, ...changes }] } }).notes;
  expect(decided({ state: 'dismissed' }), 'a dismissed note leaves').toEqual([]);
  expect(decided({ state: 'started' }), 'a started one too').toEqual([]);
  const putOff = mount(
    installed({ [NOVA_HOME]: homeEntry(NOVA_HOME, NOVA, { ...NOVA_STATE, notes: { notes: [{ ...note, laterUntil: '2999-01-01T08:00:00+08:00' }] } }) }),
    CMUX_DATA
  );
  putOff.tap('INBOX');
  expect(putOff.visibleTexts(), 'put off until a time still to come').not.toContain(note.title);
});

run('a preview can open on any page, while the installed sidebar opens on Sessions', () => {
  const own = { version: '1.1.0', bundle: readFileSync(DIST, 'utf8') };
  const opened = mount(previewText(own, { tab: 'projects', goals: true }), CMUX_DATA).visibleTexts();
  expect(opened).toEqual(expect.arrayContaining(['This week', 'This month']));
  expect(mount(installed(), CMUX_DATA).visibleTexts()[0]).toBe('Manager');
});

run('a preview can open with the Tasks card and a project already unfolded', () => {
  const own = { version: '1.1.0', bundle: readFileSync(DIST, 'utf8') };
  const page = { tab: 'projects' } as const;
  const folded = mount(previewText(own, page)).visibleTexts();
  const unfolded = mount(previewText(own, { ...page, expanded: ['tasks', 'support-desk'] })).visibleTexts();
  expect(folded).not.toContain('IN FLIGHT');
  expect(folded).not.toContain('Publish the refunds FAQ');
  expect(unfolded).toEqual(expect.arrayContaining(['IN FLIGHT', 'Publish the refunds FAQ']));
});

run('a live runner cmux doesn’t show reads Live on the home card, with nothing to start', () => {
  const outside = { ...NOVA_ENTRY, heartbeat: null, heartbeatState: { ...NOVA_ENTRY.heartbeatState, health: 'live' as const } };
  const texts = mount(installed({ [NOVA_HOME]: outside }), CMUX_DATA).visibleTexts();
  expect(texts).toEqual(expect.arrayContaining([`${NOVA_ENTRY.emoji} Nova`, 'Live']));
  expect(texts).not.toContain('Start heartbeat');
});

run('with no runner and nothing waiting, the home card says work waits for a tab, in one grammatical line', () => {
  const sidebar = mount(installed({ [NOVA_HOME]: withHeartbeat({ health: 'no-runner', waiting: [] }) }), CMUX_DATA);
  expect(sidebar.visibleTexts()).toContain(
    '⏸ No runner: Nova’s heartbeat ticks, but work that needs a model waits for a Claude Code tab to run it.'
  );
});

run('the home card shows the newest action under its status while it is fresh', () => {
  const at = new Date(NOW * 1000 - 60_000).toISOString();
  const paused = { at, verb: 'pause', target: 'support-queue', status: 'applied' as const, line: 'Paused · Keep the support queue moving' };
  const sidebar = mount(installed({ [NOVA_HOME]: { ...NOVA_ENTRY, activity: [paused] } }), CMUX_DATA);
  expect(sidebar.visibleTexts()).toContain('✓ Paused · Keep the support queue moving');
});

run('a failed job offers Clear in Pause’s place, so its row stays three buttons wide, run through the console', () => {
  const failed: HomeEntry = {
    ...CONSOLED,
    responsibilities: (CONSOLED.responsibilities ?? []).map((item) =>
      item.name === 'support-queue' ? { ...item, group: 'error', line: 'the runner stopped mid-run' } : item
    )
  };
  const sidebar = mount(installed({ [NOVA_HOME]: failed }), withConsoleTab());
  sidebar.tap('Heartbeats');
  const texts = sidebar.visibleTexts();
  const clear = texts.indexOf('Clear');
  expect(texts.slice(clear - 2, clear + 1)).toEqual(['Take a look', 'Run now', 'Clear']);
  expect(texts[clear + 1], 'four buttons widened the panel').not.toBe('Pause');
  expect(sidebar.tap('Clear')?.params).toMatchObject({ surface_id: CONSOLE.surfaceId, text: 'responsibility clear support-queue --exact\n' });
});
