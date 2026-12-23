import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';
import { operatorTurns } from '@/knowledge/operator-turns';
import type { CaptureMode } from '@/knowledge/session-capture';
import { parseEntryHeaders } from '@/knowledge/session-format';
import type { PendingCapture, SessionIndex } from '@/knowledge/types';
import { todayDate } from '@/shared/date';
import { HOME_MARKER_FILES, RUNTIME_DIR, pluginName } from '@/shared/naming';

/**
 * A capture saves its block as pending, appends it, then saves the index. One that stops between any two steps must
 * leave the next capture of that session writing each turn exactly once.
 */
const HOME = mkdtempSync(resolve(tmpdir(), 'capture-replay-'));
const PRELOAD_HOME = process.env.AGENT_HOME;
process.env.AGENT_HOME = HOME;

const SESSIONS = resolve(HOME, 'knowledge', 'raw', 'sessions');
const INDEX = resolve(SESSIONS, 'index.json');
const transcriptPath = resolve(HOME, 'transcript.jsonl');

let captureSession: typeof import('@/knowledge/session-capture').captureSession;

const writeTranscript = (texts: string[]): void => {
  const lines = texts.map((text, index) =>
    JSON.stringify({ message: { role: index % 2 === 0 ? 'user' : 'assistant', content: text } })
  );
  writeFileSync(transcriptPath, lines.join('\n'), 'utf-8');
};
const messages = (count: number, tag = 'replay'): string[] =>
  Array.from({ length: count }, (_unused, index) => `${tag} message ${index + 1}`);

const capture = (sessionId: string, mode: CaptureMode = 'session-end') =>
  captureSession({ transcriptPath, cwd: HOME, sessionId, mode });
const readIndex = (): SessionIndex => JSON.parse(readFileSync(INDEX, 'utf-8')) as SessionIndex;
const dayFile = (): string => resolve(SESSIONS, `${todayDate()}.md`);
const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};
const occurrences = (text: string): number => readFileSync(dayFile(), 'utf-8').split(text).length - 1;

/** The index a capture leaves when it stops after its append and before its last save. */
const stoppedAfterAppend = (before: SessionIndex, sessionId: string, offset: number): SessionIndex => {
  const after = readIndex();
  const record = after.sessions[sessionId];
  const block = readFileSync(dayFile()).subarray(offset);
  const header = block.toString('utf-8').split('\n')[0] ?? '';
  const last = record?.blocks.at(-1);
  if (!record || !last) {
    throw new Error('the capture wrote no record');
  }
  const pending: PendingCapture = {
    file: `${last.date}.md`,
    offset,
    bytes: block.length,
    header,
    capture: {
      sessionId,
      date: last.date,
      cwd: record.cwd,
      from: (before.sessions[sessionId]?.captured_turns ?? 0) + 1,
      to: record.captured_turns,
      lastTurnFp: record.last_turn_fp,
      briefingStub: record.briefing
    }
  };
  return { ...before, pending };
};

beforeAll(async () => {
  mkdirSync(SESSIONS, { recursive: true });
  mkdirSync(resolve(HOME, RUNTIME_DIR), { recursive: true });
  writeFileSync(resolve(HOME, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
  ({ captureSession } = await import('@/knowledge/session-capture'));
});

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
  if (PRELOAD_HOME === undefined) delete process.env.AGENT_HOME;
  else process.env.AGENT_HOME = PRELOAD_HOME;
});

