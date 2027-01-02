/**
 * The agent's server asking the operator before a call, for Codex. Codex hands its own prompts to a reviewer model once
 * `approvals_reviewer` is `auto_review`, and keeps rules that always reach a person for managed configs, so a home can't
 * hold one. A question a server asks, without opting in to review, still goes to the person.
 */
import { FOLDERS } from '@/config';
import { SETUP_ANSWERS, WIRING_WRITE, wiringTarget } from '@/hooks/policy';
import { isRecord } from '@/shared/json-block';
import { readTextIfExists } from '@/shared/text';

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

/**
 * Each value a JSON file holds, on a line with where it sits. Two shapes never read the same: a list's entries end their
 * place with `[]`, and a key that holds more than a name is quoted.
 */
const entriesOf = (value: unknown, place: string[] = []): string[] => {
  if (isRecord(value) && Object.keys(value).length > 0) {
    return Object.entries(value).flatMap(([key, inner]) =>
      entriesOf(inner, [...place, /^[\w$-]+$/.test(key) ? key : JSON.stringify(key)])
    );
  }
  const at = place.join('.');
  return Array.isArray(value) && value.length > 0
    ? value.map((entry) => `${at}[]: ${JSON.stringify(entry)}`)
    : [`${at}: ${JSON.stringify(value)}`];
};

const parsed = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return undefined;
  }
};

/** What a write would do to the home's wiring, never cut short: a JSON file's entries that go and come, or the whole file. */
const wiringChange = (path: string, content: string): string[] => {
  const target = wiringTarget(path, FOLDERS.HOME);
  const [before, after] = [parsed(target && readTextIfExists(target)), parsed(content)];
  if (before === undefined || after === undefined) {
    return [`content: ${content}`];
  }
  const [old, next] = [entriesOf(before), entriesOf(after)];
  const changes = [
    ...old.filter((entry) => !next.includes(entry)).map((entry) => `- ${entry}`),
    ...next.filter((entry) => !old.includes(entry)).map((entry) => `+ ${entry}`)
  ];
  return changes.length > 0 ? changes : ['It holds the same entries as now.'];
};

/** The questions a new operator meets, in words that say what a yes does; any other tool is asked about by its name. */
const QUESTIONS = new Map([
  [WIRING_WRITE, 'Let the agent change its own settings?'],
  [SETUP_ANSWERS, 'Save your setup answers in the agent’s settings?']
]);
const SETUP_LABELS = new Map([
  ['agent_name', 'Agent’s name'],
  ['home_timezone', 'Home time zone'],
  ['code_path', 'Your main code folder'],
  ['writable_folder', 'Folder the agent may change files in']
]);

const questionFor = (tool: string, args: Record<string, unknown>): string => {
  const { path, content } = args;
  const labelled = (key: string): string => (tool === SETUP_ANSWERS ? SETUP_LABELS.get(key) : undefined) ?? key;
  const details =
    tool === WIRING_WRITE && typeof path === 'string' && typeof content === 'string'
      ? [`path: ${path}`, ...wiringChange(path, content)]
      : Object.entries(args)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => `${labelled(key)}: ${shown(value)}`);
  return [QUESTIONS.get(tool) ?? `Let the agent run ${tool}?`, ...details].join('\n');
};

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
