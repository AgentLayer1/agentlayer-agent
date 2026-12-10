import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRecord, isScriptSafe, readJsonBlock } from '../../../src/shared/json-block';
import {
  BLOCK_ID,
  PAGE_TOKEN,
  TEMPLATE_PATH,
  cardMismatch,
  checkPage,
  relinkCard,
  renderCard,
  renderPage,
  reportArgs,
  statusOf,
  syncGithub,
  validate
} from './pr-report';

const TEMPLATE = readFileSync(TEMPLATE_PATH, 'utf-8');
const SCRIPT = join(import.meta.dir, 'pr-report.ts');
const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Data = Record<string, unknown>;

const rowsOf = (value: unknown): Data[] => (Array.isArray(value) ? value.filter(isRecord) : []);

const sampleReview = (): Data => {
  const read = readJsonBlock(TEMPLATE, BLOCK_ID);
  if (read?.kind !== 'data' || !isRecord(read.data)) {
    throw new Error('template has no readable sample');
  }
  return read.data;
};

const replies = (): Data => ({
  kind: 'replies',
  pr: { number: 52, title: 'Count every call toward the rate limit', author: 'ada', repo: 'acme/shop', head: '9ab12cd', base: 'main' },
  summary: 'Two threads from Grace. The fix is in the working tree, not committed.',
  threads: [
    {
      id: 'discussion_r1234567890',
      url: 'https://github.com/acme/shop/pull/52#discussion_r1234567890',
      where: 'inline',
      anchor: 'src/limits.ts:14',
      reviewer: 'grace',
      point: 'Rejected calls skip the limit',
      quote: 'Excluding failed requests cuts both ways',
      status: 'to-post',
      reply: 'Changed. The rate limit counts every call, rejected ones included.\n\n```suggestion\nconst counted = calls;\n```'
    },
    {
      id: 'issuecomment-2345678901',
      url: 'https://github.com/acme/shop/pull/52#issuecomment-2345678901',
      where: 'conversation',
      reviewer: 'coderabbitai[bot]',
      bot: true,
      point: 'Walkthrough summary',
      quote: 'This PR changes how calls are counted',
      status: 'posted'
    }
  ],
  commits: [{ subject: 'Count rejected calls toward the rate limit', body: 'Grace asked for it on discussion_r1234567890.' }],
  stillOpen: ['The per-endpoint limits need a measurement before they change.']
});

const firstThread = (data: Data): Data => rowsOf(data.threads)[0];

const withThread = (data: Data, change: Data): Data => ({ ...data, threads: [{ ...firstThread(data), ...change }, ...rowsOf(data.threads).slice(1)] });

const withFinding = (data: Data, index: number, change: Data): Data => ({
  ...data,
  findings: rowsOf(data.findings).map((finding, i) => (i === index ? { ...finding, ...change } : finding))
});

const withThreads = (data: Data, ...extra: Data[]): Data => ({ ...data, conversation: [...rowsOf(data.conversation), ...extra] });

const architecture = (): Data => ({
  today: { title: 'Today', diagram: 'flowchart LR\n  A --> B' },
  target: { title: 'Recommended', diagram: 'flowchart LR\n  A --> C' },
  concerns: [{ concern: 'Shipping', ok: false, state: 'split', today: 'Half in checkout', recommended: 'One carrier class', reuses: 'CarrierBase' }],
  debt: { adds: ['A second copy of the label step'], paysDown: ['One shared label step'] },
  path: [{ step: 'Platform PR', what: 'Add the hooks the provider needs' }]
});

const run = (...args: string[]) => {
  const proc = spawnSync(process.execPath, [SCRIPT, ...args]);
  return { status: proc.status, out: proc.stdout.toString(), err: proc.stderr.toString() };
};

const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-report-'));
  dirs.push(dir);
  return dir;
};

