import { badge, kindFilter } from 'cmux-custom-manager/components';
import { HEALTH, liveWords } from '../../../mods/heartbeat/contract';
import { LANE_DETAIL, LANE_TONE, STANDING_LABEL, STANDING_OF, type Group, type Tone } from '../../../mods/shared/lanes';
import { SCHEMA, type HeartbeatPlace, type HomeEntry, type ResponsibilityItem } from './data';
import { goToTab, shownHealth, type ShownHealth } from './heartbeat';
import { buttonRow, choiceButton, fact, heartbeatActions, RESULT_MS, sentAt } from './messages';
import { openSession } from './session';
import { ACCENT, CARD_TINT, categoryKind, chevron, GREEN, GREY, nowMs, openCard, ORANGE, pill, RED, when } from './style';
import { matchesQuery } from './view';

// A lane's tone in the sidebar's colours, on its pill and its card.
export const TONE_COLOR: Readonly<Record<Tone, string>> = { bad: RED, warn: ORANGE, calm: ACCENT, good: GREEN, quiet: GREY };

// The pill says what the row adds (Waiting, Running, Pilot, Paused…), else where the job stands (On, Needs you).
const pillText = (group: Group): string => {
  const detail = LANE_DETAIL[group];
  return detail ? `${detail.charAt(0).toUpperCase()}${detail.slice(1)}` : STANDING_LABEL[STANDING_OF[group]];
};

interface Placed {
  entry: HomeEntry;
  item: ResponsibilityItem;
}

// What's next first: what needs the operator, then what the heartbeat runs on its next wake, then by its next run.
const rank = ({ item }: Placed): number =>
  STANDING_OF[item.group] === 'needs-you' ? 0 : item.isHeartbeatJob && !item.nextDueAt ? 1 : 2;
const byNext = (first: Placed, second: Placed): number =>
  rank(first) - rank(second) || (first.item.nextDueAt ?? '').localeCompare(second.item.nextDueAt ?? '') || first.item.title.localeCompare(second.item.title);

const categoryBadge = (category: string) => {
  const { color, icon } = categoryKind(category);
  return HStack({ spacing: 0 }, [badge(() => ({ key: category, text: category, icon, fg: color, bg: `${color}26`, flexible: false })), Spacer({ minLength: 0 })]);
};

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
      : (item.cadence ?? '');

// What Take a look asks, for the lanes whose line is something the operator may have to act on.
const LOOK: Readonly<Record<string, string>> = {
  'needs-you': ' what does it need from me?',
  error: ' why did its last run fail?',
  waiting: ' what is it waiting on, and is it me?'
};

interface Talk {
  /** Its tab, once cmux shows the session; absent while it opens. */
  place?: HeartbeatPlace;
  words: string;
}

// The sessions a card opened lately, by home and job, until cmux shows them: a second tap meanwhile would open another.
const [asked, setAsked] = signal<Readonly<Record<string, number>>>({});
const ASKED_MS = 20_000;
const askedKey = (entry: HomeEntry, item: ResponsibilityItem): string => `${entry.home}#${item.name}`;

/**
 * The session open about a job, one its card started: cmux names a session by its first prompt, which names the job, and
 * it runs in the job's home. Its tab and whether it waits on the operator, or that it's opening; null when there's none.
 */
const talkAbout = (entry: HomeEntry, item: ResponsibilityItem): Talk | null => {
  const words = `About the ${item.name} responsibility:`;
  const live = (data.workspaces() ?? []).flatMap((workspace) =>
    (workspace.agents ?? []).flatMap((agent) => {
      const tab = workspace.tabs.find((candidate) => candidate.id === agent.panelId);
      const isAbout =
        agent.status !== 'ended' &&
        (agent.directory ?? tab?.directory) === entry.home &&
        [agent.title, tab?.latestPrompt].some((text) => text?.includes(words));
      return isAbout && tab?.surfaceId
        ? [
            {
              place: { surfaceId: tab.surfaceId, workspaceId: workspace.id },
              words: agent.status === 'working' ? 'Working in its session' : 'Waiting on you in its session'
            }
          ]
        : [];
    })
  )[0];
  // The clock is read only for a card just tapped, so the rest don't redraw with every tick.
  const tapped = asked()[askedKey(entry, item)];
  return live ?? (tapped !== undefined && nowMs() - tapped < ASKED_MS ? { words: 'Opening its session…' } : null);
};

