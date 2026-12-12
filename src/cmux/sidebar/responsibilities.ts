import { liveWords } from '../../../mods/heartbeat/contract';
import { GROUP, LANE_DETAIL, LANE_TONE, STANDING_LABEL, STANDING_OF, type Group, type Tone } from '../../../mods/shared/lanes';
import { SCHEMA, type HomeEntry, type ResponsibilityItem } from './data';
import { shownHealth, type ShownHealth } from './heartbeat';
import { choiceButton, fact, heartbeatActions, sentAt } from './messages';
import { openSession } from './session';
import { ACCENT, GREEN, GREY, nowMs, openCard, ORANGE, pill, PURPLE, RED, when } from './style';
import { matchesQuery } from './view';

// A lane's tone in the sidebar's colours, on its pill and its card.
const TONE_COLOR: Readonly<Record<Tone, string>> = { bad: RED, warn: ORANGE, run: ACCENT, good: GREEN, quiet: GREY };

// The pill says what the row adds (Waiting, Running, Pilot, Paused…), else where the job stands (On, Needs you).
const pillText = (group: Group): string => {
  const detail = LANE_DETAIL[group];
  return detail ? `${detail.charAt(0).toUpperCase()}${detail.slice(1)}` : STANDING_LABEL[STANDING_OF[group]];
};

interface Placed {
  entry: HomeEntry;
  item: ResponsibilityItem;
}

// What's next first: what needs the operator, then what the heartbeat runs on its next wake, then by its next run, and
// what's paused last.
const rank = ({ item }: Placed): number =>
  item.group === 'needs-you' || item.group === 'error' ? 0 : item.isPaused ? 3 : item.isHeartbeatJob && !item.nextDueAt ? 1 : 2;
const byNext = (first: Placed, second: Placed): number =>
  rank(first) - rank(second) || (first.item.nextDueAt ?? '').localeCompare(second.item.nextDueAt ?? '') || first.item.title.localeCompare(second.item.title);

// A small icon at a card's top right, quiet until it's wanted: the pointer and its help say it taps, with no grey box.
const cardIcon = (symbol: string, help: string, onTap: () => void) =>
  Image(symbol).font(10).color('tertiary').padding(2).cursor('pointer').help(help).onTap(onTap);

// A next run already past means no heartbeat has picked it up.
const nextWords = (item: ResponsibilityItem): string =>
  item.isPaused
    ? 'paused'
    : item.nextDueAt
      ? Date.parse(item.nextDueAt) <= nowMs()
        ? 'overdue'
        : `next ${sentAt(item.nextDueAt)}`
      : item.isHeartbeatJob
        ? 'each wake'
        : '';

// What Take a look asks, for the lanes whose line is something the operator may have to act on.
const LOOK: Readonly<Record<string, string>> = {
  'needs-you': ' what does it need from me?',
  error: ' why did its last run fail?',
  waiting: ' what is it waiting on, and is it me?'
};

// Opens in the workspace the operator is in, as a proposal's Start does, unless that one is another agent's.
const talkItThrough = (entry: HomeEntry, item: ResponsibilityItem, ask: string) => () =>
  openSession(entry, `/${entry.plugin}:responsibilities About the ${item.name} responsibility:${ask}`, {}, 'selected');

// Run now and Pause type into a Claude tab in the home, or copy the CLI's command when none is free. A card stuck on
// something (it needs the operator, failed, or waits) leads with Take a look, which opens a session about it.
const actions = (entry: HomeEntry, item: ResponsibilityItem, color: string) => {
  const ask = LOOK[item.group];
  const verb = item.isPaused ? 'resume' : 'pause';
  return heartbeatActions(
    entry,
    [
      ...(item.isHeartbeatJob || item.isPaused
        ? []
        : [{ label: 'Run now', command: () => `/heartbeat run ${item.name}`, cli: () => `responsibility run ${item.name}`, main: true }]),
      { label: item.isPaused ? 'Resume' : 'Pause', command: () => `/heartbeat ${verb} ${item.name}`, cli: () => `responsibility ${verb} ${item.name}` }
    ],
    { lead: ask === undefined ? [] : [{ label: 'Take a look', onTap: talkItThrough(entry, item, ask), tint: color }] }
  );
};