describe('validate', () => {
  test('the template sample is a valid review and hands back its diagrams', () => {
    const result = validate(sampleReview());
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.diagrams.map((diagram) => diagram.label)).toEqual(['flow "Placing an order"', 'flow "Cancelling an order"', 'description.proposed diagram 1']);
  });

  test('a replies report with a posted thread and no reply is valid', () => {
    expect(validate(replies()).errors).toEqual([]);
  });

  test('a replies report carries an optional proposed description as text', () => {
    expect(validate({ ...replies(), proposedDescription: '## Why\n\nIt holds stock.' }).errors).toEqual([]);
    expect(validate({ ...replies(), proposedDescription: 3 }).errors).toEqual(['proposedDescription must be text']);
  });

  test('a thread still to post needs its reply', () => {
    expect(validate(withThread(replies(), { reply: '' })).errors).toEqual(['threads[0].reply must be non-empty text unless the thread is posted']);
  });

  test('a thread url must be the comment on this PR, so a javascript: url is refused', () => {
    const errors = validate(withThread(replies(), { url: 'javascript:alert(1)' })).errors;
    expect(errors).toEqual(['threads[0].url must be https://github.com/acme/shop/pull/52#discussion_r1234567890, got "javascript:alert(1)"']);
  });

  test('a thread id is the full URL fragment', () => {
    const errors = validate(withThread(replies(), { id: 'r1234567890', url: 'https://github.com/acme/shop/pull/52#r1234567890' })).errors;
    expect(errors[0]).toStartWith("threads[0].id must be the comment's URL fragment");
  });

  test('a stacked thread links to its own PR', () => {
    const change = { pr: 51, url: 'https://github.com/acme/shop/pull/51#discussion_r1234567890' };
    expect(validate(withThread(replies(), change)).errors).toEqual([]);
  });

  test('the repo must be owner/name', () => {
    const data = replies();
    expect(validate({ ...data, pr: { ...(isRecord(data.pr) ? data.pr : {}), repo: 'shop' } }).errors).toContain('pr.repo must be owner/name, got "shop"');
  });

  test('a nit may anchor to a whole file, a finding may not', () => {
    const errors = validate(withFinding(sampleReview(), 0, { anchor: 'src/orders/edit.ts' })).errors;
    expect(errors).toEqual(['findings[0].anchor must be "path:line" or "path:start-end" with start ≤ end, got "src/orders/edit.ts"']);
  });

  test('a misspelled key in any row is an error, so no paste text drops silently', () => {
    expect(validate({ ...replies(), commits: [{ subject: 'x', bdy: 'why' }] }).errors).toEqual(['commits[0].bdy is not a field']);
    expect(validate({ ...replies(), commits: [{ subject: 'x', sha: '9284312' }] }).errors).toEqual([]);
    expect(validate({ ...replies(), commits: [{ subject: 'x', sha: 'not pushed' }] }).errors).toEqual(["commits[0].sha must be the commit's hex id"]);
    expect(validate({ ...replies(), ownFindings: [{ title: 't', anchor: 'a.ts:1', detail: 'd', coment: 'c' }] }).errors).toEqual([
      'ownFindings[0].coment is not a field'
    ]);
    expect(validate({ ...sampleReview(), checks: [{ check: 'Build', result: 'pass', note: 'x' }] }).errors).toEqual(['checks[0].note is not a field']);
  });

  test('approve-with-fixes needs something to act on, and line 0 is no line', () => {
    const { findings: _findings, ...data } = sampleReview();
    expect(validate({ ...data, verdict: 'approve-with-fixes' }).errors).toContain(
      'verdict: approve-with-fixes leaves no blocker or fix-before-merge, and has a question or nit to act on'
    );
    expect(validate(withFinding(sampleReview(), 0, { anchor: 'src/orders/edit.ts:0' })).errors[0]).toStartWith('findings[0].anchor must be');
  });

  test('a reversed range and a finding outside the file list fail', () => {
    expect(validate(withFinding(sampleReview(), 0, { anchor: 'src/orders/edit.ts:31-22' })).errors[0]).toStartWith('findings[0].anchor must be');
    expect(validate(withFinding(sampleReview(), 0, { anchor: 'src/elsewhere.ts:3' })).errors).toEqual(['findings[0].anchor names a file missing from files']);
  });

  test('a blocker needs what goes wrong and the proof, and a lane from the list', () => {
    const errors = validate(withFinding(sampleReview(), 0, { scenario: undefined, proof: undefined, lanes: ['races'] })).errors;
    expect(errors).toEqual([
      'findings[0].lanes[0] must be one of correctness | invariants | security | regressions | conventions | tests | hygiene | generated-code | performance | architecture | outcome | case-against | gate | bot:<login>, got "races"',
      'findings[0] needs a scenario (or failure) saying what goes wrong',
      'findings[0] needs proof (or evidence) saying what was read or run'
    ]);
  });

  test('a topic is tests or lint, and ids follow the page order that topics and replies set', () => {
    expect(validate(withFinding(sampleReview(), 0, { topic: 'style' })).errors).toEqual(['findings[0].topic must be one of tests | lint, got "style"']);
    const data = sampleReview();
    const rows = rowsOf(data.findings);
    const lintFirst = { ...data, findings: [{ ...rows[0], severity: 'fix-before-merge', topic: 'lint', raisedBy: undefined }, { ...rows[0], id: 2, raisedBy: undefined }, ...rows.slice(1).map((row, index) => ({ ...row, id: index + 3 }))] };
    expect(validate(lintFirst).warnings).toContain(
      'findings ids should run 1, 2, 3… in page order: blockers and the rest of the signal, then already-raised, tests and lint, nits, then questions'
    );
  });

  test('a paste with a long run-on paragraph warns, and numbered steps or a fenced block do not', () => {
    const runOn = Array.from({ length: 70 }, () => 'word').join(' ');
    const steps = Array.from({ length: 4 }, (_, i) => `${i + 1}. ${Array.from({ length: 20 }, () => 'word').join(' ')}`).join('\n');
    const fenced = `Short lead.\n\n\`\`\`suggestion\n${runOn}\n\`\`\``;
    expect(validate(withFinding(sampleReview(), 0, { comment: runOn })).warnings).toEqual([
      'findings[0].comment has a 70-word paragraph; split a multi-step failure into numbered lines (comment style)'
    ]);
    expect(validate(withFinding(sampleReview(), 0, { comment: `Lead.\n\n${steps}` })).warnings).toEqual([]);
    expect(validate(withFinding(sampleReview(), 0, { comment: fenced })).warnings).toEqual([]);
  });

  test('a scenario is 3 to 5 steps, and each proof line cites one anchor or one source', () => {
    const errors = validate(withFinding(sampleReview(), 0, { scenario: ['a', 'b'], proof: [{ fact: 'x' }, { anchor: 'src/orders/edit.ts:22', source: 'a doc', fact: 'y' }] })).errors;
    expect(errors).toEqual([
      'findings[0].scenario must be 3 to 5 steps, the last one the wrong outcome',
      'findings[0].proof[0] needs exactly one of anchor or source',
      'findings[0].proof[1] needs exactly one of anchor or source'
    ]);
  });

  test('a long scenario step or before/after line warns', () => {
    const long = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen';
    expect(validate(withFinding(sampleReview(), 0, { scenario: ['a', 'b', long] })).warnings).toEqual([
      'findings[0].scenario[2] has 15 words; 14 at most keeps it readable at a glance'
    ]);
  });

  test('a bot point that still holds names its finding, and one that does not hold carries why and a reply', () => {
    const bot = { who: 'copilot', kind: 'bot', point: 'x', state: 'open' };
    expect(validate(withThreads(sampleReview(), bot)).errors).toEqual(['conversation[3].finding must name the finding or question a bot point that still holds became']);
    expect(validate(withThreads(sampleReview(), { ...bot, finding: 9 })).errors).toEqual(['conversation[3].finding points at no finding id']);
    expect(validate(withThreads(sampleReview(), { ...bot, state: 'wrong' })).errors).toEqual([
      'conversation[3].note must say why the point does not hold',
      'conversation[3].reply must give the operator a reply to paste on the thread'
    ]);
  });

  test('a thread url must be a comment on this PR, so a javascript: url is refused', () => {
    const errors = validate(withThreads(sampleReview(), { who: 'grace', kind: 'person', point: 'x', state: 'answered', url: 'javascript:alert(1)' })).errors;
    expect(errors).toEqual([
      'conversation[3].url must be a comment on this PR or a PR in its stack, https://github.com/acme/shop/pull/<n>#<discussion_r…, issuecomment-… or pullrequestreview-…>, got "javascript:alert(1)"'
    ]);
  });

  test('a stacked review can cite a thread on a lower layer, but not on a PR outside the stack', () => {
    const stacked = { ...sampleReview(), stack: [{ number: 417, title: 'Parent', head: '8d1a4b0' }, { number: 418, title: 'This', head: '3f9c2e1', current: true }] };
    const thread = (number: number) => ({ who: 'grace', kind: 'person', point: 'x', state: 'answered', url: `https://github.com/acme/shop/pull/${number}#discussion_r7` });
    expect(validate(withThreads(stacked, thread(417))).errors).toEqual([]);
    expect(validate(withThreads(stacked, thread(999))).errors).toHaveLength(1);
  });

  test('a stacked review names the layer each finding is posted on; a single PR names none', () => {
    const stacked = sampleReview();
    expect(validate(withFinding(stacked, 0, { pr: 417 })).errors).toEqual([]);
    expect(validate(withFinding(stacked, 0, { pr: undefined })).errors).toEqual(['findings[0].pr must name the stack layer the comment goes on, one of 417, 418']);
    expect(validate(withFinding(stacked, 0, { pr: 999 })).errors).toEqual(['findings[0].pr must name the stack layer the comment goes on, one of 417, 418']);
    const single = { ...stacked, stack: undefined, findings: rowsOf(stacked.findings).map(({ pr: _pr, ...finding }) => finding) };
    expect(validate(single).errors).toEqual([]);
    expect(validate(withFinding(single, 0, { pr: 418 })).errors).toEqual(['findings[0].pr is only for a review of a stack with more than one layer']);
    expect(renderCard(single)).not.toContain('PR #418 ·');
    const headless = { ...stacked, stack: rowsOf(stacked.stack).map(({ head: _head, ...layer }) => layer) };
    expect(validate(headless).errors).toEqual(['stack[0].head must be non-empty text', 'stack[1].head must be non-empty text']);
  });

  test('a finding someone already raised links their thread, so the paste is a reply and not a second comment', () => {
    const elsewhere = withFinding(sampleReview(), 0, { raisedBy: { who: 'grace', url: 'https://github.com/acme/shop/pull/418#discussion_r9' } });
    expect(validate(elsewhere).errors).toEqual(['findings[0].raisedBy.url must be a thread in conversation']);
    const uncredited = withFinding(sampleReview(), 0, { raisedBy: undefined });
    expect(validate(uncredited).warnings).toEqual(["finding 1 answers @coderabbitai[bot]'s thread but has no raisedBy, so its paste starts a second comment on the same point"]);
  });

  test('the description section is required, and a mismatch needs a proposed replacement', () => {
    const { description: _description, ...bare } = sampleReview();
    expect(validate(bare).errors).toEqual(['description is required']);
    const description = { claims: [{ claim: 'x', code: 'y', status: 'wrong' }] };
    expect(validate({ ...sampleReview(), description }).errors).toEqual([
      'description.proposed must give the author an accurate description to paste when any claim does not match'
    ]);
  });

  test('How it works needs a call tree, an explanation or a flow', () => {
    const { flows: _flows, ...withoutFlows } = sampleReview();
    expect(validate(withoutFlows).errors).toEqual([]);
    const { callTree: _callTree, ...bare } = withoutFlows;
    expect(validate(bare).errors).toEqual(['How it works needs a callTree, an explanation or at least one flow']);
    expect(validate({ ...bare, explanation: 'Stock is held at order time.' }).errors).toEqual([]);
  });

  test('a re-review carries the last review forward, and a finding it repeats points at its old id', () => {
    const sinceReview = { prior: '10-09, head 1a2b3c4', findings: [{ id: 1, title: 'Edit reads before the lock', status: 'open', now: 'unchanged' }] };
    expect(validate(withFinding({ ...sampleReview(), sinceReview }, 0, { priorId: 1 })).errors).toEqual([]);
    expect(validate(withFinding({ ...sampleReview(), sinceReview }, 0, { priorId: 4 })).errors).toEqual(['findings[0].priorId must be an id in sinceReview.findings']);
    expect(validate({ ...sampleReview(), sinceReview: { ...sinceReview, findings: [{ id: 1, title: 'x', status: 'gone', now: 'y' }] } }).errors).toEqual([
      'sinceReview.findings[0].status must be one of fixed | changed | open | moot, got "gone"'
    ]);
  });

  test('an architecture section needs today, the target, the concerns, the debt and the path, and hands back its diagrams', () => {
    const result = validate({ ...sampleReview(), architecture: architecture() });
    expect(result.errors).toEqual([]);
    expect(result.diagrams.map((diagram) => diagram.label)).toContain('architecture.target');
    const mapping = { title: 'How it maps', text: 'Carrier\n  labelSteps  # one step' };
    expect(validate({ ...sampleReview(), architecture: { ...architecture(), mapping } }).errors).toEqual([]);
    expect(validate({ ...sampleReview(), architecture: { ...architecture(), mapping: { title: 'x' } } }).errors).toEqual(['architecture.mapping.text must be non-empty text']);
    const pair = { title: 'Code', today: { title: 'Today', text: 'checkout()  // a carrier branch' }, target: { title: 'Target', text: 'class Provider {}' } };
    expect(validate({ ...sampleReview(), architecture: { ...architecture(), comparisons: [pair] } }).errors).toEqual([]);
    expect(validate({ ...sampleReview(), architecture: { ...architecture(), comparisons: [{ title: 'Code', today: pair.today }] } }).errors).toEqual([
      'architecture.comparisons[0] needs both today and target'
    ]);
    const { today: _today, path: _path, ...partial } = architecture();
    expect(validate({ ...sampleReview(), architecture: partial }).errors).toEqual([
      'architecture.today is required',
      'architecture.path needs the steps from today to the recommended shape'
    ]);
  });

  test('a probe that fails on the head names what it became, and one that did not run says why', () => {
    const data = sampleReview();
    const outcome = isRecord(data.outcome) ? data.outcome : {};
    const probe = (change: Data): Data => ({ ...data, outcome: { ...outcome, probes: [{ ...rowsOf(outcome.probes)[2], ...change }] } });
    expect(validate(probe({ finding: undefined })).errors).toEqual(['outcome.probes[0] fails on the head, so it names the finding or question it became, or a note on why it was dropped']);
    expect(validate(probe({ finding: undefined, note: 'The probe assumed a sync edit; the API is async. Rewritten as probe 2.' })).errors).toEqual([]);
    expect(validate(probe({ finding: 9 })).errors).toEqual(['outcome.probes[0].finding points at no finding id']);
    expect(validate(probe({ head: 'pass', base: 'not-run' })).errors).toEqual(['outcome.probes[0].note must say why the probe did not run']);
    expect(validate(probe({ head: 'passed', probe: 'a b.ts' })).errors).toEqual([
      'outcome.probes[0].probe must be a repo-relative path, got "a b.ts"',
      'outcome.probes[0].head must be one of pass | fail | not-run, got "passed"'
    ]);
  });

  test('outcome needs its probes, and a tests PR names the branch it came from', () => {
    const data = sampleReview();
    const outcome = isRecord(data.outcome) ? data.outcome : {};
    expect(validate({ ...data, outcome: { ...outcome, probes: [] } }).errors).toEqual(['outcome.probes needs a probe per claim it tested']);
    expect(validate({ ...data, outcome: { ...outcome, branch: undefined } }).errors).toEqual(['outcome.pr needs the branch it was opened from']);
    expect(validate({ ...data, outcome: { ...outcome, pr: '421' } }).errors).toEqual(['outcome.pr must be the tests PR number']);
  });

  test('a PR with a risk file runs full unless the operator asked for less', () => {
    const data = sampleReview();
    expect(validate({ ...data, size: 'small' }).errors).toEqual([
      'size: a PR with a risk file runs full unless the operator asked for less; set size to full, or sizeBy to operator when they asked'
    ]);
    expect(validate({ ...data, size: 'compact', sizeBy: 'operator' }).errors).toEqual([]);
    const noRisk = rowsOf(data.files).map((file) => ({ ...file, class: file.class === 'risk' ? 'logic' : file.class }));
    expect(validate({ ...data, files: noRisk, size: 'small' }).errors).toEqual([]);
    expect(validate({ ...data, size: undefined, sizeBy: 'model' }).errors).toEqual([
      'size must be one of quick | small | compact | full, got undefined',
      'sizeBy must be one of rules | operator, got "model"',
      'size: a PR with a risk file runs full unless the operator asked for less; set size to full, or sizeBy to operator when they asked'
    ]);
    expect(validate({ ...data, files: noRisk, size: 'quick' }).errors).toEqual(['sizeBy: a quick run is the operator passing --quick, so sizeBy is operator']);
  });

  test('a re-review with no commits since has nothing to fan out over, and one with commits is sized as usual', () => {
    const data = sampleReview();
    const sinceReview = { prior: '11-24, head 1a2b3c4', findings: [{ id: 1, title: 'Edit reads before the lock', status: 'open', now: 'unchanged' }] };
    const findings = rowsOf(data.findings).map((finding, i) => (i === 0 ? { ...finding, priorId: 1 } : finding));
    expect(validate({ ...data, findings, sinceReview, size: 'small' }).errors).toEqual([]);
    expect(validate({ ...data, findings, sinceReview: { ...sinceReview, commits: [{ sha: '9f8e7d6', subject: 'Read stock inside the lock' }] }, size: 'small' }).errors).toEqual([
      'size: a PR with a risk file runs full unless the operator asked for less; set size to full, or sizeBy to operator when they asked'
    ]);
  });

  test('a review without probes says which allowed reason skipped them', () => {
    const data = sampleReview();
    const outcomeRequired = 'outcome is required, or outcomeSkipped must say why the probes did not run: one of quick | docs-only | no-intent | operator';
    expect(validate({ ...data, outcome: undefined }).errors).toContain(outcomeRequired);
    expect(validate({ ...data, outcome: undefined, outcomeSkipped: 'cost' }).errors).toContain(outcomeRequired);
    expect(validate({ ...data, outcomeSkipped: 'no-intent' }).errors).toEqual(['outcomeSkipped is only for a review with no outcome section']);
    expect(validate({ ...data, outcome: undefined, outcomeSkipped: 'quick' }).errors).toContain('outcomeSkipped: quick needs size quick');
  });

  test('hunk lines must be a line or a range', () => {
    const data = sampleReview();
    const files = rowsOf(data.files).map((file, i) => (i === 0 ? { ...file, hunks: [{ lines: 'L41, 90-95', text: 'x' }] } : file));
    expect(validate({ ...data, files }).errors).toEqual(['files[0].hunks[0].lines must be "line" or "start-end" with start ≤ end, got "L41, 90-95"']);
  });

  test('a title must be one line', () => {
    expect(validate(withFinding(sampleReview(), 0, { title: 'a\n## injected' })).errors).toEqual(['findings[0].title must be one line']);
  });

  test('a misspelled or singular key is an error, not a silently missing section', () => {
    const { lanes: _lanes, ...finding } = rowsOf(sampleReview().findings)[0];
    const data = { ...sampleReview(), verifiedclean: ['x'], findings: [{ ...finding, lane: 'security' }, ...rowsOf(sampleReview().findings).slice(1)] };
    expect(validate(data).errors).toEqual([
      'verifiedclean is not a field',
      'findings[0].lanes must list every source that raised it',
      'findings[0].lane is not a field (use lanes, a list)'
    ]);
  });

  test('the verdict must agree with the findings', () => {
    expect(validate({ ...sampleReview(), verdict: 'approve' }).errors).toEqual(['verdict: approve leaves no blocker, fix-before-merge or question']);
    const noBlockers = rowsOf(sampleReview().findings).filter((finding) => finding.severity !== 'blocker');
    const conversation = rowsOf(sampleReview().conversation).filter((thread) => thread.finding !== 1);
    expect(validate({ ...sampleReview(), findings: noBlockers, conversation, outcome: undefined, outcomeSkipped: 'no-intent', verdict: 'do-not-merge' }).errors).toEqual(['verdict: do-not-merge needs a blocker']);
  });

  test('a lookAt or decision anchor must name a file in files', () => {
    const data = sampleReview();
    expect(validate({ ...data, lookAt: [{ anchor: 'src/elsewhere.ts:1', why: 'x' }] }).errors).toEqual(['lookAt[0].anchor names a file missing from files']);
  });

  test('an approve with nothing verified clean warns', () => {
    const { verifiedClean: _clean, ...data } = sampleReview();
    expect(validate({ ...data, verdict: 'approve' }).warnings).toEqual(['an approve needs a verifiedClean list saying what was checked']);
  });
});