// Opens in the workspace the operator is in, as a proposal's Start does, unless that one is another agent's. A session
// already open about the job comes forward instead, so a second tap never starts a second one.
const talkItThrough = (entry: HomeEntry, item: ResponsibilityItem, ask: string) => () => {
  const talk = talkAbout(entry, item);
  if (talk) {
    if (talk.place) {
      goToTab(talk.place);
    }
    return;
  }
  setAsked({ ...asked(), [askedKey(entry, item)]: nowMs() });
  openSession(entry, `/${entry.plugin}:responsibilities About the ${item.name} responsibility:${ask}`, {}, 'selected');
};

// A Run now the heartbeat hasn't run yet, for as long as the card's last line says it was requested. A check never shows
// as running, so without this its button stays through the wait. The clock is read last, so other cards don't redraw with it.
const runRequested = (entry: HomeEntry, item: ResponsibilityItem): boolean => {
  const last = (entry.activity ?? []).find((action) => action.target === item.name);
  return (
    last?.verb === 'run' &&
    last.status === 'requested' &&
    (!item.lastRunAt || Date.parse(last.at) > Date.parse(item.lastRunAt)) &&
    nowMs() - Date.parse(last.at) < RESULT_MS
  );
};

// Run now and Pause run in the home's console. A card stuck on something (it needs the operator, failed, or waits) leads
// with Take a look, which opens a session about it; a failed one offers Clear in Pause's place, for a failure that needs
// nothing, so its row stays three buttons wide.
const actions = (entry: HomeEntry, item: ResponsibilityItem, color: string, open: () => boolean) => {
  const ask = LOOK[item.group];
  const verb = item.isPaused ? 'resume' : 'pause';
  return heartbeatActions(
    entry,
    [
      // A job running now, or asked to run, has nothing to run; a second tap would only ask again.
      ...(item.isHeartbeatJob || item.isPaused || item.group === 'running'
        ? []
        : [
            {
              label: 'Run now',
              cli: () => `responsibility run ${item.name} --exact`,
              main: true,
              shown: () => !runRequested(entry, item)
            }
          ]),
      item.group === 'error'
        ? { label: 'Clear', cli: () => `responsibility clear ${item.name} --exact` }
        : { label: item.isPaused ? 'Resume' : 'Pause', cli: () => `responsibility ${verb} ${item.name} --exact` }
    ],
    {
      tint: color,
      target: item.name,
      lead: ask === undefined ? [] : [{ label: 'Take a look', onTap: talkItThrough(entry, item, ask) }],
      open
    }
  );
};

// How strongly an open card takes its colour: the Manager's open inbox card's.
const OPEN_TINT = '1f';

