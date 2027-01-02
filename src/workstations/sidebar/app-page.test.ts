import { describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { FOLDERS } from '@/config';
import { buildWork } from '@/work/build';
import { sidebarEntry } from './entry';
import { sidebarPageFor } from './page';

interface Answer {
  status: string;
  line: string;
}

// The page as the Mac app shows it: the plugin's own file, a handler for clicks, and the data handed in as values.
const inApp = (answer: Answer | Promise<Answer>, isSeen = true) => {
  const lines: (string | { line: string; home: string })[] = [];
  const dom = new JSDOM(sidebarPageFor(FOLDERS.HOME), {
    url: 'file:///Users/ada/Agents/Ada/dashboard.sidebar.html',
    runScripts: 'dangerously',
    pretendToBeVisual: isSeen,
    beforeParse: (window) => {
      Object.assign(window, {
        webkit: { messageHandlers: { oppi: { postMessage: async (line: string | { line: string; home: string }) => (lines.push(line), answer) } } }
      });
    }
  });
  const show = (entry: object, heartbeat: object | null = null): number => dom.window.agentPanel.show(entry, heartbeat);
  const showAll = (agents: object[]): number => dom.window.agentPanel.showAll(agents);
  const come = (isHidden: boolean): void => {
    Object.defineProperty(dom.window.document, 'hidden', { value: isHidden, configurable: true });
    dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  };
  const press = async (label: string): Promise<void> => {
    const buttons = [...dom.window.document.querySelectorAll('button')];
    buttons.find((button) => button.textContent === label)?.click();
    await Bun.sleep(0);
  };
  return { lines, show, showAll, press, come, window: dom.window, document: dom.window.document };
};

const at = new Date().toISOString();
const job = { name: 'ai-news', title: 'AI news', group: 'active', owns: 'x', line: '', schedule: '', isHeartbeatJob: false, isPaused: false };
const entry = (more: object = {}) => ({
  ...sidebarEntry('/Users/ada/Agents/Ada', buildWork()),
  proposals: ['p-1', 'p-2'].map((id) => ({ id, title: `Reply ${id}`, trigger: '', detail: '', reach: '', estimate: '', due: '', at })),
  responsibilities: [job],
  ...more
});

test('draws what it is handed, answers with the Inbox total, and loads no file of the home', () => {
  const page = inApp({ status: 'applied', line: '' });
  expect(page.show(entry())).toBe(2);
  expect(page.document.querySelector('#inbox .total')?.textContent).toBe('2');
  const later = new Date(Date.now() + 86_400_000).toISOString();
  expect(page.show(entry({ proposals: [{ ...entry().proposals[0], laterUntil: later }] })), 'one put off until later').toBe(0);
  expect(page.document.querySelectorAll('script[src]')).toHaveLength(0);
});

test('by type, the inbox stacks cards under their job’s category, and the choice outlives new data', () => {
  const page = inApp({ status: 'applied', line: '' });
  const [base] = entry().proposals;
  const card = (id: string, responsibility: string, minutesAgo: number) =>
    ({ ...base, id, title: id, responsibility, at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
  const jobs = [['pr-reviews', 'engineering'], ['worktrees', 'engineering'], ['tasks', 'planning'], ['stuck', 'planning', 'error'], ['own-job', '']]
    .map(([name, category, group = 'active']) => ({ ...job, name, title: name, category, group }));
  const proposals = [
    card('review-1', 'pr-reviews', 1), card('tidy', 'worktrees', 2), card('review-2', 'pr-reviews', 3), card('reply', 'tasks', 4),
    card('merge', 'brain', 5), card('left-over', '', 6), card('mine', 'own-job', 7), card('of-the-failed-job', 'stuck', 8)
  ];
  const notes = [{ id: 'n-1', title: 'a note', body: '', next: '', sources: [], at, laterUntil: '' }];
  const shown = () => [...page.document.querySelectorAll('#inbox .bundle')].map((stack) =>
    [stack.getAttribute('aria-label'), ...[...stack.querySelectorAll('.notice-text b')].map((title) => title.textContent)]);
  const click = (label: string) => page.document.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click();

  const total = page.show(entry({ proposals, notes, responsibilities: jobs }));
  expect(shown()).toEqual([['Needs you', 'stuck'], ['Proposals', 'review-1'], ['Notes', 'a note']]);
  click('By type');
  click('Show 3 Engineering');
  const byType = [
    ['Needs you', 'stuck'], ['Brain', 'merge'], ['Engineering', 'review-1', 'review-2', 'tidy'], ['Own job', 'mine'],
    ['Planning', 'reply'], ['From sessions', 'left-over'], ['Notes', 'a note']
  ];
  expect(shown()).toEqual(byType);
  expect(byType.flatMap(([, ...titles]) => titles), 'every card in one stack').toHaveLength(total);
  page.show(entry({ proposals: proposals.filter(({ id }) => id !== 'review-1'), notes, responsibilities: jobs }));
  expect(shown()[2]).toEqual(['Engineering', 'review-2', 'tidy']);
  click('Latest');
  expect(shown().map(([label]) => label)).toEqual(['Needs you', 'Proposals', 'Notes']);
});

describe('a card that asks', () => {
  const asks = (more: object = {}) => ({
    ...entry().proposals[0],
    id: 'p-q',
    title: 'Did Ada confirm?',
    responsibility: 'ai-news',
    options: [{ label: 'Yes', does: 'Notes it on the task' }, { label: 'I sent it', does: 'Asks again Mon 4 Jan' }],
    pick: 2,
    ...more
  });
  const open = (page: ReturnType<typeof inApp>): HTMLElement | null => {
    const row = page.document.querySelector<HTMLDetailsElement>('#bundle-questions .mail-row');
    if (row) {
      row.open = true;
    }
    return row;
  };

  test('leads the inbox, offers its answers in order with what each does, and has no Start', () => {
    const page = inApp({ status: 'applied', line: '' });
    page.show(entry({ proposals: [...entry().proposals, asks()] }));
    expect([...page.document.querySelectorAll('#inbox .bundle')].map((stack) => stack.id)).toEqual(['bundle-questions', 'bundle-proposals']);
    const row = open(page);
    expect([...(row?.querySelectorAll('.answer') ?? [])].map((button) => button.textContent)).toEqual(['1YesNotes it on the task', '2I sent itAsks again Mon 4 Jan']);
    expect(row?.querySelector('.answer.main')?.textContent).toContain('I sent it');
    expect([...(row?.querySelectorAll('.actions button') ?? [])].map((button) => button.textContent)).toEqual(['Later', 'Dismiss']);
  });

  test('a press, or its number, sends the answer once', async () => {
    const page = inApp({ status: 'applied', line: 'Answered.' });
    page.show(entry({ proposals: [asks()] }));
    const row = open(page);
    row?.querySelector<HTMLElement>('.answer')?.click();
    await Bun.sleep(0);
    row?.querySelector('summary')?.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: '2', bubbles: true }));
    await Bun.sleep(0);
    expect(page.lines).toEqual(['messages answer p-q 1', 'messages answer p-q 2']);
  });

  test("the operator's own words outlive new data, take numbers as text, and go out encoded", async () => {
    const page = inApp({ status: 'applied', line: 'Answered.' });
    page.show(entry({ proposals: [asks()] }));
    const field = open(page)?.querySelector<HTMLInputElement>('.words');
    field?.focus();
    if (field) {
      field.value = 'half; 2 left';
    }
    field?.dispatchEvent(new page.window.Event('input', { bubbles: true }));
    field?.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: '1', bubbles: true }));
    expect(page.lines).toEqual([]);
    page.show(entry({ proposals: [asks({ detail: 'New detail.' })] }));
    const after = page.document.querySelector<HTMLInputElement>('.words');
    expect([after?.value, page.document.activeElement === after]).toEqual(['half; 2 left', true]);
    after?.closest('form')?.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
    await Bun.sleep(0);
    expect(page.lines).toEqual(['messages answer p-q text:half%3B%202%20left']);
  });

  test('a draft shows in the card, ready to copy', () => {
    const page = inApp({ status: 'applied', line: '' });
    page.show(entry({ proposals: [asks({ draft: 'reports/drafts/x.md', draftText: 'Hi Ada,\n\nDid it come?' })] }));
    expect(open(page)?.querySelector('.draft')?.textContent).toBe('Hi Ada,\n\nDid it come?Copy');
  });
});

