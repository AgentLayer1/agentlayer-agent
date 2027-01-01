import { todayDate } from '@/shared/date';
import type { HistorySession } from './cursor';
import { BUDGET, MIDDLE_MS, RECENT_MS } from './tiers';

const OUTCOME_CHARS = 1_500;
const TITLE_CHARS = 80;

/**
 * A session written out at the two depths a tier can take it: every turn, or the operator's messages and how it ended.
 */
export interface RenderedSession {
  id: string;
  lastActive: number;
  full: string;
  messages: string;
}

export interface Tiers {
  full: RenderedSession[];
  summary: RenderedSession[];
  messages: RenderedSession[];
  dropped: RenderedSession[];
}

const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max).trimEnd()}…` : value);

export const oneLine =(value: string): string => value.replace(/\s+/g, ' ').trim();

export const day = (epoch: number): string => todayDate(new Date(epoch));

export const bytesOf = (value: string): number => Buffer.byteLength(value, 'utf-8');

export const renderSession = (session: HistorySession): RenderedSession => {
  const turns = session.turns.filter((turn) => !turn.background && turn.text.trim());
  const firstPrompt = turns.find((turn) => turn.role === 'user')?.text ?? '';
  const title = oneLine(session.title ?? '') || clip(oneLine(firstPrompt), TITLE_CHARS) || 'Untitled session';
  const heading = [
    `## ${day(session.lastActive)} · ${title}`,
    `${session.host}${session.branch ? ` · branch ${session.branch}` : ''}`
  ].join('\n');
  const said = (role: 'user' | 'assistant', text: string) => `**${role === 'user' ? 'You' : 'Agent'}:** ${text.trim()}`;
  const outcome = turns.filter((turn) => turn.role === 'assistant').at(-1)?.text;
  return {
    id: session.id,
    lastActive: session.lastActive,
    full: [heading, ...turns.map((turn) => said(turn.role, turn.text))].join('\n\n'),
    messages: [
      heading,
      ...turns.filter((turn) => turn.role === 'user').map((turn) => said('user', turn.text)),
      ...(outcome ? [`**Outcome:** ${clip(outcome.trim(), OUTCOME_CHARS)}`] : [])
    ].join('\n\n')
  };
};

/**
 * What a session hands the summary: every turn while it's under six months old, its messages and outcome after that.
 */
export const summaryForm = (session: RenderedSession, now: number): string =>
  now - session.lastActive > MIDDLE_MS ? session.messages : session.full;

interface Used {
  full: number;
  summary: number;
  messages: number;
}

/**
 * Sorts a folder's sessions, newest first, into the depth each goes in at. A folder whose full text fits the full
 * budget goes in whole. Otherwise the last 30 days go in full until the budget is spent, sessions up to six months old
 * (and the recent ones past the full budget) go to the summary, older ones go in as messages and, once those are full,
 * to the summary in that short form, and what fits nowhere is dropped.
 */
export const tierSessions = (sessions: readonly RenderedSession[], now: number): Tiers => {
  const empty: Tiers = { full: [], summary: [], messages: [], dropped: [] };
  const newestFirst = [...sessions].sort((first, second) => second.lastActive - first.lastActive);
  if (newestFirst.reduce((sum, session) => sum + bytesOf(session.full), 0) <= BUDGET.FULL) {
    return { ...empty, full: newestFirst };
  }
  const placed = newestFirst.reduce(
    ({ tiers, used }: { tiers: Tiers; used: Used }, session) => {
      const age = now - session.lastActive;
      const size = bytesOf(session.full);
      const brief = bytesOf(session.messages);
      const into = (tier: keyof Tiers, spent: Partial<Used> = {}) => ({
        tiers: { ...tiers, [tier]: [...tiers[tier], session] },
        used: { ...used, ...spent }
      });
      if (age <= RECENT_MS && used.full + size <= BUDGET.FULL) {
        return into('full', { full: used.full + size });
      }
      if (age <= MIDDLE_MS && used.summary + size <= BUDGET.SUMMARY) {
        return into('summary', { summary: used.summary + size });
      }
      if (used.messages + brief <= BUDGET.MESSAGES) {
        return into('messages', { messages: used.messages + brief });
      }
      if (age > MIDDLE_MS && used.summary + brief <= BUDGET.SUMMARY) {
        return into('summary', { summary: used.summary + brief });
      }
      return into('dropped');
    },
    { tiers: empty, used: { full: 0, summary: 0, messages: 0 } }
  );
  return placed.tiers;
};