const card = ({ entry, item }: Placed) => {
  const color = TONE_COLOR[LANE_TONE[item.group]];
  return openCard(
    VStack({ spacing: 5, alignment: 'leading' }, [
      HStack({ spacing: 6 }, [
        pill(pillText(item.group), color),
        Spacer({ minLength: 0 }),
        Text(() => nextWords(item)).font(10).color('tertiary').fixedSize('horizontal'),
        HStack({ spacing: 0 }, [
          ...(item.file ? [cardIcon('doc.text', 'Open its file', () => cmux('file.open', { path: item.file ?? '' }))] : []),
          cardIcon('gearshape', `Change it with ${entry.name}`, talkItThrough(entry, item, ''))
        ]).fixedSize()
      ]),
      Text(item.title).font(12).weight('semibold'),
      Text(`${item.line}${item.since ? ` since ${sentAt(item.since)}` : ''}`).font(11).color('secondary'),
      ...(item.owns ? [fact('target', item.owns, 'tertiary')] : []),
      ...(item.schedule ? [fact('calendar', item.schedule, 'tertiary')] : []),
      ...(item.lastRunAt ? [fact('clock.arrow.circlepath', `Last ran ${sentAt(item.lastRunAt)}`, 'tertiary')] : []),
      ...actions(entry, item, color)
    ]),
    color
  );
};

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

// What the shelf's lead card says of a heartbeat that isn't live, from the view's health at the entry's write.
const healthWords = (entry: HomeEntry, health: Exclude<ShownHealth, 'live'>): string => {
  const { stoppedAt, waiting } = entry.heartbeatState;
  if (health === 'no-runner') {
    const what = waiting.length === 0 ? 'work that needs a model waits' : `${plural(waiting.length, 'job')} wait${waiting.length === 1 ? 's' : ''}`;
    return `⏸ No runner: ${entry.name}’s heartbeat ticks, but ${what} for a Claude Code tab to run ${waiting.length > 1 ? 'them' : 'it'}.`;
  }
  if (health === 'stopped') {
    return `💔 ${entry.name}’s heartbeat stopped${stoppedAt ? ` at ${sentAt(stoppedAt)}` : ''}, so none of these run on their own.`;
  }
  if (health === 'gone') {
    return `💔 ${entry.name}’s heartbeat tab is gone, so none of these run on their own.`;
  }
  return `${entry.name}’s heartbeat isn’t running, so none of these run on their own.`;
};

// A heartbeat that isn't live comes first, with the one button that fixes it: a tab running /heartbeat.
const healthCard = (entry: HomeEntry, health: Exclude<ShownHealth, 'live'>) => {
  const color = entry.colors?.primary ?? PURPLE;
  return openCard(
    VStack({ spacing: 5, alignment: 'leading' }, [
      Text(healthWords(entry, health)).font(11).color('secondary'),
      HStack({ spacing: 4 }, [
        choiceButton(health === 'off' ? 'Start heartbeat' : 'Restart', () => openSession(entry, '/heartbeat'), color),
        Spacer({ minLength: 0 })
      ]).paddingTop(3)
    ]),
    color
  );
};

// A live heartbeat's one line, as the runner tab's band words it: what runs and for how long, then what comes next.
const liveLine = (entry: HomeEntry): string =>
  liveWords(entry.heartbeatState.running, entry.heartbeatState.next, nowMs(), sentAt).join(' · ');

const isOff = (item: ResponsibilityItem): boolean => item.group === GROUP.proposed;

// The heartbeat's health in a word, in the colour the shelf's title gives it.
const HEALTH_LOOK: Readonly<Record<ShownHealth, { word: string; color: string }>> = {
  live: { word: 'Live', color: GREEN },
  'no-runner': { word: 'No runner', color: ORANGE },
  stopped: { word: 'Stopped', color: RED },
  gone: { word: 'Stopped', color: RED },
  off: { word: 'Off', color: GREY }
};

// A section title as the Manager draws its sessions': an icon, the label in capitals and its count, here never folding;
// a word on the right when there is one.
const sectionTitle = (icon: string, color: () => string, label: string, count: () => number, right?: () => string) =>
  HStack({ spacing: 5 }, [
    Image(icon).font(9).color(color).frame({ width: 12 }),
    Text(label).font(10).weight('bold').color('secondary'),
    Text(() => String(count())).font(10).monospaced().color('tertiary'),
    Spacer(),
    ...(right ? [Text(right).font(10).weight('semibold').color(color)] : [])
  ])
    .paddingLeading(7)
    .paddingTrailing(10)
    .paddingTop(10)
    .paddingBottom(2)
    .frame({ maxWidth: 'infinity' });