// A card folds as an inbox card does. Folded, its line clipped to two lines over what it owns, its schedule and its last
// run; tapped open, the whole line and its buttons. What its last action came to shows either way, since the sidebar
// redraws folded once the action lands. One that needs the operator starts open, its buttons showing.
const card = ({ entry, item }: Placed) => {
  const color = TONE_COLOR[LANE_TONE[item.group]];
  const [open, setOpen] = signal(STANDING_OF[item.group] === 'needs-you');
  const toggle = () => setOpen(!open());
  const line = `${item.line}${item.since ? ` since ${sentAt(item.since)}` : ''}`;
  return VStack({ spacing: 5, alignment: 'leading' }, [
    HStack({ spacing: 6 }, [
      pill(pillText(item.group), color),
      Spacer({ minLength: 0 }),
      Text(() => nextWords(item)).font(10).color('tertiary').fixedSize('horizontal'),
      HStack({ spacing: 0 }, [
        ...(item.file ? [cardIcon('doc.text', 'Open its file', () => cmux('file.open', { path: item.file ?? '' }))] : []),
        cardIcon('gearshape', `Change it with ${entry.name}`, talkItThrough(entry, item, ''))
      ]).fixedSize(),
      chevron(open)
        .padding(2)
        .cursor('pointer')
        .help(() => (open() ? 'Fold it' : 'Open it'))
        .onTap(toggle)
    ]),
    VStack({ spacing: 5, alignment: 'leading' }, [
      Text(item.title).font(12).weight('semibold'),
      when(open, () => Text(line).font(11).color('secondary')),
      when(
        () => !open(),
        () => Text(line).font(11).color('secondary').lineLimit(2).truncation('tail')
      ),
      ...(item.owns ? [fact('target', item.owns, 'tertiary')] : []),
      ...(item.schedule ? [fact('calendar', item.schedule, 'tertiary')] : []),
      ...(item.lastRunAt ? [fact('clock.arrow.circlepath', `Last ran ${sentAt(item.lastRunAt)}`, 'tertiary')] : []),
      ...(item.category ? [categoryBadge(item.category)] : [])
    ])
      .frame({ maxWidth: 'infinity', alignment: 'leading' })
      .cursor('pointer')
      .onTap(toggle),
    ...actions(entry, item, color, open)
  ])
    .paddingHorizontal(10)
    .paddingVertical(8)
    .background(() => `${color}${open() ? OPEN_TINT : CARD_TINT}`)
    .cornerRadius(10)
    .frame({ maxWidth: 'infinity', alignment: 'leading' });
};


// A live heartbeat's one line, as the runner tab's band words it: what runs and for how long, then what comes next.
export const liveLine = (entry: HomeEntry): string =>
  liveWords(entry.heartbeatState.running, entry.heartbeatState.next, nowMs(), sentAt).join(' · ');

// Where a job stands, as every surface groups it: off is paused or offered to turn on.
const isOff = (item: ResponsibilityItem): boolean => STANDING_OF[item.group] === 'off';

// The heartbeat's health in a word, in the tone the shelf's title gives it.
export const HEALTH_LOOK: Readonly<Record<ShownHealth, { word: string; tone: Tone }>> = {
  [HEALTH.live]: { word: 'Live', tone: 'good' },
  [HEALTH.noRunner]: { word: 'No runner', tone: 'warn' },
  [HEALTH.stopped]: { word: 'Stopped', tone: 'bad' },
  gone: { word: 'Stopped', tone: 'bad' },
  [HEALTH.off]: { word: 'Off', tone: 'quiet' }
};

// A section title as the Manager draws its sessions': an icon, the label in capitals and its count, here never folding;
// what it says on the right after them.
const sectionTitle = (icon: string, color: () => string, label: string, count: () => number, trailing: View[] = []) =>
  HStack({ spacing: 5 }, [
    Image(icon).font(9).color(color).frame({ width: 12 }),
    Text(label).font(10).weight('bold').color('secondary'),
    Text(() => String(count())).font(10).monospaced().color('tertiary'),
    Spacer(),
    ...trailing
  ])
    .paddingLeading(7)
    .paddingTrailing(10)
    .paddingTop(10)
    .paddingBottom(2)
    .frame({ maxWidth: 'infinity' });

