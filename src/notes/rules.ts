import { DAY_MS, isoMs, nowISO, todayDate } from '@/shared/date';
import type { Decision, MessageChoice } from '@/messages/choices';
import { decideAmong, reopenAmong } from '@/messages/decide';
import { freshId, shortId } from '@/shared/utils';
import type { Note, NoteLedger } from './ledger';

const randomId = shortId('n');

/**
 * The most notes in one day, in the home's timezone.
 */
export const DAILY_CAP = 3;
// With no note started since the tenth newest went out, one a day is enough; a single Start brings the full day back.
const UNHEARD_NOTES = 10;
const UNHEARD_CAP = 1;

const REPEAT_MS = 14 * DAY_MS;
const KEEP_MS = 60 * DAY_MS;
// A note nobody acted on leaves the list after a week, so it can't pile up.
const OPEN_MS = 7 * DAY_MS;

export type NoteInput = Pick<Note, 'source' | 'lens' | 'title' | 'body' | 'sources' | 'next'> &
  Partial<Pick<Note, 'folder'>>;

interface Refusal {
  source: string;
  title: string;
  reason: string;
}

interface Added {
  ledger: NoteLedger;
  added: Note[];
  refused: Refusal[];
}

// A page anyone can open, or a file in the home, for a finding about the brain itself. Whether a URL is public is the
// skill's to check; the shape is all this sees.
const isSourceRef = (text: string): boolean =>
  /^https?:\/\/[^\s/]+\.[^\s]+$/.test(text) || /^(knowledge|projects|reports)\/[^\s]+$/.test(text);

/**
 * The notes sent on `now`'s day in the home's timezone.
 */
export const notesOn = (ledger: NoteLedger, now: Date): Note[] => {
  const day = todayDate(now);
  return ledger.notes.filter((note) => todayDate(new Date(isoMs(note.at))) === day);
};

/**
 * The notes of the last two weeks, whose sources can't be noted again yet.
 */
export const sentLately = (ledger: NoteLedger, now: Date): Note[] =>
  ledger.notes.filter((note) => now.getTime() - isoMs(note.at) < REPEAT_MS);

/** The most notes the day takes: fewer while the operator starts none of them. */
export const capToday = (ledger: NoteLedger): number => {
  const recent = ledger.notes.toSorted((a, b) => isoMs(b.at) - isoMs(a.at)).slice(0, UNHEARD_NOTES);
  const since = isoMs(recent.at(-1)?.at ?? '');
  const isHeard = ledger.notes.some(({ state, decidedAt }) => state === 'started' && isoMs(decidedAt) >= since);
  return recent.length === UNHEARD_NOTES && !isHeard ? UNHEARD_CAP : DAILY_CAP;
};

export const roomToday = (ledger: NoteLedger, now: Date): number =>
  Math.max(0, capToday(ledger) - notesOn(ledger, now).length);

// Why a note can't go out now, or '' when it can.
const blockedBy = (ledger: NoteLedger, input: NoteInput, now: Date): string => {
  if (roomToday(ledger, now) === 0) {
    const sent = notesOn(ledger, now).length;
    return sent === 1 ? 'a note already went out today' : `${sent} notes already went out today`;
  }
  if (sentLately(ledger, now).some((note) => note.source === input.source)) {
    return 'noted in the last two weeks';
  }
  if (ledger.notes.some((note) => note.source === input.source && note.state === 'dismissed')) {
    return 'dismissed by the operator';
  }
  return input.sources.some(isSourceRef) ? '' : 'no source to back it: a URL, or a file in the home';
};

/**
 * Adds each input that the day's cap, a recent note on the same source, or a missing public source doesn't stop.
 */
export const addNotes = (
  ledger: NoteLedger,
  inputs: readonly NoteInput[],
  now: Date,
  makeId: () => string = randomId
): Added =>
  inputs.reduce<Added>(
    (result, input) => {
      const reason = blockedBy(result.ledger, input, now);
      if (reason) {
        return { ...result, refused: [...result.refused, { source: input.source, title: input.title, reason }] };
      }
      const note: Note = {
        ...input,
        folder: input.folder ?? '',
        id: freshId(new Set(result.ledger.notes.map(({ id }) => id)), makeId),
        at: nowISO(now),
        state: 'waiting',
        decidedAt: '',
        laterUntil: ''
      };
      return { ...result, ledger: { ...result.ledger, notes: [...result.ledger.notes, note] }, added: [...result.added, note] };
    },
    { ledger: { ...ledger, notes: ledger.notes.filter((note) => now.getTime() - isoMs(note.at) < KEEP_MS) }, added: [], refused: [] }
  );

