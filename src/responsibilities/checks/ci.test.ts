import { describe, expect, test } from 'bun:test';
import { checkCi, type CiReads, type OwnPr } from './ci';
import { settles } from './run';

const PRS: Record<string, readonly OwnPr[]> = {
  'acme/web': [
    { number: 12, title: 'Add the export button', url: 'https://github.com/acme/web/pull/12' },
    { number: 13, title: 'Tidy the footer', url: 'https://github.com/acme/web/pull/13' }
  ],
  'acme/api': [{ number: 7, title: 'Rate-limit the search', url: 'https://github.com/acme/api/pull/7' }]
};

const failing = new Set(['acme/web#12']);

const readsOf = (overrides: Partial<CiReads> = {}): CiReads => ({
  login: () => 'ada',
  repos: async () => Object.keys(PRS),
  openPrs: async (repo) => PRS[repo] ?? [],
  checks: async (repo, number) => ({
    checks: [
      {
        name: 'build',
        bucket: failing.has(`${repo}#${number}`) ? 'fail' : 'pass',
        state: '',
        link: '',
        workflow: '',
        description: '',
        startedAt: '',
        completedAt: '',
        event: ''
      }
    ],
    note: ''
  }),
  ...overrides
});

describe('the CI check', () => {
  test("posts a card for each of the operator's open pull requests that fails, across every repo", async () => {
    const found = await checkCi(readsOf());
    expect(found.note).toBe('1 of your 3 open pull requests fail CI');
    expect(found.post.map(({ source }) => source)).toEqual(['ci:acme/web#12']);
    expect(found.post[0]?.prompt).toContain('fix the failing CI on acme/web#12');
    expect(found.looked, 'one that passes again retires its card').toBe(true);
  });

  test('a pull request with no checks has none failing', async () => {
    const found = await checkCi(
      readsOf({ checks: async () => Promise.reject(new Error("no checks reported on the 'ada/x' branch")) })
    );
    expect(found).toMatchObject({ note: 'all 3 of your open pull requests pass CI', post: [], looked: true });
  });

  test("checks GitHub wouldn't give (a 403, a rate limit) are never read as passing: every card waits", async () => {
    const found = await checkCi(
      readsOf({ checks: async () => Promise.reject(new Error('HTTP 403: Resource not accessible')) })
    );
    expect(found).toMatchObject({ post: [], looked: false });
  });

  test("a repo GitHub won't answer for keeps its cards that wait, and the repos it read settle theirs", async () => {
    const found = await checkCi(
      readsOf({ openPrs: async (repo) => (repo === 'acme/api' ? Promise.reject(new Error('401')) : (PRS[repo] ?? [])) })
    );
    expect(found.post.map(({ source }) => source)).toEqual(['ci:acme/web#12']);
    expect(settles(found, 'ci:acme/web#13'), 'a PR passing again in a repo it read').toBe(true);
    expect(settles(found, 'ci:acme/api#7'), "a PR in the repo it couldn't read").toBe(false);
  });

  test('says what it needs when it has no login or no repo, keeping what waits', async () => {
    expect(await checkCi(readsOf({ login: () => '' }))).toMatchObject({ post: [], looked: false });
    expect((await checkCi(readsOf({ login: () => '' }))).note).toContain('GitHub login');
    expect(await checkCi(readsOf({ repos: async () => [] }))).toMatchObject({ post: [], looked: false });
  });
});
