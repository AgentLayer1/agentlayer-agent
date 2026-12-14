import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { childEnv } from './reads';
import {
  assertOwnComment,
  assertOwnPr,
  attachArgs,
  commentEditArgs,
  issueCreateArgs,
  issueEditArgs,
  prCreateArgs,
  prEditArgs,
  tools
} from './writes';

describe('issueCreateArgs', () => {
  test('repeats --label per label and adds the milestone when given', () => {
    expect(issueCreateArgs({ repo: 'acme/app', title: 'Export broken', body: 'Steps', labels: ['triage', 'needs info'], milestone: '2.1.0' })).toEqual([
      'issue', 'create', '-R', 'acme/app', '--title', 'Export broken', '--body', 'Steps',
      '--label', 'triage', '--label', 'needs info', '--milestone', '2.1.0'
    ]);
  });
});

describe('issueEditArgs', () => {
  test('swaps labels in one call', () => {
    expect(issueEditArgs({ repo: 'acme/app', number: 57, addLabels: ['accepted'], removeLabels: ['triage'] })).toEqual([
      'issue', 'edit', '57', '-R', 'acme/app', '--add-label', 'accepted', '--remove-label', 'triage'
    ]);
  });

  test('replaces the description alone', () => {
    expect(issueEditArgs({ repo: 'acme/app', number: 57, body: 'Steps to reproduce' })).toEqual([
      'issue', 'edit', '57', '-R', 'acme/app', '--body', 'Steps to reproduce'
    ]);
  });

  test('an empty milestone clears it', () => {
    expect(issueEditArgs({ repo: 'acme/app', number: 57, milestone: '' })).toContain('--remove-milestone');
  });

  test('refuses a call that changes nothing', () => {
    expect(() => issueEditArgs({ repo: 'acme/app', number: 57 })).toThrow(/Nothing to change/);
  });
});

describe('prCreateArgs', () => {
  test('leaves base and draft to gh unless given', () => {
    expect(prCreateArgs({ repo: 'acme/app', head: 'feat/export', title: 'Export to CSV', body: 'Why' })).toEqual([
      'pr', 'create', '-R', 'acme/app', '--head', 'feat/export', '--title', 'Export to CSV', '--body', 'Why'
    ]);
    expect(prCreateArgs({ repo: 'acme/app', head: 'feat/export', base: 'dev', title: 'Export to CSV', body: 'Why', draft: true })).toEqual([
      'pr', 'create', '-R', 'acme/app', '--head', 'feat/export', '--title', 'Export to CSV', '--body', 'Why', '--base', 'dev', '--draft'
    ]);
  });
});

describe('prEditArgs', () => {
  test('sets only what was given', () => {
    expect(prEditArgs({ repo: 'acme/app', number: 9, body: 'New description' })).toEqual([
      'api', '-X', 'PATCH', 'repos/acme/app/pulls/9', '--silent', '-f', 'body=New description'
    ]);
  });

  test('refuses a call that changes nothing', () => {
    expect(() => prEditArgs({ repo: 'acme/app', number: 9 })).toThrow(/Nothing to change/);
  });
});

describe('commentEditArgs', () => {
  test('patches the comment through the issues endpoint, which serves PR conversations too', () => {
    expect(commentEditArgs({ repo: 'acme/app', commentId: 4242, body: 'Use `announce.<name>.time`' })).toEqual([
      'api', '-X', 'PATCH', 'repos/acme/app/issues/comments/4242', '--silent', '-f', 'body=Use `announce.<name>.time`'
    ]);
  });
});

describe('assertOwnPr', () => {
  test("passes your own pull request, whatever the login's case, and refuses a teammate's or an unknown author", () => {
    expect(() => assertOwnPr('Jane-Doe', 'jane-doe', 214)).not.toThrow();
    expect(() => assertOwnPr('ada', 'jane-doe', 214)).toThrow(/only your own pull requests/);
    expect(() => assertOwnPr('', 'jane-doe', 214)).toThrow(/only your own pull requests/);
  });
});

