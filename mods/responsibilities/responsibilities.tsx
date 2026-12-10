import { atom, read, update } from 'claude-code';
import type { EngineInterface, On } from 'claude-code';

import { LANE_LABEL, LANE_ORDER, type Group } from '../shared/lanes';
import { armDue } from '../heartbeat/responsibilities';
import { RESPONSIBILITIES_FEATURE } from '../shared/catalog';
import { cliArgv, cliError } from '../shared/cli';
import type { PaneCard, ResponsibilityPane } from '../types';

const PANE = 'responsibilities';
const TITLE = 'Responsibilities';
const EMPTY: ResponsibilityPane = { card: '', cards: [], stamp: 0, note: '' };
const pane = atom({ plugin: 'agentlayer', key: 'responsibilityPane' } as const, EMPTY);
// The heartbeat's own record, read to know whether this tab is the heartbeat; heartbeat.tsx owns it.
const beat = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, { owner: '' });

// The ledger changes when a run starts or ends, a job is paused, or a request lands; the pane looks every 2 seconds.
const FRESH_MS = 2000;
const CLI_TIMEOUT_MS = 60_000;
const VERBS = ['run', 'pause', 'resume'] as const;
type Verb = (typeof VERBS)[number];

let watching: { cancel: () => void } | undefined;

async function runCli($: EngineInterface, args: readonly string[]): Promise<string> {
  const { exitCode, stdout, stderr } = await $.process.run(cliArgv($.plugin.root, args), {
    cwd: await $.session.root(),
    timeoutMs: CLI_TIMEOUT_MS
  });
  if (exitCode !== 0) {
    throw cliError(stderr, args, exitCode);
  }
  return stdout;
}

const isCard = (value: unknown): value is PaneCard =>
  typeof value === 'object' && value !== null && 'name' in value && typeof value.name === 'string' && 'group' in value;

const parseCards = (stdout: string): PaneCard[] => {
  try {
    const data: unknown = JSON.parse(stdout);
    return Array.isArray(data) ? data.filter(isCard) : [];
  } catch {
    return [];
  }
};

/** A name, or a prefix of exactly one name; '' for anything else. */
const matchName = (cards: readonly PaneCard[], wanted: string): string => {
  const query = wanted.trim().toLowerCase();
  const exact = cards.find((card) => card.name === query);
  const prefixed = cards.filter((card) => card.name.startsWith(query));
  return exact?.name ?? (query && prefixed.length === 1 ? (prefixed[0]?.name ?? '') : '');
};

// The machine's own clock: `16:30` today, `Dec 9 16:30` another day.
const clock = (iso: string | undefined, now: number): string => {
  if (!iso) {
    return '';
  }
  const at = new Date(iso);
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  return at.toDateString() === new Date(now).toDateString()
    ? time
    : `${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time}`;
};

const clip = (text: string, width: number): string => (text.length > width ? `${text.slice(0, Math.max(1, width - 1))}…` : text);

const nowLine = (card: PaneCard, now: number): string => {
  const since = card.waitingSince ?? card.runningSince;
  return `${card.line}${since ? ` since ${clock(since, now)}` : ''}`;
};

async function load($: EngineInterface): Promise<void> {
  const cards = parseCards(await runCli($, ['responsibility', 'list', '--json']).catch(() => '[]'));
  const stamp = await newestChange($);
  await update($, pane, (current) => ({ ...current, cards, stamp }));
}

// The newest write in the ledger's folder, so the pane reloads only when something changed.
async function newestChange($: EngineInterface): Promise<number> {
  const folder = `${await $.session.root()}/.state/responsibilities`;
  const entries = await $.fs.list(folder).catch(() => []);
  return Math.max(0, ...entries.map((entry) => entry.mtimeMs));
}

async function watch($: EngineInterface): Promise<void> {
  watching?.cancel();
  watching = $.clock.every(FRESH_MS, () => void refreshIfChanged($));
}

async function refreshIfChanged($: EngineInterface): Promise<void> {
  const [{ stamp }, newest] = await Promise.all([read($, pane), newestChange($)]);
  if (newest > stamp) {
    await load($);
  }
}

async function open($: EngineInterface, card: string, note = ''): Promise<{ text?: string }> {
  await update($, pane, (current) => ({ ...current, card, note }));
  const placed = await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true });
  if (!placed.isPlaced) {
    return { text: `The responsibilities pane can't open here: ${placed.reason}` };
  }
  await load($);
  await watch($);
  return {};
}

async function act($: EngineInterface, verb: Verb, name: string): Promise<string> {
  const said = await runCli($, ['responsibility', verb, name]).then(
    (stdout) => stdout.trim(),
    (error: unknown) => (error instanceof Error ? error.message : String(error))
  );
  // In the heartbeat's own tab a run starts now; anywhere else the request waits for its next check.
  if (verb === 'run' && (await read($, beat)).isHeartbeat === true) {
    armDue($, 0);
  }
  await load($);
  return said;
}

async function pressed($: EngineInterface, verb: Verb, name: string): Promise<void> {
  const said = await act($, verb, name);
  await update($, pane, (current) => ({ ...current, note: said }));
}

async function showCard($: EngineInterface, name: string): Promise<void> {
  await update($, pane, (current) => ({ ...current, card: name, note: '' }));
}

async function talk($: EngineInterface, name: string): Promise<void> {
  await $.prompt.fill({ text: `About the ${name} responsibility: `, mode: 'replace' });
}

