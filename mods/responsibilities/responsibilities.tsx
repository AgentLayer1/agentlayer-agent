import { atom, read, update } from 'claude-code';
import type { EngineInterface, On } from 'claude-code';

import { LANE_DETAIL, LANE_ORDER, LANE_TONE, RUNNING_LANES, STANDING_LABEL, STANDING_OF, STANDINGS, type Group, type Tone } from '../shared/lanes';
import { armDue } from '../heartbeat/responsibilities';
import { cliArgv, cliError } from '../shared/cli';
import type { PaneCard, ResponsibilityPane } from '../types';

const PANE = 'responsibilities';
const TITLE = 'Responsibilities';
const EMPTY: ResponsibilityPane = { card: '', cards: [], stamp: '', note: '', details: false, beat: '' };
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
  if (card.group === 'proposed') {
    return 'off until you switch it on: open it, then p';
  }
  const since = card.waitingSince ?? card.runningSince;
  return `${card.line}${since ? ` since ${clock(since, now)}` : ''}`;
};

// Whether a heartbeat runs these, and how often, from its own record: the one line that says what is happening.
async function heartbeatLine($: EngineInterface): Promise<string> {
  const text = await $.fs.read(`${await $.session.root()}/.state/heartbeat.json`).catch(() => '');
  const every = (() => {
    try {
      const data: unknown = JSON.parse(text);
      return typeof data === 'object' && data !== null && 'everyMinutes' in data && typeof data.everyMinutes === 'number' ? data.everyMinutes : 0;
    } catch {
      return 0;
    }
  })();
  return every ? `The heartbeat is on, waking every ${every}m.` : 'No heartbeat is running: /heartbeat in one tab starts it.';
}

async function load($: EngineInterface): Promise<void> {
  const [listed, stamp, beatLine] = await Promise.all([
    runCli($, ['responsibility', 'list', '--json']).catch(() => '[]'),
    whatChanged($),
    heartbeatLine($)
  ]);
  await update($, pane, (current) => ({ ...current, cards: parseCards(listed), stamp, beat: beatLine }));
}

// Every file the pane draws from, by name and time: the ledger, the home's own job files (a pause, a grant, a job taken
// on) and the heartbeat's own record (bound or turned off in another tab). Any difference, a file gone included,
// reloads it.
async function whatChanged($: EngineInterface): Promise<string> {
  const root = await $.session.root();
  const listed = await Promise.all(
    ['.state/responsibilities', 'extensions/responsibilities', '.state'].map(async (folder) =>
      (await $.fs.list(`${root}/${folder}`).catch(() => []))
        .filter((entry) => folder !== '.state' || entry.name === 'heartbeat.json')
        .map((entry) => `${folder}/${entry.name}:${entry.mtimeMs}`)
    )
  );
  return listed.flat().sort().join('|');
}

async function watch($: EngineInterface): Promise<void> {
  watching?.cancel();
  watching = $.clock.every(FRESH_MS, () => void refreshIfChanged($));
}