// A job offered to turn on: what it would own and when it would run, and the one button, which talks it through.
const offCard = ({ entry, item }: Placed) =>
  openCard(
    VStack({ spacing: 5, alignment: 'leading' }, [
      Text(item.title).font(12).weight('semibold'),
      ...(item.owns ? [fact('target', item.owns, 'tertiary')] : []),
      ...(item.schedule ? [fact('calendar', item.schedule, 'tertiary')] : []),
      HStack({ spacing: 4 }, [
        choiceButton('Turn on', talkItThrough(entry, item, ' turn it on.'), entry.colors?.primary ?? PURPLE),
        Spacer({ minLength: 0 })
      ]).paddingTop(3)
    ])
  );

/** Whether the agent at `home` has a responsibility on duty, paused or offered. */
export const hasHeartbeats = (home: string): boolean =>
  Object.values(DATA.homes).some((entry) => entry.schema === SCHEMA && entry.home === home && (entry.responsibilities ?? []).length > 0);

/**
 * The Manager's heartbeats shelf for the agent `scope` names: a HEARTBEATS title with the heartbeat's health, what it
 * runs now, every responsibility on duty or paused, each card open, what's next first, then an OFF section of the ones
 * offered to turn on; all narrowed by what's typed in the search row. A button types `/heartbeat <verb> <name>` into one
 * of that agent's tabs (see `heartbeatActions`); Turn on opens a session that talks it through.
 */
export const heartbeatsShelf = (scope: () => string | undefined) => (query: () => string) => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  const inScope = computed(() => entries.filter((entry) => entry.home === scope()));
  const healths = computed(() => inScope().map((entry) => ({ entry, health: shownHealth(entry) })));
  const look = computed(() => HEALTH_LOOK[healths()[0]?.health ?? 'off']);
  // A heartbeat that isn't live says so only while a job on duty waits on it.
  const unwell = computed(() =>
    healths().flatMap(({ entry, health }) =>
      health !== 'live' && (entry.responsibilities ?? []).some((item) => !item.isPaused && !isOff(item)) ? [{ entry, health }] : []
    )
  );
  const live = computed(() => healths().flatMap(({ entry, health }) => (health === 'live' ? [entry] : [])));
  const matching = computed(() =>
    inScope()
      .flatMap((entry) => (entry.responsibilities ?? []).map((item): Placed => ({ entry, item })))
      .filter(({ item }) => matchesQuery(query(), item.name, item.title, item.owns, item.line))
  );
  const placed = computed(() => matching().filter(({ item }) => !isOff(item)).toSorted(byNext));
  const offered = computed(() =>
    matching()
      .filter(({ item }) => isOff(item))
      .toSorted((first, second) => first.item.title.localeCompare(second.item.title))
  );
  // The same gaps as the sessions under the same search row: four between cards.
  return VStack({ spacing: 4 }, [
    sectionTitle('heart.fill', () => look().color, 'HEARTBEATS', () => placed().length, () => look().word),
    ForEach({ items: unwell, key: ({ entry, health }) => `${entry.home}#${health}` }, (one) => healthCard(one().entry, one().health)),
    ForEach({ items: live, key: (entry) => `${entry.home}#live` }, (one) =>
      Text(() => liveLine(one())).font(11).color('secondary').paddingHorizontal(10)
    ),
    ForEach({ items: placed, key: ({ entry, item }) => `${entry.home}#${item.name}` }, (one) => card(one())),
    Text(() => (placed().length ? '' : query().trim() ? 'No matching heartbeats.' : 'No heartbeats on duty.'))
      .font(11)
      .color('tertiary')
      .paddingHorizontal(10),
    when(
      () => offered().length > 0,
      () =>
        VStack({ spacing: 4 }, [
          sectionTitle('power', () => GREY, 'OFF', () => offered().length),
          ForEach({ items: offered, key: ({ entry, item }) => `${entry.home}#${item.name}` }, (one) => offCard(one()))
        ])
    )
  ]);
};