test('the work card opens on what is underway, saying what comes next, and on the tasks when the brain has none', () => {
  const page = inApp({ status: 'applied', line: '' });
  const pressed = () => page.document.querySelector('#work .choices [aria-pressed="true"]')?.textContent;
  page.show(entry({ threads: [{ title: '🚀 Checkout', state: 'Merged.', next: 'Ada reviews.', tasks: [] }] }));
  expect(pressed()).toBe('Underway');
  expect(page.document.querySelector('#work .mail-row summary')?.textContent).toBe('🚀 CheckoutAda reviews.');
  const without = inApp({ status: 'applied', line: '' });
  without.show(entry({ threads: [] }));
  expect(without.document.querySelector('#work .choices [aria-pressed="true"]')?.textContent).toBe('Tasks');
  expect([...without.document.querySelectorAll('#work .choices button')].map((button) => button.textContent)).toEqual(['Tasks', 'Projects', 'Goals']);
});

describe('every agent’s inbox in one page', () => {
  const agents = () => {
    const [base] = entry().proposals;
    const card = (id: string, minutesAgo: number, more: object = {}) =>
      ({ ...base, id, title: id, at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), ...more });
    const ask = { options: [{ label: 'Yes', does: 'x' }, { label: 'No', does: 'x' }], pick: 1 };
    return [
      { home: 'H1', entry: { ...entry(), name: 'Ada', emoji: '🦊', proposals: [card('p-1', 5), card('p-q', 9, ask)] }, heartbeat: null },
      { home: 'H2', entry: { ...entry(), home: '/Users/ada/Agents/Nova', name: 'Nova', emoji: '🦉', proposals: [card('p-1', 1), card('p-2', 7)] }, heartbeat: null }
    ];
  };
  const open = (page: ReturnType<typeof inApp>, label: string) => page.document.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click();

  test('puts the same kinds together, newest first, each under its agent’s name', () => {
    const page = inApp({ status: 'applied', line: '' });
    expect(page.showAll(agents())).toBe(4);
    open(page, 'Show 3 Proposals');
    const rows = [...page.document.querySelectorAll('#bundle-proposals .notice-text')].map((row) => [row.querySelector('.notice-meta span')?.textContent, row.querySelector('b')?.textContent]);
    expect(rows).toEqual([['🦉 Nova · Proposal', 'p-1'], ['🦊 Ada · Proposal', 'p-1'], ['🦉 Nova · Proposal', 'p-2']]);
    expect(page.document.querySelector('#inbox .bundle')?.id).toBe('bundle-questions');
    expect(page.document.querySelector('#recent')).toBeNull();
  });

  test('a failed job keeps its own card with it, as on its agent’s page', () => {
    const page = inApp({ status: 'applied', line: '' });
    const [ada, nova] = agents();
    const [card] = ada?.entry.proposals ?? [];
    const failed = { ...ada, entry: { ...ada?.entry, proposals: [{ ...card, responsibility: 'ai-news' }], responsibilities: [{ ...job, group: 'error', line: 'It broke.' }] } };
    page.showAll([failed, { ...nova, entry: { ...nova?.entry, proposals: [] } }]);
    const row = page.document.querySelector<HTMLDetailsElement>('#bundle-needs .mail-row');
    expect(row?.querySelector('.related')?.textContent).toContain('p-1');
  });

  test('a press says whose it is, even for two cards of one id', async () => {
    const page = inApp({ status: 'applied', line: '' });
    page.showAll(agents());
    open(page, 'Show 3 Proposals');
    const starts = [...page.document.querySelectorAll<HTMLElement>('#bundle-proposals .actions .main')];
    starts[0]?.click();
    starts[1]?.click();
    page.document.querySelector<HTMLElement>('#bundle-questions .answer')?.click();
    await Bun.sleep(0);
    expect(page.lines).toEqual([
      { line: 'messages decide start p-1', home: 'H2' },
      { line: 'messages decide start p-1', home: 'H1' },
      { line: 'messages answer p-q 1', home: 'H1' }
    ]);
  });

  test('copies a draft and opens a source, as an agent’s own page does', async () => {
    const page = inApp({ status: 'applied', line: '' });
    const opened: unknown[] = [];
    page.window.open = (href: unknown) => (opened.push(href), null);
    const [ada, nova] = agents();
    const [card] = ada?.entry.proposals ?? [];
    const note = { id: 'n-1', title: 'n-1', body: '', next: '', at, laterUntil: '', sources: ['https://example.com/a'] };
    page.showAll([{ ...ada, entry: { ...ada?.entry, proposals: [{ ...card, draft: 'reports/drafts/x.md', draftText: 'Dear Ada' }], notes: [note] } }, { ...nova, entry: { ...nova?.entry, proposals: [] } }]);
    page.document.querySelector<HTMLElement>('.draft button')?.click();
    page.document.querySelector<HTMLElement>('button.source')?.click();
    await Bun.sleep(5);
    expect(page.document.querySelector<HTMLTextAreaElement>('#toast textarea')?.value).toBe('Dear Ada');
    expect(opened).toEqual(['https://example.com/a']);
  });

  test('lists every agent’s pressing tasks under its name, and opens each in its own home', async () => {
    const page = inApp({ status: 'applied', line: '' });
    const due = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA');
    const task = (home: string, id: string, title: string, days: number) =>
      ({ id, title, project: 'web', status: 'open', priority: 'P1', due: due(days), path: `${home}/projects/web/tasks/${id}.md` });
    const [ada, nova] = agents();
    page.showAll([
      { ...ada, entry: { ...ada?.entry, tasks: [task('/Users/ada/Agents/Ada', 'aa-001', 'Ship it', 3), task('/Users/ada/Agents/Ada', 'aa-002', 'Later', 5)] } },
      { ...nova, entry: { ...nova?.entry, tasks: [task('/Users/ada/Agents/Nova', 'aa-001', 'Pay it', -1)] } }
    ]);
    const work = page.document.querySelector('#work');
    expect(work?.querySelector('.widget-title')?.textContent).toContain('Across agents1 overdue · 2 due soon');
    expect(work?.querySelector('.choices'), 'nothing to choose between').toBeNull();
    const rows = [...(work?.querySelectorAll('.mail-row') ?? [])].map((row) => [row.querySelector('.subject b')?.textContent, row.querySelector('.subject small')?.textContent?.split(' · ')[0]]);
    expect(rows, 'one project name in two homes is two projects').toEqual([['Pay it', '🦉 Nova'], ['Ship it', '🦊 Ada'], ['Later', '🦊 Ada']]);
    work?.querySelector<HTMLElement>('.mail-row .actions button')?.click();
    await Bun.sleep(0);
    expect(page.lines).toEqual([{ line: 'open file:///Users/ada/Agents/Nova/projects/web/tasks/aa-001.md', home: 'H2' }]);
  });

  test('with no agent left to read, nothing stays on show', () => {
    const page = inApp({ status: 'applied', line: '' });
    page.showAll(agents());
    expect(page.showAll([])).toBe(0);
    expect(page.document.querySelectorAll('#inbox .mail-row')).toHaveLength(0);
  });

  test('a Run now handed over stays pressed, in the home it was for', async () => {
    const page = inApp({ status: 'requested', line: 'Runs on the next tick.' });
    const broken = agents().map((agent) => ({ ...agent, entry: { ...agent.entry, proposals: [], responsibilities: [{ ...job, group: 'error', line: 'It broke.' }] } }));
    page.showAll(broken);
    const runs = () => [...page.document.querySelectorAll<HTMLButtonElement>('#bundle-needs .inside > .actions button')].filter((button) => /^(Run now|Requested)$/.test(button.textContent ?? ''));
    page.document.querySelectorAll<HTMLElement>('#inbox .bundle-count, #inbox .bundle-heading').forEach((button) => button.click());
    expect(runs().map((button) => button.disabled)).toEqual([false, false]);
    runs()[1]?.click();
    await Bun.sleep(5);
    expect(runs().map((button) => [button.textContent, button.disabled])).toEqual([['Run now', false], ['Requested', true]]);
    expect(page.lines).toEqual([{ line: 'responsibility run ai-news', home: 'H2' }]);
  });

  test('draws nothing again when only a heartbeat ticked', () => {
    const page = inApp({ status: 'applied', line: '' });
    const all = agents();
    const ticked = (at: string) => all.map((agent) => ({ ...agent, heartbeat: { tickedAt: at } }));
    page.showAll(ticked('2026-12-10T12:00:00Z'));
    const row = page.document.querySelector('#inbox .mail-row');
    page.showAll(ticked('2026-12-10T12:01:00Z'));
    expect(page.document.querySelector('#inbox .mail-row') === row).toBe(true);
  });

  test('names each agent in a search’s results', () => {
    const page = inApp({ status: 'applied', line: '' });
    page.showAll(agents());
    const input = page.document.querySelector<HTMLInputElement>('#find input, input[type="search"]');
    if (input) {
      input.value = 'p-1';
    }
    input?.dispatchEvent(new page.window.Event('input', { bubbles: true }));
    const found = [...page.document.querySelectorAll('.results .mail-row summary')].map((row) => row.textContent ?? '');
    expect(found.map((text) => ['Ada', 'Nova'].filter((name) => text.includes(name)))).toEqual([['Ada'], ['Nova']]);
  });
});

