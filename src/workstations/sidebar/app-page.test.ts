import { expect, test } from 'bun:test';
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
  const lines: string[] = [];
  const dom = new JSDOM(sidebarPageFor(FOLDERS.HOME), {
    url: 'file:///Users/ada/Agents/Ada/dashboard.sidebar.html',
    runScripts: 'dangerously',
    pretendToBeVisual: isSeen,
    beforeParse: (window) => {
      Object.assign(window, {
        webkit: { messageHandlers: { oppi: { postMessage: async (line: string) => (lines.push(line), answer) } } }
      });
    }
  });
  const show = (entry: object, heartbeat: object | null = null): number => dom.window.agentPanel.show(entry, heartbeat);
  const come = (isHidden: boolean): void => {
    Object.defineProperty(dom.window.document, 'hidden', { value: isHidden, configurable: true });
    dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  };
  const press = async (label: string): Promise<void> => {
    const buttons = [...dom.window.document.querySelectorAll('button')];
    buttons.find((button) => button.textContent === label)?.click();
    await Bun.sleep(0);
  };
  return { lines, show, press, come, document: dom.window.document };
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
