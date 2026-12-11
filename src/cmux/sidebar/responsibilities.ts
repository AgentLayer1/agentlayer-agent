import { LANE_DETAIL, LANE_TONE, STANDING_LABEL, STANDING_OF, type Group, type Tone } from '../../../mods/shared/lanes';
import { SCHEMA, type HomeEntry, type ResponsibilityItem } from './data';
import { heartbeatRoute } from './heartbeat';
import { choiceButton, fact, heartbeatActions, sentAt } from './messages';
import { openSession } from './session';
import { ACCENT, GREEN, GREY, nowMs, openCard, ORANGE, pill, PURPLE, RED } from './style';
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

// Run now and Pause show while a heartbeat can take them, and nothing when none can. A card stuck on something (it
// needs the operator, failed, or waits) leads with Take a look, which opens a session about it, heartbeat or not.
const actions = (entry: HomeEntry, item: ResponsibilityItem, color: string) => {
  const ask = LOOK[item.group];
  return heartbeatActions(
    entry,
    [
      ...(item.isHeartbeatJob || item.isPaused
        ? []
        : [{ label: 'Run now', command: () => `/heartbeat responsibilities run ${item.name}`, main: true }]),
      { label: item.isPaused ? 'Resume' : 'Pause', command: () => `/heartbeat responsibilities ${item.isPaused ? 'resume' : 'pause'} ${item.name}` }
    ],
    { hint: false, lead: ask === undefined ? [] : [{ label: 'Take a look', onTap: talkItThrough(entry, item, ask), tint: color }] }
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

// With no heartbeat running nothing on the shelf runs on its own, so that comes first, with the one button that fixes it.
const startCard = (entry: HomeEntry) => {
  const color = entry.colors?.primary ?? PURPLE;
  return openCard(
    VStack({ spacing: 5, alignment: 'leading' }, [
      Text(`${entry.name}’s heartbeat isn’t running, so none of these run on their own.`).font(11).color('secondary'),
      HStack({ spacing: 4 }, [choiceButton('Start heartbeat', () => openSession(entry, '/heartbeat'), color), Spacer({ minLength: 0 })]).paddingTop(3)
    ]),
    color
  );
};

/** Whether the agent at `home` has a responsibility on duty or paused. */
export const hasHeartbeats = (home: string): boolean =>
  Object.values(DATA.homes).some((entry) => entry.schema === SCHEMA && entry.home === home && (entry.responsibilities ?? []).length > 0);

/**
 * The Manager's heartbeats shelf: every responsibility on duty or paused for the agent `scope` names, each card open,
 * what's next first, narrowed by what's typed in the search row. A button types `/heartbeat responsibilities <verb>
 * <name>` into that agent's heartbeat.
 */
export const heartbeatsShelf = (scope: () => string | undefined) => (query: () => string) => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  const inScope = computed(() => entries.filter((entry) => entry.home === scope()));
  const stopped = computed(() =>
    inScope().filter((entry) => (entry.responsibilities ?? []).some((item) => !item.isPaused) && heartbeatRoute(entry.heartbeat) === null)
  );
  const placed = computed(() =>
    inScope()
      .flatMap((entry) => (entry.responsibilities ?? []).map((item): Placed => ({ entry, item })))
      .filter(({ item }) => matchesQuery(query(), item.name, item.title, item.owns, item.line))
      .toSorted(byNext)
  );
  // The same gaps as the sessions under the same search row: ten above the first card, four between cards.
  return VStack({ spacing: 4 }, [
    ForEach({ items: stopped, key: (entry) => `${entry.home}#start` }, (one) => startCard(one())),
    ForEach({ items: placed, key: ({ entry, item }) => `${entry.home}#${item.name}` }, (one) => card(one())),
    Text(() => (placed().length ? '' : query().trim() ? 'No matching heartbeats.' : 'No heartbeats on duty.'))
      .font(11)
      .color('tertiary')
      .paddingHorizontal(10)
  ]).paddingTop(10);
};