test('with two questions under a failed job, a number answers the one being answered, and none from the row', async () => {
  const page = inApp({ status: 'applied', line: '' });
  const [base] = entry().proposals;
  const ask = (id: string) => ({ ...base, id, title: `${id}?`, responsibility: 'ai-news', options: [{ label: 'Yes', does: 'x' }, { label: 'No', does: 'x' }], pick: 1 });
  page.show(entry({ proposals: [ask('p-a'), ask('p-b')], responsibilities: [{ ...job, group: 'error', line: 'It broke.' }] }));
  const pressOne = (pick: (row: HTMLElement) => Element | null | undefined) => {
    const row = page.document.querySelector<HTMLDetailsElement>('#bundle-needs .mail-row');
    if (row) {
      row.open = true;
      pick(row)?.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: '1', bubbles: true }));
    }
  };
  pressOne((row) => row.querySelector('summary'));
  pressOne((row) => row.querySelector('.inside > .actions button'));
  pressOne((row) => [...row.querySelectorAll('.related')].find((part) => part.textContent?.includes('p-b?'))?.querySelector('.answer'));
  await Bun.sleep(0);
  expect(page.lines).toEqual(['messages answer p-b 1']);
});

test('by type, an open stack starts all the cards of one job together, and leaves out what only asks or closes', async () => {
  const page = inApp({ status: 'applied', line: '' });
  const [base] = entry().proposals;
  const card = (id: string, more: object = {}) => ({ ...base, id, title: id, responsibility: 'ai-news', ...more });
  page.show(entry({ proposals: [card('p-1'), card('p-2'), card('p-3', { closesTask: true }), card('p-4', { responsibility: 'other' })], responsibilities: [{ ...job, category: 'brain' }] }));
  page.document.querySelector<HTMLElement>('[aria-label="By type"]')?.click();
  page.document.querySelector<HTMLElement>('[aria-label="Show 3 Brain"]')?.click();
  expect([...page.document.querySelectorAll('.queue button')].map((button) => button.textContent)).toEqual(['Start all 2 · AI news']);
  const shared = (id: string, more: object = {}) => card(id, { about: 'aa-001', ...more });
  const queued = (proposals: object[]) => {
    page.show(entry({ proposals, responsibilities: [{ ...job, category: 'brain' }] }));
    return [...page.document.querySelectorAll('.queue button')].map((button) => button.textContent);
  };
  expect(queued([card('p-1'), card('p-2'), shared('p-5'), shared('p-6')]), 'every card it starts counts').toEqual(['Start all 4 · AI news']);
  expect(queued([card('p-1'), card('p-2'), shared('p-5'), shared('p-6', { responsibility: 'other' })]), 'an item another job has a part in starts on its own').toEqual(['Start all 2 · AI news']);
  page.show(entry({ proposals: [card('p-1'), card('p-2')], responsibilities: [{ ...job, category: 'brain' }] }));
  await page.press('Start all 2 · AI news');
  expect(page.lines).toEqual(['messages decide start p-1 p-2']);
});