async function command($: EngineInterface, args: string): Promise<{ text?: string }> {
  const [first = '', ...rest] = args.trim().split(/\s+/);
  const verb = VERBS.find((item) => item === first);
  if (verb) {
    const name = rest.join(' ');
    return { text: name ? await act($, verb, name) : `Usage: /responsibilities ${verb} <name>` };
  }
  if (first === 'reload') {
    await runCli($, ['responsibility', 'reload']).catch(() => '');
    await load($);
    return { text: 'Reloaded the responsibilities.' };
  }
  if (!first) {
    return open($, '');
  }
  await load($);
  const name = matchName((await read($, pane)).cards, first);
  return open($, name, name ? '' : `No single responsibility matches "${first}".`);
}

export const registerResponsibilities = (on: On): void => {
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    await Promise.all(RESPONSIBILITIES_FEATURE.commands.map((item) => $.command.register(item)));
    return next(e);
  });

  on('command.run', { command: 'responsibilities' }, async ($, e) => command($, e.args));

  on('ui.close', { id: PANE }, async ($, e, next) => {
    watching?.cancel();
    watching = undefined;
    return next(e);
  });

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e);
    const [{ cards, card: shown, note }, now] = await Promise.all([read($, pane), $.clock.now()]);
    const width = Math.max(24, e.props.bodyColumns);
    const card = cards.find((item) => item.name === shown);
    const noteRow = note ? <Text dimColor>{clip(note, width)}</Text> : null;

    if (!card) {
      const lanes = LANE_ORDER.map((lane) => ({ lane, items: cards.filter((item) => item.group === lane) })).filter(({ items }) => items.length);
      return (
        <Box flexDirection="column">
          {noteRow}
          {cards.length === 0 ? <Text dimColor>No responsibilities yet. Add one in extensions/responsibilities/.</Text> : null}
          {lanes.map(({ lane, items }) => (
            <Box flexDirection="column" marginTop={1}>
              <Text weight="semibold">{`${LANE_LABEL[lane]} · ${items.length}`}</Text>
              {items.map((item) => {
                const next = clock(item.nextDueAt, now);
                return (
                  <Button key={`resp:${item.name}`} plain onPress={() => showCard($, item.name)}>
                    <Box gap={1}>
                      <Text color={laneColor(item.group)}>{item.dot}</Text>
                      <Text>{item.name}</Text>
                      <Text dimColor>{clip(nowLine(item, now), Math.max(8, width - item.name.length - (next ? 12 : 4)))}</Text>
                      {next ? <Text dimColor>{`· ${next}`}</Text> : null}
                    </Box>
                  </Button>
                );
              })}
            </Box>
          ))}
        </Box>
      );
    }

    const paused = card.group === 'paused' || card.group === 'proposed';
    const fact = (label: string, value: string | undefined) =>
      value ? (
        <Box gap={1}>
          <Text dimColor>{label}</Text>
          <Text>{value}</Text>
        </Box>
      ) : null;
    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text color={laneColor(card.group)}>{card.dot}</Text>
          <Text weight="semibold">{card.title}</Text>
          <Text dimColor>{`(${card.name}) · ${LANE_LABEL[card.group]}`}</Text>
        </Box>
        <Text>{nowLine(card, now)}</Text>
        {noteRow}
        <Box flexDirection="column" marginTop={1}>
          {card.owns ? <Text>{card.owns}</Text> : null}
          {fact('done when', card.doneWhen)}
          {fact('schedule', card.scheduleText || card.schedule)}
          {fact('next', clock(card.nextDueAt, now))}
          {fact('last run', clock(card.lastRunAt, now))}
          {fact('speaks', card.engage)}
          {fact('tools', card.tools.join(', '))}
          {fact('commands', card.commands.join(', '))}
          {card.grants.length ? (
            <Box gap={1}>
              <Text dimColor>granted</Text>
              <Text color="magenta">{card.grants.join(', ')}</Text>
            </Box>
          ) : null}
          {fact('review', card.review)}
        </Box>
        {card.history.length ? (
          <Box flexDirection="column" marginTop={1}>
            <Text weight="semibold">Last runs</Text>
            {card.history.map((run) => (
              <Box gap={1}>
                <Text dimColor>{clock(run.at, now)}</Text>
                <Text color={outcomeColor(run.outcome)}>{run.outcome}</Text>
                <Text>{clip(run.line, Math.max(8, width - 20))}</Text>
              </Box>
            ))}
          </Box>
        ) : null}
        <Box flexDirection="column" marginTop={1}>
          {card.files.map((file) => (
            <Text dimColor>{file}</Text>
          ))}
        </Box>
        <Box gap={2} marginTop={1}>
          {card.handler ? null : <Button key="resp:run" hotkey="r" variant="primary" label="Run now" onPress={() => pressed($, 'run', card.name)} />}
          <Button
            key="resp:pause"
            hotkey="p"
            label={paused ? 'Resume' : 'Pause'}
            onPress={() => pressed($, paused ? 'resume' : 'pause', card.name)}
          />
          <Button key="resp:talk" hotkey="t" label="Talk to it" onPress={() => talk($, card.name)} />
          <Button key="resp:back" hotkey="b" label="Back" onPress={() => showCard($, '')} />
        </Box>
      </Box>
    );
  });
};

const laneColor = (group: Group): 'red' | 'yellow' | 'green' | undefined =>
  group === 'needs-you' || group === 'error'
    ? 'red'
    : group === 'waiting' || group === 'paused'
      ? 'yellow'
      : group === 'running' || group === 'active' || group === 'pilot'
        ? 'green'
        : undefined;

const outcomeColor = (outcome: string): 'red' | 'yellow' | 'green' | undefined =>
  outcome === 'changed' ? 'green' : outcome === 'waiting' ? 'yellow' : outcome === 'needs-you' || outcome === 'error' ? 'red' : undefined;

