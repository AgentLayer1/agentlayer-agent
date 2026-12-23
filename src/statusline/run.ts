/**
 * The CLI's `statusline`: Claude Code's or Antigravity's status-line JSON in on stdin, the rendered rows out.
 * Runs on every render tick, so it stays clear of the home resolution and settings walk the
 * rest of the CLI does: the folder comes from the payload, the emoji from the launch
 * directory's IDENTITY.md, the branch from one bounded git call, the palette from Claude Code's
 * theme setting and the heartbeat from its view (small file reads, plus one `defaults` call when
 * the theme is `auto`). For Antigravity it also records an open approval prompt in the home's live state, and with
 * `--title` prints the terminal title instead.
 * Never fails the host: a payload it cannot read renders nothing and exits 0.
 */
import {
  renderStatusLine,
  type StatusLineHeartbeat,
  type StatusLineOptions,
  type StatusLinePayload
} from '@/statusline/render';
import { statusLineSetting } from '@/statusline/setting';
import { terminalTheme } from '@/statusline/theme';
import { dataDirOf } from '@/shared/naming';
import { emojiIn } from '@/shared/persona';
import { homeOfSession } from '@/shared/settings-env';
import { readText } from '@/shared/text';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const GIT_TIMEOUT_MS = 1000;

/** The current branch, or empty when the directory is not a repository or git does not answer in time. */
const currentBranch =(dir: string): string => {
  try {
    const proc = spawnSync('git', ['-c', 'core.useBuiltinFSMonitor=false', 'branch', '--show-current'], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: GIT_TIMEOUT_MS,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    });
    return proc.status === 0 ? proc.stdout.trim() : '';
  } catch {
    return '';
  }
};

/** The `**Emoji:**` field of the launch directory's IDENTITY.md, when the session runs from an agent home. */
const identityEmoji =(dir: string | undefined): string | undefined => {
  if (!dir) return undefined;
  try {
    return emojiIn(readText(resolve(dir, 'IDENTITY.md'))) || undefined;
  } catch {
    return undefined;
  }
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/**
 * The home's heartbeat view as far as the status line reads it, one small file read; null outside a home or when the
 * file is missing or doesn't read.
 */
export const readHeartbeat = (dir: string | undefined): StatusLineHeartbeat | null => {
  if (!dir) {
    return null;
  }
  try {
    const data: unknown = JSON.parse(readFileSync(resolve(dataDirOf(dir), 'cache', 'heartbeat.json'), 'utf-8'));
    if (typeof data !== 'object' || data === null || typeof Reflect.get(data, 'tickedAt') !== 'string') {
      return null;
    }
    const runner: unknown = Reflect.get(data, 'runner');
    const offAt: unknown = Reflect.get(data, 'offAt');
    return {
      tickedAt: String(Reflect.get(data, 'tickedAt')),
      runner: typeof runner === 'object' && runner !== null ? { live: Reflect.get(runner, 'live') === true } : null,
      ...(typeof offAt === 'string' ? { offAt } : {}),
      waiting: strings(Reflect.get(data, 'waiting'))
    };
  } catch {
    return null;
  }
};

/** What the session's folder, and the project it was launched in, add to the line. */
export const folderOptions = (dir: string | undefined, projectDir = dir): StatusLineOptions => ({
  branch: dir ? currentBranch(dir) : '',
  emoji: identityEmoji(projectDir),
  theme: terminalTheme(projectDir),
  heartbeat: readHeartbeat(projectDir)
});

const parse = <T>(raw: string): T | undefined => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
};

/** What Antigravity's status-line payload says about its session beyond what the footer shows. */
interface AntigravityStatus {
  product?: string;
  conversation_id?: string;
  conversation_title?: string;
  agent_state?: string;
  tool_confirmation_pending?: boolean;
}

/**
 * Antigravity's approval prompt fires no hook, but it reruns the status line, so the session in a home is recorded as
 * waiting on a permission here. Never in the way of the footer.
 */
const notePrompt = async (payload: AntigravityStatus & Pick<StatusLinePayload, 'cwd'>, projectDir: string | undefined): Promise<void> => {
  const sessionId = payload.conversation_id;
  if (payload.product !== 'antigravity' || !sessionId || !projectDir) {
    return;
  }
  try {
    const home = homeOfSession({ workspacePaths: [projectDir], cwd: payload.cwd });
    if (!home) {
      return;
    }
    const [{ liveStateDirOf }, { liveStateOf, promptState, writeLive }] = await Promise.all([
      import('@/config'),
      import('@/live/live')
    ]);
    const dir = liveStateDirOf(home);
    const state = promptState(
      payload.tool_confirmation_pending === true,
      liveStateOf('antigravity', sessionId, dir),
      payload.agent_state === 'idle'
    );
    if (state !== null) {
      writeLive('antigravity', sessionId, state, new Date(), dir);
    }
  } catch {
    return;
  }
};

/** Antigravity's terminal title: the conversation's, so the tab (and the cmux card it names) reads like a Claude one. */
const windowTitle = (payload: AntigravityStatus): string =>
  payload.conversation_title?.replace(/\s+/g, ' ').trim() || 'Antigravity';

// Seconds between Claude Code's reruns of the status line, beside its own events.
const REFRESH_SECONDS = 30;

/** Awaited so the caller can exit right after: a pipe write is not guaranteed to have flushed when it returns. */
const print = (text: string): Promise<number> => Bun.write(Bun.stdout, text);

/**
 * `--setting` prints the settings entry that runs this very script, for init and upgrade to
 * merge; otherwise the footer: two lines in Claude Code, one in Antigravity.
 */
export const runStatusLine = async (args: string[], cliPath: string): Promise<void> => {
  if (args.includes('--setting')) {
    // Claude Code reruns the line only on this session's own events; the heartbeat's state changes in another tab.
    const statusLine = { ...statusLineSetting(cliPath), refreshInterval: REFRESH_SECONDS };
    await print(`${JSON.stringify({ statusLine }, null, 2)}\n`);
    return;
  }
  const raw = await Bun.stdin.text();
  const payload = parse<StatusLinePayload & AntigravityStatus>(raw);
  if (!payload) return;
  if (args.includes('--title')) {
    await print(windowTitle(payload));
    return;
  }
  const dir = payload.workspace?.current_dir ?? payload.cwd;
  const projectDir = payload.workspace?.project_dir ?? dir;
  await notePrompt(payload, projectDir);
  await print(
    renderStatusLine(payload, { ...folderOptions(dir, projectDir), oneRow: payload.product === 'antigravity' })
  );
};