describe('card', () => {
  test('a review card lists every finding, question and thread, checks the description, and links the page', () => {
    const card = renderCard(sampleReview());
    expect(card).toContain('# PR #418: Reserve stock when an order is placed, release it on cancel');
    expect(card).toContain('**Verdict** 🟠 Changes requested · **Risk** L · **Size** full · **Page**');
    expect(card).toContain('- 🔴 #1 An edit that raises quantity can oversell: stock is read before the row lock · `src/orders/edit.ts:22` · PR #418');
    expect(card).toContain('- 🟡 #2 2 nits in errors.ts · `src/web/checkout/errors.ts` · PR #418');
    expect(card).toContain('## Questions for the author\n\n- ❓ #3');
    expect(card).toContain('**PR description** 1 match · 1 partly · 1 wrong · 1 missing from the body');
    expect(card).toContain('**Outcome** 2 hold · 1 fail · 0 not run on the head · tests in PR #421');
    expect(card).toContain('- wrong · @coderabbitai\\[bot\\] · PR #418 · `src/orders/cancel.ts:19`: Holds not deleted on refund failure');
    expect(card).toContain('- unanswered · @grace · PR #418 · #3: Does this need #419 first?');
    expect(card).toContain(`[open the review](${PAGE_TOKEN})`);
  });

  test('markdown in a single-line field is escaped, so it cannot add headings or links', () => {
    const card = renderCard(withThread(replies(), { point: 'see [here](javascript:x) <b>' }));
    expect(card).toContain('see \\[here\\](javascript:x) \\<b\\>');
  });

  test('the summary is escaped too, and a draft says so on the card', () => {
    const card = renderCard({ ...replies(), draft: true, summary: '# heading\n[click](javascript:x) %% hidden' });
    expect(card).toContain('> \\# heading\n> \\[click\\](javascript:x) %\\% hidden');
    expect(card).toContain('**Draft:**');
  });

  test('a replies card counts threads by status and links each one', () => {
    const card = renderCard(replies());
    expect(card).toContain('**Threads** 1 to post · 0 follow-up · 1 posted · 0 resolve only');
    expect(card).toContain(
      '- To post · grace · Rejected calls skip the limit · `src/limits.ts:14` · [discussion_r1234567890](https://github.com/acme/shop/pull/52#discussion_r1234567890)'
    );
  });

  test('a re-review card leads with the delta and lists the last review at this head', () => {
    const sinceReview = {
      prior: '10-09, head 1a2b3c4',
      findings: [
        { id: 1, title: 'Edit reads before the lock', status: 'open', now: 'unchanged', anchor: 'src/orders/edit.ts:22' },
        { id: 2, title: 'Cancel leaks holds', status: 'fixed', now: 'same transaction now' }
      ]
    };
    const card = renderCard(withFinding({ ...sampleReview(), sinceReview }, 0, { priorId: 1 }));
    expect(card).toContain('**Since last review** (10-09, head 1a2b3c4): 1 fixed · 0 changed · 1 still open · 2 new');
    expect(card).toContain('## Last review, at this head\n\n- #1 open: Edit reads before the lock · `src/orders/edit.ts:22`\n- #2 fixed: Cancel leaks holds');
  });

  test('a re-run card says what changed since the last report', () => {
    expect(renderCard({ ...replies(), sinceLast: ['discussion_r1234567890 answered since.'] })).toContain(
      '## Since the last run\n\n- discussion_r1234567890 answered since.'
    );
  });
});

