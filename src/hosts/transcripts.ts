import { isThrowawaySkill } from '../../mods/shared/background';
import { PLUGIN_NAME } from '@/config';
import { backgroundByText, isCaveatOnly, unkeptRun } from '@/hosts/adapters/claude/transcript';
import type { HostName } from '@/hosts/contract';
import type { TranscriptTurn } from '@/knowledge/types';
import { isRecord } from '@/shared/json-block';
import { readFileSync } from 'node:fs';

export type Extractor = (transcriptPath: string) => TranscriptTurn[];

/**
 * A session whose first prompt runs a throwaway skill is a throwaway thread, follow-ups and all: none of it is kept.
 */
const asThread = (turns: TranscriptTurn[], opensThrowaway: (turn: TranscriptTurn) => boolean): TranscriptTurn[] => {
  const first = turns.find((turn) => turn.role === 'user' && !isCaveatOnly(turn.text));
  return first && opensThrowaway(first) ? turns.map((turn) => ({ ...turn, background: true })) : turns;
};

/** Flatten a Claude Code content block (string or structured array) into text. */
function claudeContentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
    } else if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

/**
 * Claude Code transcript extractor. Reads the JSONL transcript at the given
 * path and returns only the user/assistant text turns — tool results,
 * non-text blocks, system-reminders, and slash-command artefacts are
 * filtered out.
 */
const claudeExtractor: Extractor = (transcriptPath) => {
  const turns: TranscriptTurn[] = [];
  const fileContent = readFileSync(transcriptPath, 'utf-8');
  // Claude Code stamps the record that opens each prompt with who started it and what it ran, and every record until
  // the next prompt belongs to it. A transcript from a host that doesn't stamp is judged from its text instead.
  const stamped = fileContent.includes('"turnOrigin"');
  let background = false;
  for (const line of fileContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let entry: unknown;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (!isRecord(entry)) continue;
    // Since 2.1.300, api-request records carry copies of the conversation's messages.
    if (typeof entry.type === 'string' && entry.type !== 'user' && entry.type !== 'assistant') continue;
    const msg = isRecord(entry.message) ? entry.message : entry;
    const role = typeof msg.role === 'string' ? msg.role : undefined;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = claudeContentToText(msg.content).trim();
    if (stamped && role === 'user' && typeof entry.turnOrigin === 'string') {
      const { origin } = entry;
      const run = unkeptRun(text, PLUGIN_NAME);
      const byPlugin =
        isRecord(origin) && origin.kind === 'plugin' && origin.name === PLUGIN_NAME && origin.asUser !== true;
      background = run !== undefined && (run.throwaway || byPlugin);
    }
    if (!text) continue;
    if (text.startsWith('<system-reminder>') || text.startsWith('<command-name>')) continue;

    // "<synthetic>" marks Claude Code's own notices (API errors, limits), not a model.
    const model = typeof msg.model === 'string' && !msg.model.startsWith('<') ? msg.model : undefined;
    // A lone local-command note is kept as a turn, so the cursor's turn count holds, and marked like a background run.
    const quiet = background || (role === 'user' && isCaveatOnly(text));
    turns.push({
      role,
      text,
      background: quiet,
      ...(role === 'assistant' && model ? { model } : {}),
      ...(role === 'user' && entry.isMeta === true ? { injected: true } : {})
    });
  }
  const opensThrowaway = (turn: TranscriptTurn) => unkeptRun(turn.text, PLUGIN_NAME)?.throwaway === true;
  if (stamped) {
    return asThread(turns, opensThrowaway);
  }
  const flags = backgroundByText(turns, PLUGIN_NAME);
  return asThread(
    turns.map((turn, index) => ({ ...turn, background: flags[index] })),
    opensThrowaway
  );
};

/**
 * Codex CLI rollout extractor. A rollout is JSONL, one record per line:
 * `response_item` records carrying `payload.type: "message"` and a role are the
 * turns, and each turn's `turn_context` record names the model behind it. Only
 * user/assistant text is a turn. Codex also writes the operator's project
 * instructions, its environment block, and every `$skill` expansion as
 * user-role messages, and its own preambles as `developer` — none of those is
 * something the operator said, so they are dropped like Claude's reminders.
 */
const CODEX_INJECTED_USER_PREFIXES = [
  '# AGENTS.md instructions',
  '<environment_context>',
  '<skill>',
  '<user_instructions>'
];

const CODEX_SKILL_NAME = /^<skill>\s*<name>([^<]*)<\/name>/;

const codexExtractor: Extractor = (transcriptPath) => {
  const turns: TranscriptTurn[] = [];
  let model: string | undefined;
  // A `$skill` expansion follows the operator's prompt that ran it; a throwaway skill's marks that prompt and its replies.
  let throwaway = false;
  for (const line of readFileSync(transcriptPath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let record: unknown;
    try {
      record = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(record) || !isRecord(record.payload)) continue;
    const { payload } = record;
    if (record.type === 'turn_context') {
      if (typeof payload.model === 'string') model = payload.model;
      continue;
    }
    if (record.type !== 'response_item' || payload.type !== 'message') continue;
    const role = payload.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = (Array.isArray(payload.content) ? payload.content : [])
      .map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!text) continue;
    const skill = role === 'user' ? CODEX_SKILL_NAME.exec(text)?.[1] : undefined;
    if (skill !== undefined && isThrowawaySkill(skill, PLUGIN_NAME)) {
      throwaway = true;
      const prompt = turns.findLastIndex((turn) => turn.role === 'user');
      const opened = turns[prompt];
      if (opened) {
        turns[prompt] = { ...opened, background: true };
      }
    }
    if (role === 'user' && CODEX_INJECTED_USER_PREFIXES.some((prefix) => text.startsWith(prefix))) continue;
    if (role === 'user') {
      throwaway = false;
    }
    const turn: TranscriptTurn = role === 'assistant' && model ? { role, text, model } : { role, text };
    turns.push(throwaway ? { ...turn, background: true } : turn);
  }
  return asThread(turns, (turn) => turn.background === true);
};

/**
 * Antigravity transcript extractor. A transcript is JSONL, one step per line: the operator's turns are `USER_INPUT`
 * steps whose text sits inside `<USER_REQUEST>` (metadata blocks follow it), and the model's are `PLANNER_RESPONSE`
 * steps with `content` (empty when the step only calls tools). Tool results, injected context and the host's own
 * messages are other step types.
 */
const antigravityExtractor: Extractor = (transcriptPath) =>
  readFileSync(transcriptPath, 'utf-8')
    .split('\n')
    .flatMap((line): TranscriptTurn[] => {
      let step: unknown;
      try {
        step = JSON.parse(line);
      } catch {
        return [];
      }
      if (!isRecord(step) || typeof step.content !== 'string') return [];
      if (step.type === 'USER_INPUT') {
        const text = (/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(step.content)?.[1] ?? '').trim();
        return text ? [{ role: 'user', text }] : [];
      }
      const text = step.content.trim();
      if (step.type !== 'PLANNER_RESPONSE' || !text) return [];
      return typeof step.model === 'string'
        ? [{ role: 'assistant', text, model: step.model }]
        : [{ role: 'assistant', text }];
    });

/**
 * Each host's transcript read into the operator's and the model's text turns, in order.
 */
export const EXTRACTORS: Record<HostName, Extractor> = {
  claude: claudeExtractor,
  codex: codexExtractor,
  antigravity: antigravityExtractor
};