// A job offered to turn on: what it would own and when it would run, and the one button, which talks it through. While
// a session about it is open the card turns blue, says where that session stands, and its button goes to it (none while
// it opens); it leaves OFF once the job is on.
const offCard = ({ entry, item, talk }: Placed & { talk: Talk | null }) => {
  const color = talk ? ACCENT : TONE_COLOR[LANE_TONE[item.group]];
  return openCard(
    VStack({ spacing: 5, alignment: 'leading' }, [
      ...(talk ? [HStack({ spacing: 6 }, [pill('Turning on', color), Spacer({ minLength: 0 })])] : []),
      Text(item.title).font(12).weight('semibold'),
      ...(talk ? [Text(talk.words).font(11).color('secondary')] : []),
      ...(item.owns ? [fact('target', item.owns, 'tertiary')] : []),
      ...(item.schedule ? [fact('calendar', item.schedule, 'tertiary')] : []),
      ...(item.category ? [categoryBadge(item.category)] : []),
      ...(talk && !talk.place
        ? []
        : [buttonRow([choiceButton(talk ? 'Go to it' : 'Turn on', talkItThrough(entry, item, ' turn it on.'), color)])])
    ]),
    color
  );
};

/** Whether the agent at `home` has a responsibility on duty, paused or offered. */
export const hasHeartbeats = (home: string): boolean =>
  Object.values(DATA.homes).some((entry) => entry.schema === SCHEMA && entry.home === home && (entry.responsibilities ?? []).length > 0);

/**
 * The Manager's heartbeats shelf for the agent `scope` names: a HEARTBEATS title tinted by the heartbeat's health, every
 * responsibility on duty, each card folded unless it needs the operator, what's next first, then an OFF section of the
 * ones paused or offered to turn on; all narrowed by what's typed in the search row. The heartbeat's own status is the
 * home card's, atop INBOX. A button runs in the home's console (see `heartbeatActions`); Turn on opens a session that
 * talks it through, and the card follows that session until the job is on.
 */
export const heartbeatsShelf = (scope: () => string | undefined) => (query: () => string) => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  const inScope = computed(() => entries.filter((entry) => entry.home === scope()));
  const healths = computed(() => inScope().map((entry) => ({ entry, health: shownHealth(entry) })));
  const look = computed(() => HEALTH_LOOK[healths()[0]?.health ?? HEALTH.off]);
  const matching = computed(() =>
    inScope()
      .flatMap((entry) => (entry.responsibilities ?? []).map((item): Placed => ({ entry, item })))
      .filter(({ item }) => matchesQuery(query(), item.name, item.title, item.owns, item.line, item.category ?? ''))
  );
  const filter = kindFilter(matching, ({ item }) => (item.category ? categoryKind(item.category) : undefined));
  const placed = computed(() => filter.shown().filter(({ item }) => !isOff(item)).toSorted(byNext));
  // Paused first, then the ones offered, each by title, with the session turning one on; its card is redrawn as that
  // session changes.
  const offered = computed(() =>
    filter
      .shown()
      .filter(({ item }) => isOff(item))
      .toSorted(
        (first, second) => Number(second.item.isPaused) - Number(first.item.isPaused) || first.item.title.localeCompare(second.item.title)
      )
      .map((one) => ({ ...one, talk: one.item.isPaused ? null : talkAbout(one.entry, one.item) }))
  );
  // The same gaps as the sessions under the same search row: four between cards.
  return VStack({ spacing: 4 }, [
    sectionTitle('heart.fill', () => TONE_COLOR[look().tone], 'HEARTBEATS', () => placed().length),
    filter.view(),
    ForEach({ items: placed, key: ({ entry, item }) => `${entry.home}#${item.name}` }, (one) => card(one())),
    Text(() => (placed().length ? '' : query().trim() || filter.active().length ? 'No matching heartbeats.' : 'No heartbeats on duty.'))
      .font(11)
      .color('tertiary')
      .paddingHorizontal(10),
    when(
      () => offered().length > 0,
      () =>
        VStack({ spacing: 4 }, [
          sectionTitle('power', () => GREY, 'OFF', () => offered().length),
          ForEach(
            { items: offered, key: ({ entry, item, talk }) => `${askedKey(entry, item)}#${talk?.words ?? ''}` },
            (one) => (one().item.isPaused ? card(one()) : offCard(one()))
          )
        ])
    )
  ]);
};