describe('report_write arguments', () => {
  test('status, blockers and summary come from the data', () => {
    const args = reportArgs(sampleReview());
    expect(args.status).toBe('findings');
    expect(args.extra).toEqual({ pr: 418, author: 'ada', head: '3f9c2e1', base: 'main', mode: 'review', verdict: 'changes-requested', blockers: 1 });
    expect(String(args.summary)).not.toContain('\n');
  });

  test('a blocker on a security or invariants lane is critical; a draft is draft; replies are findings until posted', () => {
    expect(statusOf(withFinding(sampleReview(), 0, { lanes: ['security'] }))).toBe('critical');
    expect(statusOf({ ...sampleReview(), draft: true })).toBe('draft');
    expect(statusOf(replies())).toBe('findings');
    expect(statusOf(withThread(replies(), { status: 'posted' }))).toBe('clean');
  });
});

describe('page', () => {
  test('the page carries the data back exactly, escaped so PR text cannot close the script', () => {
    const data = replies();
    const hostile = withThread(
      { ...data, pr: { ...(isRecord(data.pr) ? data.pr : {}), title: 'Fix <b>bold</b> & more' } },
      { reply: 'ends the block </script><script>alert(1)</script>' }
    );
    const page = renderPage(TEMPLATE, hostile);
    const read = readJsonBlock(page, BLOCK_ID);
    expect(read?.kind === 'data' && isScriptSafe(read.raw)).toBe(true);
    expect(read?.kind === 'data' && read.data).toEqual(hostile);
    expect(page).toContain('<title>PR #52 replies — Fix &lt;b&gt;bold&lt;/b&gt; &amp; more</title>');
    expect(checkPage(page).errors).toEqual([]);
  });

  test('a hand-edited block with a raw "</" fails the check', () => {
    const page = renderPage(TEMPLATE, sampleReview()).replace('"summary": "', '"summary": "</div> ');
    expect(checkPage(page).errors).toContain('the data block holds an unescaped "</" or "<!--"');
  });

  test('relinking keeps the frontmatter and re-renders the body with the page link', () => {
    const saved = `---\ntitle: x\nstatus: findings\n---\n# stale body ${PAGE_TOKEN}\n`;
    const card = relinkCard(saved, replies(), 'pr-52-replies.html');
    expect(card).toStartWith('---\ntitle: x\nstatus: findings\n---\n# PR #52 replies: Count every call toward the rate limit');
    expect(card).toContain('[open the replies](pr-52-replies.html)');
    expect(card).not.toContain('stale body');
  });
});