const isOpen = (note: Note, now: Date): boolean =>
  note.state === 'waiting' && now.getTime() - Math.max(isoMs(note.at), isoMs(note.laterUntil)) < OPEN_MS;

/**
 * The notes still waiting on the operator, newest first: none acted on, from the last week, those put off with Later
 * included (a surface hides them until their time).
 */
export const openNotes = (ledger: NoteLedger, now: Date): Note[] =>
  ledger.notes
    .filter((note) => isOpen(note, now))
    .toSorted((a, b) => isoMs(b.at) - isoMs(a.at));

/**
 * Records the operator's choice, as `decideAmong` does for every kind of message.
 */
export const decideNote = (
  ledger: NoteLedger,
  id: string,
  choice: MessageChoice,
  now: Date
): Decision<NoteLedger, Note> => {
  const decision = decideAmong(ledger.notes, id, choice, now);
  return decision.outcome === 'decided' ? { ...decision, ledger: { ...ledger, notes: decision.ledger } } : decision;
};

/**
 * Puts a started note back, when its session couldn't open.
 */
export const reopenNote = (ledger: NoteLedger, id: string): NoteLedger => ({
  ...ledger,
  notes: reopenAmong(ledger.notes, id)
});

/**
 * The first message of the session Start opens, built from what the card showed, under a reach the code sets: a scout
 * that read untrusted pages never writes what a session runs.
 */
export const notePrompt = (note: Note): string =>
  [
    `A note you sent on your own: ${note.title}`,
    '',
    note.body,
    '',
    `Next step: ${note.next}`,
    `Sources: ${note.sources.join(', ')}`,
    '',
    'Work on this next step with me. Drafts only: never send, post, pay, merge or delete anything. Start by saying what you would do first, then stop for my go.'
  ].join('\n');

interface LensStats {
  lastAt: string;
  notes: number;
  started: number;
  dismissed: number;
  /** Left the list unanswered after a week. */
  ignored: number;
}

const NO_STATS: LensStats = { lastAt: '', notes: 0, started: 0, dismissed: 0, ignored: 0 };

const mostlyDismissed = (stats: LensStats): boolean => stats.dismissed >= 2 && stats.dismissed > stats.started;

// Five notes unanswered and none started make a lens rest two days longer between turns; it is never dropped for silence.
const UNHEARD_LENS_NOTES = 5;
const UNHEARD_REST_MS = 2 * DAY_MS;
const readyAt = (stats: LensStats): number =>
  isoMs(stats.lastAt) + (stats.started === 0 && stats.ignored >= UNHEARD_LENS_NOTES ? UNHEARD_REST_MS : 0);

/**
 * The lens to run: the one that produced a note least recently, past those whose notes were mostly dismissed (unless
 * all were), one whose notes go unanswered later than its turn, and the one whose notes were started more on a tie.
 */
export const pickLens = <Key extends string>(record: Record<string, LensStats>, keys: readonly [Key, ...Key[]]): Key => {
  const stats = (key: Key): LensStats => record[key] ?? NO_STATS;
  const kept = keys.filter((key) => !mostlyDismissed(stats(key)));
  const [first] = (kept.length ? kept : keys).toSorted(
    (a, b) => readyAt(stats(a)) - readyAt(stats(b)) || stats(b).started - stats(a).started
  );
  return first ?? keys[0];
};

const later = (a: string, b: string): string => (isoMs(b) > isoMs(a) ? b : a);

/**
 * Each lens's record: when it last ran or produced a note, and how its notes were received.
 */
export const lensRecord = (ledger: NoteLedger, now: Date): Record<string, LensStats> =>
  Object.fromEntries(
    ledger.notes.reduce(
      (record, note) => {
        const current = record.get(note.lens) ?? NO_STATS;
        return new Map(record).set(note.lens, {
          lastAt: later(current.lastAt, note.at),
          notes: current.notes + 1,
          started: current.started + Number(note.state === 'started'),
          dismissed: current.dismissed + Number(note.state === 'dismissed'),
          ignored: current.ignored + Number(note.state === 'waiting' && !isOpen(note, now))
        });
      },
      new Map<string, LensStats>(
        Object.entries(ledger.ranAt ?? {}).map(([lens, at]) => [lens, { ...NO_STATS, lastAt: at }])
      )
    )
  );