describe('assertOwnComment', () => {
  test("passes your own comment, whatever the login's case", () => {
    expect(() => assertOwnComment('Jane-Doe', 'jane-doe', 4242)).not.toThrow();
  });

  test("refuses someone else's comment", () => {
    expect(() => assertOwnComment('octo-bot', 'jane-doe', 4242)).toThrow(/only your own comments/);
  });

  test('refuses when neither the author nor the login came back', () => {
    expect(() => assertOwnComment('', '', 4242)).toThrow(/only your own comments/);
  });
});

// A stand-in gh on PATH answers the two reads and logs every call, so the test sees whether an edit went out.
describe('github_comment_update', () => {
  const update = tools.find((tool) => tool.name === 'github_comment_update');
  const scratch = mkdtempSync(join(tmpdir(), 'gh-comment-'));
  const log = join(scratch, 'calls.log');
  const author = join(scratch, 'author');
  const preloadPath = process.env.PATH;

  beforeAll(() => {
    mkdirSync(join(scratch, 'bin'));
    writeFileSync(
      join(scratch, 'bin', 'gh'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncase "$2" in\n  user) echo jane-doe ;;\n  repos/*) cat '${author}'; echo https://github.com/acme/app/issues/1#issuecomment-7 ;;\nesac\n`,
      { mode: 0o755 }
    );
    process.env.PATH = [join(scratch, 'bin'), preloadPath].join(delimiter);
  });
  afterAll(() => {
    process.env.PATH = preloadPath;
    rmSync(scratch, { recursive: true, force: true });
  });

  const edit = async (by: string): Promise<{ result: Promise<unknown>; patched: () => boolean }> => {
    writeFileSync(author, `${by}\n`);
    writeFileSync(log, '');
    if (!update) {
      throw new Error('github_comment_update is not registered');
    }
    const result = update.handler(z.object(update.inputSchema).parse({ repo: 'acme/app', comment_id: 7, body: 'New text' }));
    return { result, patched: () => readFileSync(log, 'utf-8').includes('PATCH') };
  };

  test("someone else's comment is refused and no edit is sent", async () => {
    const { result, patched } = await edit('octo-bot');
    await expect(result).rejects.toThrow(/only your own comments/);
    expect(patched()).toBe(false);
  });

  test('your own comment is edited', async () => {
    const { result, patched } = await edit('Jane-Doe');
    await expect(result).resolves.toMatchObject({ ok: true, comment_id: 7 });
    expect(patched()).toBe(true);
  });
});

describe('attachArgs', () => {
  test('passes images through and refuses what GitHub rejects', () => {
    const dir = mkdtempSync(join(tmpdir(), 'attach-'));
    const shot = join(dir, 'watch.png');
    writeFileSync(shot, 'png');
    expect(attachArgs([shot])).toEqual(['--attach', shot]);
    expect(() => attachArgs([join(dir, 'acme.log')])).toThrow(/only/);
    expect(() => attachArgs([join(dir, 'a#b.png')])).toThrow(/alt text/);
    expect(() => attachArgs([join(dir, 'missing.png')])).toThrow(/no such file/);
  });
});

describe('childEnv', () => {
  const keys = ['GITHUB_TOKEN', 'GITHUB_TOKEN_ACME', 'GH_TOKEN'] as const;
  const saved = keys.map((key) => [key, process.env[key]] as const);
  afterEach(() => {
    saved.forEach(([key, value]) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
  });

  test('a call carries only the token it resolved', () => {
    process.env.GITHUB_TOKEN = 'catch-all';
    process.env.GITHUB_TOKEN_ACME = 'acme-only';
    process.env.GH_TOKEN = 'login';
    const child = childEnv('acme-only');
    expect(child.GITHUB_TOKEN).toBe('acme-only');
    expect(child.GITHUB_TOKEN_ACME).toBeUndefined();
    expect(child.GH_TOKEN).toBeUndefined();
    expect(childEnv(undefined).GITHUB_TOKEN).toBeUndefined();
  });
});