describe('cli', () => {
  test('write refuses a card path that does not exist and writes no page', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'data.json'), JSON.stringify(replies()));
    const result = run('write', join(dir, 'data.json'), join(dir, 'missing.md'));
    expect(result.status).toBe(1);
    expect(result.err).toContain('no card at');
    expect(existsSync(join(dir, 'missing.html'))).toBe(false);
  });

  test('card prints the report_write arguments, and write links the saved card to its page', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'data.json'), JSON.stringify(replies()));
    const card = run('card', join(dir, 'data.json'));
    expect(card.status).toBe(0);
    const args: unknown = JSON.parse(card.out);
    const body = isRecord(args) ? String(args.body) : '';
    writeFileSync(join(dir, 'r.md'), `---\ntitle: x\nstatus: findings\npr: 52\nmode: reply\n---\n${body}`);
    const written = run('write', join(dir, 'data.json'), join(dir, 'r.md'));
    expect(written.status).toBe(0);
    expect(readFileSync(join(dir, 'r.md'), 'utf-8')).toContain('[open the replies](r.html)');
    expect(checkPage(readFileSync(join(dir, 'r.html'), 'utf-8')).errors).toEqual([]);
  });

  test('a card from another PR, or saved before the status changed, is refused', () => {
    const saved = `---\nstatus: findings\npr: 418\nmode: review\nverdict: changes-requested\nblockers: 1\n---\nbody ${PAGE_TOKEN}\n`;
    expect(cardMismatch(saved, sampleReview())).toBeNull();
    expect(cardMismatch(saved, replies())).toBe('the card is PR #418 (review), but the data is PR #52 (reply)');
    const fixed = rowsOf(sampleReview().findings).filter((finding) => finding.severity !== 'blocker');
    const conversation = rowsOf(sampleReview().conversation).filter((thread) => thread.finding !== 1);
    expect(cardMismatch(saved, { ...sampleReview(), findings: fixed, conversation, verdict: 'approve-with-fixes' })).toStartWith(
      'the card was saved with verdict: changes-requested, blockers: 1, but the data now gives verdict: approve-with-fixes, blockers: 0'
    );
  });

  test('bad JSON is a one-line error, not a stack trace', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'data.json'), '{ "kind": ');
    const result = run('card', join(dir, 'data.json'));
    expect(result.status).toBe(1);
    expect(result.err.trim().split('\n')).toHaveLength(1);
    expect(result.err).toStartWith('error: ');
  });
});