test('out of view it only counts, and draws nothing', () => {
  const page = inApp({ status: 'applied', line: '' }, false);
  const before = page.document.body.innerHTML;
  expect(page.show(entry())).toBe(2);
  expect(page.document.body.innerHTML).toBe(before);
  page.come(false);
  expect(page.document.querySelector('#inbox .total')?.textContent, 'drawn once it is seen, with nothing new handed in').toBe('2');
});

test('a second press before the answer runs nothing twice, and a failure shows even after a newer click', async () => {
  const answers: ((answer: Answer) => void)[] = [];
  const page = inApp(new Promise((resolve) => answers.push(resolve)));
  page.show(entry());
  await page.press('Start');
  await page.press('Start');
  expect(page.lines).toEqual(['messages decide start p-1']);
  await page.press('Dashboard');
  answers.forEach((answer) => answer({ status: 'failed', line: 'cmux isn’t open.' }));
  await Bun.sleep(0);
  expect(page.document.getElementById('toast')?.textContent).toContain('cmux isn’t open.');
});

test('a button hands the app its line with no heartbeat running, and shows the answer', async () => {
  const page = inApp({ status: 'failed', line: 'cmux isn’t open.' });
  page.show(entry());
  await page.press('Start');
  expect(page.lines).toEqual(['messages decide start p-1']);
  expect(page.document.getElementById('toast')?.textContent).toContain('cmux isn’t open.');
});

test('Run now shows as requested only when it was', async () => {
  const text = async (answer: Answer): Promise<string> => {
    const page = inApp(answer);
    page.show(entry());
    page.document.querySelector<HTMLElement>('[aria-label="Responsibilities"]')?.click();
    await page.press('Run now');
    expect(page.lines).toEqual(['responsibility run ai-news']);
    return page.document.getElementById('desk')?.textContent ?? '';
  };
  expect(await text({ status: 'failed', line: 'No heartbeat is running.' })).not.toContain('Requested');
  expect(await text({ status: 'requested', line: 'Asked.' })).toContain('Requested');
});
