/**
 * The agent's server asking the operator before a call, for Codex. Codex hands its own prompts to a reviewer model once
 * `approvals_reviewer` is `auto_review`, and keeps rules that always reach a person for managed configs, so a home can't
 * hold one. A question a server asks, without opting in to review, still goes to the person.
 */
import { asksFor } from '@/home/settings-scope';
import { ASK_OPERATOR_FLAG, SETUP_ANSWERS, WIRING_WRITE } from '@/hooks/policy';

interface Question {
  message: string;
  requestedSchema: { type: 'object'; properties: Record<string, never> };
}
type Ask = (question: Question, options: { signal: AbortSignal; timeout: number }) => Promise<{ action: string }>;

/** An operator may be away from the desk; the library's own limit is a minute. */
const WAIT_MS = 24 * 60 * 60 * 1_000;
const SHOWN = 600;

const shown = (value: unknown): string => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}… (${text.length - SHOWN} more characters)` : text;
};

const questionFor = (tool: string, args: Record<string, unknown>): string =>
  [
    `Let the agent run ${tool}?`,
    ...Object.entries(args)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}: ${shown(value)}`)
  ].join('\n');

/** Whether this server asks before `tool`: one the home asks about, or one that writes the home's wiring. */
export const needsOperator = (settings: Record<string, unknown>, tool: string, rule: string): boolean =>
  process.argv.includes(ASK_OPERATOR_FLAG) &&
  (tool === WIRING_WRITE || tool === SETUP_ANSWERS || asksFor(settings, rule));

/** Throws unless the operator says yes. */
export const askOperator = async (
  tool: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  ask: Ask
): Promise<void> => {
  const { action } = await ask(
    { message: questionFor(tool, args), requestedSchema: { type: 'object', properties: {} } },
    { signal, timeout: WAIT_MS }
  );
  if (action !== 'accept') {
    throw new Error(`${tool} didn't run: the operator wasn't asked, or said no. Don't reach the same result another way; ask them in chat.`);
  }
};