// A review the operator has started pasting: their comments on the PR, each in a pending or a submitted review.
const ON_PR = 'https://github.com/acme/shop/pull/418#discussion_r';
const operatorThread = (path: string, line: number, body: string, state: string, id: number, others: Data[] = []): Data => ({
  path,
  line,
  comments: { nodes: [...others, { author: { login: 'basem' }, body, url: `${ON_PR}${id}`, pullRequestReview: { state } }] }
});
const discussion = (threads: Data[]): Data => ({ data: { repository: { pullRequest: { reviews: { nodes: [] }, reviewThreads: { nodes: threads } } } } });

const pasting = (): Data => {
  const { raisedBy: _raisedBy, ...first } = rowsOf(sampleReview().findings)[0];
  return {
    ...sampleReview(),
    findings: [
      { ...first, id: 1, anchor: 'src/orders/edit.ts:22', comment: 'Stock is read before the lock.' },
      { ...first, id: 2, anchor: 'src/orders/edit.ts:30-31', comment: 'The lock comes after the read.' },
      { ...first, id: 3, anchor: 'src/orders/reserve.ts:41', comment: 'Reserve reads inside its lock.', github: { state: 'pending', url: `${ON_PR}77` } }
    ]
  };
};

const githubOf = (data: Data, id: number): unknown => rowsOf(data.findings).find((finding) => finding.id === id)?.github;