async function refreshIfChanged($: EngineInterface): Promise<void> {
  const [{ stamp }, now] = await Promise.all([read($, pane), whatChanged($)]);
  if (now !== stamp) {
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
  await update($, pane, (current) => ({ ...current, card: name, note: '', details: false }));
}

async function toggleDetails($: EngineInterface): Promise<void> {
  await update($, pane, (current) => ({ ...current, details: !current.details }));
}

async function talk($: EngineInterface, name: string): Promise<void> {
  await $.prompt.fill({ text: `About the ${name} responsibility: `, mode: 'replace' });
}

/** What `/heartbeat responsibilities …` does: opens the pane, on one job by name or prefix, or runs, pauses or resumes one. */
export async function responsibilitiesCommand($: EngineInterface, args: string): Promise<{ text?: string }> {
  const [first = '', ...rest] = args.trim().split(/\s+/);
  const verb = VERBS.find((item) => item === first);
  if (verb) {
    const name = rest.join(' ');
    return { text: name ? await act($, verb, name) : `Usage: /heartbeat responsibilities ${verb} <name>` };
  }
  if (!first) {
    return open($, '');
  }
  await load($);
  const name = matchName((await read($, pane)).cards, first);
  return open($, name, name ? '' : `No single responsibility matches "${first}".`);
}

export const registerResponsibilities = (on: On): void => {
  on('ui.close', { id: PANE }, async ($, e, next) => {
    watching?.cancel();
    watching = undefined;
    return next(e);
  });

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e);
    const [{ cards, card: shown, note, details, beat: beatLine }, now] = await Promise.all([read($, pane), $.clock.now()]);
    const width = Math.max(24, e.props.bodyColumns);
    const card = cards.find((item) => item.name === shown);
    const noteRow = note ? <Text color="yellow">{clip(note, width)}</Text> : null;

    if (!card) {
      // Three groups, each in the lanes' own order, so what needs the operator leads and a waiting job sits by a running one.
      const lanes = STANDINGS.map((standing) => ({
        standing,
        items: LANE_ORDER.flatMap((lane) => (STANDING_OF[lane] === standing ? cards.filter((item) => item.group === lane) : []))
      })).filter(({ items }) => items.length);
      return (
        <Box flexDirection="column">
          <Text dimColor>Jobs the heartbeat keeps doing for you, on their own.</Text>
          <Text dimColor>{beatLine}</Text>
          {noteRow}
          {cards.length === 0 ? <Text dimColor>None yet: add one in extensions/responsibilities/.</Text> : null}
          {lanes.map(({ standing, items }) => (
            <Box flexDirection="column" marginTop={1}>
              <Text weight="semibold">{`${STANDING_LABEL[standing]} · ${items.length}`}</Text>
              {items.map((item) => {
                const next = clock(item.nextDueAt, now);
                const detail = LANE_DETAIL[item.group];
                return (
                  <Button key={`resp:${item.name}`} plain onPress={() => showCard($, item.name)}>
                    <Box flexDirection="column">
                      <Box gap={1}>
                        <Text color={laneColor(item.group)}>{item.dot}</Text>
                        <Text>{clip(item.title, width - 4 - detail.length)}</Text>
                        {detail ? <Text color={laneColor(item.group)} dimColor={LANE_TONE[item.group] === 'quiet'}>{detail}</Text> : null}
                      </Box>
                      <Box paddingLeft={2}>
                        <Text dimColor>{clip(`${nowLine(item, now)}${next ? ` · next ${next}` : ''}`, width - 2)}</Text>
                      </Box>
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
    const row = (label: string, value: string | undefined, color?: 'magenta') =>
      value ? (
        <Box gap={1}>
          <Box width={9} flexShrink={0}>
            <Text dimColor>{label}</Text>
          </Box>
          <Text color={color}>{value}</Text>
        </Box>
      ) : null;
    const when = [card.scheduleText || card.schedule, card.nextDueAt ? `next ${clock(card.nextDueAt, now)}` : ''].filter(Boolean).join(' · ');
    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text color={laneColor(card.group)}>{card.dot}</Text>
          <Text weight="semibold">{card.title}</Text>
        </Box>
        <Text dimColor>{[STANDING_LABEL[STANDING_OF[card.group]], LANE_DETAIL[card.group], card.name].filter(Boolean).join(' · ')}</Text>
        {noteRow}
        {card.owns ? (
          <Box marginTop={1}>
            <Text>{card.owns}</Text>
          </Box>
        ) : null}
        <Box flexDirection="column" marginTop={1}>
          {row('now', nowLine(card, now))}
          {row('runs', when)}
        </Box>
        {card.history.length ? (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>last runs</Text>
            {card.history.slice(0, 3).map((run) => (
              <Box gap={1}>
                <Text dimColor>{clock(run.at, now)}</Text>
                <Text color={outcomeColor(run.outcome)}>{run.outcome}</Text>
                <Text>{clip(run.line, Math.max(8, width - 18))}</Text>
              </Box>
            ))}
          </Box>
        ) : null}
        {details ? (
          <Box flexDirection="column" marginTop={1}>
            {row('done when', card.doneWhen)}
            {row('tools', card.tools.join(', '))}
            {row('commands', card.commands.join(', '))}
            {row('granted', card.grants.join(', '), 'magenta')}
            {row('review', card.review)}
            {card.files.map((file) => (
              <Text dimColor>{file}</Text>
            ))}
          </Box>
        ) : null}
        <Box gap={1} marginTop={1} flexWrap="wrap">
          {/* Only a job that's on can run now; a request left on one that's off would fire the moment it's switched on. */}
          {card.handler || !RUNNING_LANES.includes(card.group) ? null : (
            <Button key="resp:run" hotkey="r" variant="primary" label="Run now" onPress={() => pressed($, 'run', card.name)} />
          )}
          {card.group === 'retired' || card.group === 'invalid' ? null : (
            <Button
              key="resp:pause"
              hotkey="p"
              label={card.group === 'proposed' ? 'Switch on' : paused ? 'Resume' : 'Pause'}
              onPress={() => pressed($, paused ? 'resume' : 'pause', card.name)}
            />
          )}
          <Button key="resp:talk" hotkey="t" label="Talk" onPress={() => talk($, card.name)} />
          <Button key="resp:details" hotkey="d" label={details ? 'Less' : 'Details'} onPress={() => toggleDetails($)} />
          <Button key="resp:back" hotkey="b" label="Back" onPress={() => showCard($, '')} />
        </Box>
      </Box>
    );
  });
};

const TONE_COLOR: Readonly<Record<Tone, 'red' | 'yellow' | 'blue' | 'green' | undefined>> = {
  bad: 'red',
  warn: 'yellow',
  run: 'blue',
  good: 'green',
  quiet: undefined
};
const laneColor = (group: Group) => TONE_COLOR[LANE_TONE[group]];

const outcomeColor = (outcome: string): 'red' | 'yellow' | 'green' | undefined =>
  outcome === 'changed' ? 'green' : outcome === 'waiting' ? 'yellow' : outcome === 'needs-you' || outcome === 'error' ? 'red' : undefined;

