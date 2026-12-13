import { HEALTH, LIVE_MS } from '../../../mods/heartbeat/contract';
import { STANDING_OF } from '../../../mods/shared/lanes';
import type { ActivityItem, HomeEntry } from './data';
import { goToTab, heartbeatRoute, runnerWaiting, shownHealth, type ShownHealth } from './heartbeat';
import { buttonRow, choiceButton, sentAt } from './messages';
import { HEALTH_LOOK, liveLine, TONE_COLOR } from './responsibilities';
import { openSession } from './session';
import { GREY, nowMs, openCard, ORANGE, PURPLE, when } from './style';

// How long the home's newest action stays on its card.
const RECENT_MS = 10 * 60_000;

const START = { label: 'Start heartbeat', color: GREY };
const RESTART = { label: 'Restart', color: PURPLE };

const MARK: Readonly<Record<ActivityItem['status'], string>> = {
  applied: '✓',
  requested: '↻',
  unchanged: '·',
  failed: '✗'
};

const newestAction = (entry: HomeEntry): ActivityItem | undefined =>
  (entry.activity ?? []).find((item) => nowMs() - Date.parse(item.at) < RECENT_MS);

const needsYou = (entry: HomeEntry): number =>
  (entry.responsibilities ?? []).filter((item) => STANDING_OF[item.group] === 'needs-you').length;

// The home's health in a word and its colour: Live, or Waiting on you while the runner's tab waits on a prompt. The word
// alone carries the health; the card itself is INBOX's purple, grey while there's no home.
const lookOf = (entry: HomeEntry): { word: string; color: string } => {
  const health = shownHealth(entry);
  if (health === HEALTH.live && runnerWaiting(heartbeatRoute(entry.heartbeat))) {
    return { word: 'Waiting on you', color: ORANGE };
  }
  const look = HEALTH_LOOK[health];
  return { word: look.word, color: TONE_COLOR[look.tone] };
};

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

// A runner tab killed without exiting holds its lock until its last beat is LIVE_MS old, refusing a new runner till
// then; one closed lets go at once, and the sidebar can't tell which. When that is, while it's still ahead.
const takeOverAt = (entry: HomeEntry): string | null => {
  const beat = entry.heartbeatState.beatAt;
  const at = beat && shownHealth(entry) === 'gone' ? Date.parse(beat) + LIVE_MS : 0;
  return at > nowMs() ? new Date(at).toISOString() : null;
};

// Why a heartbeat that's on isn't live, from the view's health at the entry's write.
const notLiveWords = (entry: HomeEntry, health: Exclude<ShownHealth, 'live' | 'off'>): string => {
  const { stoppedAt, waiting } = entry.heartbeatState;
  if (health === HEALTH.noRunner) {
    const what = waiting.length === 0 ? 'work that needs a model waits' : `${plural(waiting.length, 'job')} wait${waiting.length === 1 ? 's' : ''}`;
    return `⏸ No runner: ${entry.name}’s heartbeat ticks, but ${what} for a Claude Code tab to run ${waiting.length > 1 ? 'them' : 'it'}.`;
  }
  const held = takeOverAt(entry);
  if (held) {
    return `💔 ${entry.name}’s heartbeat tab is gone. Restart now, or at ${sentAt(held)} if it was killed rather than closed.`;
  }
  const what = health === HEALTH.stopped ? `stopped${stoppedAt ? ` at ${sentAt(stoppedAt)}` : ''}` : 'tab is gone';
  return `💔 ${entry.name}’s heartbeat ${what}, so its jobs don’t run on their own.`;
};

// What the heartbeat is doing, as the runner tab's band words it; or that there's no home yet, and why.
const statusLine = (entry: HomeEntry): string => {
  const health = shownHealth(entry);
  if (health === HEALTH.off) {
    return `No home yet: start the heartbeat and its tab becomes ${entry.name}’s home, where its jobs run.`;
  }
  if (health !== HEALTH.live) {
    return notLiveWords(entry, health);
  }
  const waiting = needsYou(entry);
  return [liveLine(entry) || 'nothing running', ...(waiting > 0 ? [`${waiting} for you`] : [])].join(' · ');
};

const homeCard = (entry: () => HomeEntry) => {
  const route = () => heartbeatRoute(entry().heartbeat);
  const look = () => lookOf(entry());
  const action = () => newestAction(entry());
  return openCard(
    VStack({ spacing: 4, alignment: 'leading' }, [
      HStack({ spacing: 4 }, [
        Text(() => `${entry().emoji} ${entry().name}`)
          .font(12)
          .weight('semibold')
          .lineLimit(1),
        Text('home').font(12).color('secondary'),
        Spacer({ minLength: 4 }),
        Text(() => look().word)
          .font(10)
          .weight('semibold')
          .color(() => look().color)
          .fixedSize(),
        when(
          () => route() !== null,
          () =>
            Image('arrow.up.forward.square')
              .font(9)
              .color(() => look().color)
        )
      ]),
      Text(() => statusLine(entry()))
        .font(11)
        .color('secondary'),
      when(
        () => action() !== undefined,
        () =>
          Text(() => {
            const item = action();
            return item ? `${MARK[item.status]} ${item.line}` : '';
          })
            .font(10)
            .color(() => (action()?.status === 'failed' ? ORANGE : 'tertiary'))
      ),
      // Keyed by what it offers, so the label and its colour change with the heartbeat: grey on the grey card, else purple.
      ForEach(
        {
          items: () => {
            const health = shownHealth(entry());
            return health === HEALTH.live ? [] : [health === HEALTH.off ? START : RESTART];
          },
          key: (offer) => offer.label
        },
        (offer) =>
          buttonRow([choiceButton(offer().label, () => openSession(entry(), '/heartbeat', {}, 'selected'), offer().color)])
      )
    ]),
    () => (shownHealth(entry()) === HEALTH.off ? null : PURPLE)
  )
    .cursor('pointer')
    .help('Go to the home: the tab that runs the heartbeat')
    .onTap(() => {
      const place = route();
      if (place) {
        goToTab(place);
      }
    });
};

/**
 * The home, pinned at the top of INBOX: one card per agent in `entries` with its heartbeat's health, what it's doing and
 * the newest action taken from the sidebar, in INBOX's purple (grey while there's no home). Tapping it brings the home, the runner's tab,
 * forward; with no heartbeat it offers to start one where you are.
 */
export const homeCards = (entries: () => HomeEntry[]) =>
  VStack({ spacing: 4 }, [ForEach({ items: entries, key: (entry) => entry.home }, (one) => homeCard(one))]);