describe('sync with GitHub', () => {
  test('a comment with the same text is pending or posted, a changed one is stale, and line drift still matches', () => {
    const { data, unmatched } = syncGithub(
      pasting(),
      discussion([
        operatorThread('src/orders/edit.ts', 23, 'Stock is read  before the lock.\n', 'PENDING', 11),
        operatorThread('src/orders/edit.ts', 31, 'An older wording of the lock point.', 'COMMENTED', 12),
        operatorThread('src/elsewhere.ts', 5, 'Not from this review.', 'PENDING', 13)
      ]),
      'basem'
    );
    expect(githubOf(data, 1)).toEqual({ state: 'pending', url: `${ON_PR}11` });
    expect(githubOf(data, 2)).toEqual({ state: 'posted', url: `${ON_PR}12`, stale: true });
    // A finding no comment matches any more loses its old mark.
    expect(githubOf(data, 3)).toBeUndefined();
    expect(unmatched.map((comment) => comment.url)).toEqual([`${ON_PR}13`]);
    expect(validate(data).errors).toEqual([]);
  });

  test('text decides between two findings near the same line, and a comment far from the anchor does not match', () => {
    const { data } = syncGithub(
      pasting(),
      discussion([operatorThread('src/orders/edit.ts', 27, 'The lock comes after the read.', 'PENDING', 21), operatorThread('src/orders/edit.ts', 60, 'Stock is read before the lock.', 'PENDING', 22)]),
      'basem'
    );
    expect(githubOf(data, 2)).toEqual({ state: 'pending', url: `${ON_PR}21` });
    expect(githubOf(data, 1)).toBeUndefined();
  });

  test('a finding raised on someone else\'s thread matches the operator\'s reply in it, and other people\'s comments never match', () => {
    const raised = sampleReview();
    const first = rowsOf(raised.findings)[0];
    const bot = { author: { login: 'coderabbitai[bot]' }, body: 'Oversell', url: String(isRecord(first.raisedBy) ? first.raisedBy.url : '') };
    const { data } = syncGithub(
      raised,
      discussion([operatorThread('src/orders/other.ts', 99, 'Still on 3f9c2e1: something new.', 'PENDING', 31, [bot])]),
      'basem'
    );
    expect(githubOf(data, Number(first.id))).toEqual({ state: 'pending', url: `${ON_PR}31`, stale: true });
    expect(githubOf(syncGithub(raised, discussion([operatorThread('src/orders/other.ts', 99, 'x', 'PENDING', 41, [bot])]), 'grace').data, Number(first.id))).toBeUndefined();
  });

  test('an older comments result with no review per comment is pending when all the operator\'s reviews are', () => {
    const thread = { path: 'src/orders/edit.ts', line: 22, comments: { nodes: [{ author: { login: 'basem' }, body: 'Stock is read before the lock.', url: `${ON_PR}51` }] } };
    const pending = { data: { repository: { pullRequest: { reviews: { nodes: [{ author: { login: 'basem' }, state: 'PENDING' }] }, reviewThreads: { nodes: [thread] } } } } };
    expect(githubOf(syncGithub(pasting(), pending, 'basem').data, 1)).toEqual({ state: 'pending', url: `${ON_PR}51` });
  });

  test('the field is checked, and the card tags each finding and counts them', () => {
    expect(validate(withFinding(sampleReview(), 0, { github: { state: 'drafted', url: `${ON_PR}1` } })).errors).toEqual([
      'findings[0].github.state must be one of pending | posted, got "drafted"'
    ]);
    expect(validate(withFinding(sampleReview(), 0, { github: { state: 'pending', url: 'javascript:alert(1)' } })).errors).toHaveLength(1);
    const card = renderCard(withFinding(withFinding(sampleReview(), 0, { github: { state: 'pending', url: `${ON_PR}1` } }), 1, { github: { state: 'posted', url: `${ON_PR}2`, stale: true } }));
    expect(card).toContain('· pending');
    expect(card).toContain('· posted, older text');
    expect(card).toMatch(/\*\*On GitHub\*\* \d+ to paste · 1 pending · 1 posted · 1 with older text, re-paste/);
  });

  test('the sync command reads a saved tool result and rewrites only the github marks', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'data.json'), JSON.stringify(pasting()));
    const saved = discussion([operatorThread('src/orders/edit.ts', 22, 'Stock is read before the lock.', 'PENDING', 61)]);
    writeFileSync(join(dir, 'comments.txt'), `<untrusted-source label="github:pr_comments">\n${JSON.stringify(saved, null, 2)}\n</untrusted-source>\n`);
    const result = run('sync', join(dir, 'data.json'), join(dir, 'comments.txt'), 'basem');
    expect(result.status).toBe(0);
    expect(result.out).toStartWith('✓ 1 pending · 0 posted · 0 with older text · 2 to paste');
    const synced: unknown = JSON.parse(readFileSync(join(dir, 'data.json'), 'utf-8'));
    expect(isRecord(synced) ? githubOf(synced, 1) : null).toEqual({ state: 'pending', url: `${ON_PR}61` });
    expect(isRecord(synced) ? rowsOf(synced.findings).map((finding) => finding.comment) : []).toEqual(rowsOf(pasting().findings).map((finding) => finding.comment));
  });
});