describe('a capture replayed after an interrupted write', () => {
  test('a later block that landed is recorded, not written again', async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-00000000aaaa';
    writeTranscript(messages(2));
    await capture(sessionId);
    const before = readIndex();
    const offset = sizeOf(dayFile());
    writeTranscript(messages(3));
    expect((await capture(sessionId)).saved).toBe(true);
    writeFileSync(INDEX, JSON.stringify(stoppedAfterAppend(before, sessionId, offset)));

    expect(await capture(sessionId)).toMatchObject({ saved: false, reason: 'no-new-turns' });
    expect(occurrences('replay message 3')).toBe(1);
    expect(readIndex()).toMatchObject({ sessions: { [sessionId]: { captured_turns: 3 } } });
    expect(readIndex().pending).toBeUndefined();
  });

  test('a first block that landed is recorded, not written again', async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-00000000bbbb';
    const before = readIndex();
    const offset = sizeOf(dayFile());
    writeTranscript(messages(2));
    expect((await capture(sessionId)).saved).toBe(true);
    writeFileSync(INDEX, JSON.stringify(stoppedAfterAppend(before, sessionId, offset)));

    expect(await capture(sessionId)).toMatchObject({ saved: false, reason: 'no-new-turns' });
    expect(occurrences(`[${sessionId}]`)).toBe(1);
  });

  test('a block that never landed is dropped, and its turns are written once', async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-00000000cccc';
    writeTranscript(messages(2, 'unlanded'));
    await capture(sessionId);
    const before = readIndex();
    const never: PendingCapture = {
      file: basename(dayFile()),
      offset: sizeOf(dayFile()),
      bytes: 64,
      header: `### Session (00:00) [${sessionId}] · never written`,
      capture: { sessionId, date: '2026-01-01', cwd: '~', from: 3, to: 3, lastTurnFp: 'x', briefingStub: '' }
    };
    writeFileSync(INDEX, JSON.stringify({ ...before, pending: never }));
    writeTranscript(messages(3, 'unlanded'));

    expect(await capture(sessionId)).toMatchObject({ saved: true, turns: 1 });
    expect(occurrences('unlanded message 3')).toBe(1);
    expect(readIndex().pending).toBeUndefined();
  });

  test('a block cut short mid-append is trimmed, and its turns are written once under a readable header', async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-000000001111';
    writeTranscript(messages(2, 'cut'));
    await capture(sessionId);
    const before = readIndex();
    const offset = sizeOf(dayFile());
    writeTranscript(messages(3, 'cut'));
    await capture(sessionId);
    const interrupted = stoppedAfterAppend(before, sessionId, offset);
    truncateSync(dayFile(), sizeOf(dayFile()) - 3);
    writeFileSync(INDEX, JSON.stringify(interrupted));

    expect(await capture(sessionId)).toMatchObject({ saved: true, turns: 1 });
    expect(occurrences('cut message 3')).toBe(1);
    const ranges = parseEntryHeaders(readFileSync(dayFile(), 'utf-8'))
      .filter((header) => header.sessionId === sessionId)
      .map((header) => `${header.from}-${header.to}`);
    expect(ranges).toEqual(['1-2', '3-3']);
  });

  test('a block cut inside a character of its header is trimmed, and the retry writes a readable header', async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-000000001112';
    writeTranscript(messages(2, 'midchar'));
    await capture(sessionId);
    const before = readIndex();
    const offset = sizeOf(dayFile());
    writeTranscript(messages(3, 'midchar'));
    await capture(sessionId);
    const interrupted = stoppedAfterAppend(before, sessionId, offset);
    const insideCharacter = readFileSync(dayFile()).subarray(offset).indexOf(Buffer.from('·', 'utf-8')) + 1;
    expect(insideCharacter, 'the header carries a two-byte character').toBeGreaterThan(1);
    truncateSync(dayFile(), offset + insideCharacter);
    writeFileSync(INDEX, JSON.stringify(interrupted));

    expect(await capture(sessionId)).toMatchObject({ saved: true, turns: 1 });
    expect(readFileSync(dayFile(), 'utf-8')).not.toContain('\uFFFD');
    const ranges = parseEntryHeaders(readFileSync(dayFile(), 'utf-8'))
      .filter((header) => header.sessionId === sessionId)
      .map((header) => `${header.from}-${header.to}`);
    expect(ranges).toEqual(['1-2', '3-3']);
  });

  test("a heartbeat tab's looks are never written; the operator's own turns in that tab are", async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-000000002222';
    const look = [
      { role: 'user', content: '<command-message>agentlayer:proposals</command-message>\n<command-name>/agentlayer:proposals</command-name>' },
      { role: 'user', content: 'Base directory for this skill: /plugin/skills/proposals\n\n# Heartbeat: keep Proposals full' },
      { role: 'assistant', content: 'heartbeat-look: nothing new worth proposing.' }
    ];
    const write = (messages: { role: string; content: string }[]) =>
      writeFileSync(transcriptPath, messages.map((message) => JSON.stringify({ message })).join('\n'), 'utf-8');
    write(look);
    expect(await capture(sessionId)).toMatchObject({ saved: false, reason: 'background-only' });
    write([...look, { role: 'user', content: 'heartbeat-tab ask: what is due today?' }, { role: 'assistant', content: 'Two tasks.' }]);
    expect(await capture(sessionId)).toMatchObject({ saved: true });
    expect(occurrences('heartbeat-tab ask: what is due today?')).toBe(1);
    expect(occurrences('heartbeat-look: nothing new worth proposing.')).toBe(0);
  });

  test("a background run is known by the host's record of who started its prompt, so only it is dropped", async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-000000003333';
    const plugin = { kind: 'plugin', name: pluginName() };
    const look = '<command-message>' + pluginName() + ':proposals</command-message>\n<command-name>/x</command-name>';
    const upgrade = '<command-message>' + pluginName() + ':upgrade</command-message>\n<command-name>/x</command-name>';
    const records = [
      { origin: plugin, turnOrigin: 'system', message: { role: 'user', content: look } },
      { origin: plugin, isMeta: true, message: { role: 'user', content: 'Base directory for this skill: /plugin/skills/proposals' } },
      { message: { role: 'assistant', content: 'look-run: a reply worded any way at all.' } },
      { origin: { ...plugin, asUser: true }, turnOrigin: 'system', message: { role: 'user', content: 'queued-ask: merge main in.' } },
      { message: { role: 'assistant', content: 'queued-ask: merged.' } },
      { origin: plugin, turnOrigin: 'system', message: { role: 'user', content: upgrade } },
      { message: { role: 'assistant', content: 'upgrade-run: one migration applied.' } },
      { origin: { kind: 'human' }, turnOrigin: 'human', message: { role: 'user', content: 'human-ask: what is due today?' } },
      { message: { role: 'assistant', content: 'human-ask: two tasks.' } }
    ];
    writeFileSync(transcriptPath, records.map((record) => JSON.stringify(record)).join('\n'), 'utf-8');
    expect(await capture(sessionId)).toMatchObject({ saved: true });
    expect(occurrences('look-run:')).toBe(0);
    expect(occurrences('Base directory for this skill')).toBe(0);
    expect(occurrences('queued-ask:'), 'a prompt queued as the operator\'s own words').toBe(2);
    expect(occurrences('upgrade-run:'), 'a run started by a button the operator pressed').toBe(1);
    expect(occurrences('human-ask:')).toBe(2);
  });

  test("text the host injected into a user turn is kept under its own label, never as the operator's words", async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-000000004a4a';
    const records = [
      { origin: { kind: 'human' }, turnOrigin: 'human', message: { role: 'user', content: 'injected-check: review it.' } },
      { isMeta: true, message: { role: 'user', content: 'Review target: injected-body' } },
      { message: { role: 'assistant', content: 'injected-check: reviewing.' } },
      {
        isMeta: true,
        origin: { kind: 'peer' },
        turnOrigin: 'peer',
        message: { role: 'user', content: 'Another Claude session sent a message: no, that is wrong' }
      },
      { message: { role: 'assistant', content: 'injected-check: noted.' } }
    ];
    writeFileSync(transcriptPath, records.map((record) => JSON.stringify(record)).join('\n'), 'utf-8');
    expect(await capture(sessionId)).toMatchObject({ saved: true, turns: 5 });
    expect(occurrences('**Host:** Review target: injected-body')).toBe(1);
    expect(occurrences('**Host:** Another Claude session')).toBe(1);
    const typed = operatorTurns(readFileSync(dayFile(), 'utf-8')).filter((turn) => turn.sessionId === sessionId);
    expect(typed.map((turn) => turn.text)).toEqual(['injected-check: review it.']);
  });

  describe('the ask skill', () => {
    const human = { origin: { kind: 'human' }, turnOrigin: 'human' };
    const ask = (question: string) =>
      `<command-message>${pluginName()}:ask</command-message>\n<command-name>/${pluginName()}:ask</command-name>\n<command-args>${question}</command-args>`;
    const askBody = 'Base directory for this skill: /plugin/skills/ask\n\n# Ask';
    const write = (records: object[]) =>
      writeFileSync(transcriptPath, records.map((record) => JSON.stringify(record)).join('\n'), 'utf-8');

    test('a session opened by an ask is a throwaway thread: the ask, its follow-ups and their answers are never written', async () => {
      write([
        { ...human, message: { role: 'user', content: ask('thread-ask: tallest building?') } },
        { isMeta: true, message: { role: 'user', content: askBody } },
        { message: { role: 'assistant', content: 'thread-answer: Burj Khalifa [1].' } },
        { ...human, message: { role: 'user', content: 'thread-follow-up: and the second?' } },
        { message: { role: 'assistant', content: 'thread-answer: Merdeka 118 [1].' } }
      ]);
      expect(await capture('1a2b3c4d-0000-4000-8000-000000005555')).toMatchObject({ saved: false, reason: 'background-only' });
    });

    test('an ask in the middle of a session drops only its own exchange', async () => {
      write([
        { ...human, message: { role: 'user', content: 'mid-work: fix the importer.' } },
        { message: { role: 'assistant', content: 'mid-work: fixed.' } },
        { ...human, message: { role: 'user', content: ask('mid-ask: cups in a liter?') } },
        { isMeta: true, message: { role: 'user', content: askBody } },
        { message: { role: 'assistant', content: 'mid-answer: about 4.2.' } },
        { ...human, message: { role: 'user', content: 'mid-work: now run the tests.' } },
        { message: { role: 'assistant', content: 'mid-work: all pass.' } }
      ]);
      expect(await capture('1a2b3c4d-0000-4000-8000-000000006666')).toMatchObject({ saved: true });
      expect(occurrences('mid-work:')).toBe(4);
      expect(occurrences('mid-ask:')).toBe(0);
      expect(occurrences('mid-answer:')).toBe(0);
    });

    test('a transcript that records no origins is judged from its text the same way', async () => {
      writeTranscript([]);
      const lines = [
        { role: 'user', content: 'plain-work: draft the email.' },
        { role: 'assistant', content: 'plain-work: drafted.' },
        { role: 'user', content: ask('plain-ask: what is tao?') },
        { role: 'user', content: askBody },
        { role: 'assistant', content: 'plain-answer: the way.' },
        { role: 'user', content: 'plain-work: send it.' },
        { role: 'assistant', content: 'plain-work: sent.' }
      ];
      writeFileSync(transcriptPath, lines.map((message) => JSON.stringify({ message })).join('\n'), 'utf-8');
      expect(await capture('1a2b3c4d-0000-4000-8000-000000007777')).toMatchObject({ saved: true });
      expect(occurrences('plain-work:')).toBe(4);
      expect(occurrences('plain-ask:')).toBe(0);
      expect(occurrences('plain-answer:')).toBe(0);
    });

    test("another skill's command keeps its exchange", async () => {
      write([
        { ...human, message: { role: 'user', content: ask('x').replaceAll(':ask', ':briefing') } },
        { message: { role: 'assistant', content: 'briefing-reply: three things today.' } }
      ]);
      expect(await capture('1a2b3c4d-0000-4000-8000-000000008888')).toMatchObject({ saved: true });
      expect(occurrences('briefing-reply:')).toBe(1);
    });
  });

  test("Claude Code 2.1.331's own record of a heartbeat look is recognised, so a change in its format fails here", async () => {
    // Every field as that version wrote it; only the content is invented.
    const fixture = readFileSync(resolve(import.meta.dir, '..', 'hosts', 'adapters', 'claude', 'fixtures', 'claude-code-2.1.331-heartbeat-look.jsonl'), 'utf-8');
    writeFileSync(transcriptPath, fixture.replaceAll('agentlayer', pluginName()), 'utf-8');
    expect(await capture('1a2b3c4d-0000-4000-8000-000000004444')).toMatchObject({ saved: true });
    expect(occurrences('fixture-look:')).toBe(0);
    expect(occurrences('fixture-ask: what is due today?')).toBe(1);
    expect(occurrences('fixture-answer: two tasks.')).toBe(1);
  });

  test('a turn rewritten before the replay is written in its new form', async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-00000000dddd';
    writeTranscript(messages(2, 'revised'));
    await capture(sessionId);
    const before = readIndex();
    const offset = sizeOf(dayFile());
    writeTranscript(messages(3, 'revised'));
    await capture(sessionId);
    writeFileSync(INDEX, JSON.stringify(stoppedAfterAppend(before, sessionId, offset)));
    writeTranscript([...messages(2, 'revised'), 'revised message 3, edited']);

    expect((await capture(sessionId)).saved).toBe(true);
    expect(occurrences('revised message 3, edited')).toBe(1);
  });

  test('turns after a rewrite to a shorter transcript are kept, whatever older blocks the day file holds', async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-00000000eeee';
    writeTranscript(messages(5, 'compact'));
    await capture(sessionId, 'pre-compact');
    writeTranscript(messages(2, 'fresh'));
    await capture(sessionId);
    writeTranscript(messages(5, 'fresh'));

    expect(await capture(sessionId)).toMatchObject({ saved: true, turns: 3 });
    expect(occurrences('fresh message 5')).toBe(1);
  });

  test('an index that agrees with the day file still captures only the new turns', async () => {
    const sessionId = '1a2b3c4d-0000-4000-8000-00000000ffff';
    writeTranscript(messages(2, 'agree'));
    await capture(sessionId);
    writeTranscript(messages(4, 'agree'));
    expect(await capture(sessionId)).toMatchObject({ saved: true, turns: 2 });
  });
});
